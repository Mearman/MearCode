// Temporary: a built server, run as its package runs it, with project folders on mounts that hang or are slow.
// PROGRAM: JSON array of the command. PROGRAM_ENV: JSON of its extra environment.
import * as CP from "node:child_process";
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { check, endMounts, failures, hangs, makeMount, wait, within } from "./tmp-mounts.mjs";
const program = JSON.parse(process.env.PROGRAM);
const windows = process.platform === "win32";
const root = FS.realpathSync(FS.mkdtempSync(Path.join(OS.tmpdir(), "built-")));
const [base, home, work] = ["base", "home", "work"].map((name) => { const dir = Path.join(root, name); FS.mkdirSync(dir); return dir; });
const environment = { ...process.env, ...JSON.parse(process.env.PROGRAM_ENV ?? "{}"), HOME: home, USERPROFILE: home, T3CODE_TELEMETRY_ENABLED: "false", T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0" };
for (const key of ["T3CODE_HOME", "PROGRAM", "PROGRAM_ENV", "GITHUB_TOKEN"]) delete environment[key];
const healthy = Path.join(work, "healthy");
FS.mkdirSync(Path.join(healthy, "api", ".git"), { recursive: true });
FS.writeFileSync(Path.join(healthy, "notes.md"), "readable\n");
const slow = process.env.SLOW === "1" ? await makeMount("slow", 30) : undefined;
if (slow) { // More ignored files than one deadline covers on a slow mount.
  CP.execFileSync("git", ["init", "-q", slow.project]);
  FS.writeFileSync(Path.join(slow.project, ".gitignore"), "*.log\n");
  for (let i = 0; i < 90; i++) FS.writeFileSync(Path.join(slow.project, `file-${String(i).padStart(3, "0")}.log`), "x");
}
const [one, two] = [await makeMount("one"), await makeMount("two")];
const session = (name, cwd) => { const dir = Path.join(home, ".claude", "projects", `-${name}`); FS.mkdirSync(dir, { recursive: true });
  FS.writeFileSync(Path.join(dir, `${name}.jsonl`), [{ type: "user", cwd, sessionId: name, timestamp: "2026-08-23T12:00:00.000Z", message: { role: "user", content: "Fix it" } }, { type: "assistant", sessionId: name, timestamp: "2026-08-23T12:00:01.000Z", message: { role: "assistant", content: [{ type: "text", text: "Done" }] } }].map((line) => JSON.stringify(line)).join("\n") + "\n"); };
session("healthy", healthy); session("dead", one.project); if (slow) session("slow", slow.project);
const port = 23000 + Math.floor(Math.random() * 2000);
const origin = `http://127.0.0.1:${port}`;
const server = CP.spawn(program[0], [...program.slice(1), "serve", "--host", "127.0.0.1", "--port", String(port), "--base-dir", base, ...(process.env.DEV_URL ? ["--dev-url", process.env.DEV_URL] : [])], { cwd: work, env: environment, stdio: ["ignore", "pipe", "pipe"] });
let output = "";
for (const stream of [server.stdout, server.stderr]) stream.on("data", (chunk) => { output += chunk; });
for (let i = 0; i < 240 && !/Token:/.test(output); i++) await wait(500);
check("the built server starts", /Token:/.test(output), output.slice(-600).replace(/Token:.*/g, "Token: hidden"));
const token = CP.execFileSync(program[0], [...program.slice(1), "auth", "session", "issue", "--token-only", "--base-dir", base], { cwd: work, env: environment, encoding: "utf8" }).trim().split(/\s+/).at(-1);
const ticket = await fetch(`${origin}/api/auth/websocket-ticket`, { method: "POST", headers: { authorization: `Bearer ${token}` } }).then((r) => r.json());
const socket = new WebSocket(`${origin.replace("http", "ws")}/ws?wsTicket=${encodeURIComponent(ticket.ticket)}&orchestrationProtocol=2`);
await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error("no socket")); });
const waiting = new Map(); let next = 0;
socket.onmessage = (event) => { for (const message of [JSON.parse(String(event.data))].flat()) if (message._tag === "Exit") { waiting.get(String(message.requestId))?.(message.exit); waiting.delete(String(message.requestId)); } };
const call = (tag, payload) => { const id = String(++next); const answer = new Promise((resolve) => waiting.set(id, resolve)); socket.send(JSON.stringify({ _tag: "Request", id, tag, payload, headers: [] })); return answer; };
const scan = (workspaceRoot) => call("workspace.scanFolders", { workspaceRoot });
const read = (cwd) => call("projects.readFile", { cwd, relativePath: "notes.md" });
const ok = (exit) => exit?._tag === "Success";
const names = (exit) => exit?.value?.folders?.map((folder) => folder.name);
const helpers = () => (windows
  ? CP.execFileSync("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | Where-Object CommandLine -like '*__scanner-files*' | Where-Object Name -ne 'powershell.exe' | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $($_.CommandLine)\" }"], { encoding: "utf8" })
  : CP.execFileSync("ps", ["-axww", "-o", "pid=,ppid=,command="], { encoding: "utf8" })).split("\n").map((line) => line.trim()).filter((line) => line.includes("__scanner-files") && line.split(/\s+/)[1] === String(server.pid));
const blocked = async () => (await call("server.getConfig", {})).value?.blockedPaths ?? [];
try {
  check("folders are scanned and read before", [...(await Promise.all([scan(healthy), read(healthy), scan(one.project), read(two.project)]))].every(ok));
  console.log("helpers before anything hangs", helpers());
  if (slow) {
    for (const delay of [50, 250]) {
      const tc = (...args) => CP.execFileSync("sudo", ["tc", ...args], { stdio: "inherit" });
      if (delay === 50) {
        tc("qdisc", "add", "dev", "lo", "root", "handle", "1:", "prio", "bands", "4", "priomap", ..."0000000000000000");
        tc("qdisc", "add", "dev", "lo", "parent", "1:4", "handle", "40:", "netem", "delay", "50ms");
        for (const side of ["dport", "sport"]) tc("filter", "add", "dev", "lo", "protocol", "ip", "parent", "1:0", "prio", "1", "u32", "match", "ip", side, String(slow.port), "0xffff", "flowid", "1:4");
      } else tc("qdisc", "change", "dev", "lo", "parent", "1:4", "handle", "40:", "netem", "delay", `${delay}ms`);
      const at = performance.now(); FS.statSync(Path.join(slow.project, "notes.md")); const stat = Math.round(performance.now() - at);
      const work = await within(Promise.all([scan(slow.project), scan(slow.project), ...Array.from({ length: 12 }, () => read(slow.project)), scan(healthy), read(healthy), call("agentSessions.scan", {})]), 240_000);
      const ignored = await within(call("projects.listIgnoredFiles", { cwd: slow.project, query: ".log" }), 240_000);
      check(`slow but live, ${delay * 2} ms: the ignored files are listed`, ok(ignored) && ignored.value.files.length > 0, ok(ignored) ? ignored.value.files.length : ignored);
      const list = await blocked();
      check(`slow but live, ${delay * 2} ms for each reply: scans and reads all work`, work?.every(ok), { stat, failed: work?.filter((exit) => !ok(exit)).slice(0, 2), folders: names(work?.[0])?.length, seconds: Math.round((performance.now() - at) / 1000) });
      check(`slow but live, ${delay * 2} ms: the session scan is complete`, ok(work?.at(-1)) && work.at(-1).value.truncated !== true, work?.at(-1)?.value);
      check(`slow but live, ${delay * 2} ms: nothing is listed as blocked`, list.length === 0, list);
      console.log("helpers with a slow mount", helpers());
    }
    CP.execFileSync("sudo", ["tc", "qdisc", "del", "dev", "lo", "root"]);
  }
  await wait(2500);
  one.pause(); two.pause();
  check("the mounts really hang", (await Promise.all([hangs(one.project), hangs(two.project)])).every(Boolean));
  let slowest = 0; let beating = true;
  const beat = (async () => { while (beating) { const at = performance.now(); await call("server.getConfig", {}); slowest = Math.max(slowest, performance.now() - at); await wait(250); } })();
  const dead = await within(Promise.all([scan(one.project), scan(two.project)]), 60_000);
  check("scans of the hanging folders end in an error", dead?.every((exit) => exit._tag === "Failure"), dead?.[0]?.cause?.[0]?.error);
  const scanned = await within(scan(healthy), 30_000);
  check("a healthy project is scanned while two folders hang", ok(scanned) && names(scanned)?.includes("api"), scanned?.value ?? scanned);
  const running = helpers();
  check("its helper process runs", running.length >= 1, running);
  const deadReads = Promise.all(Array.from({ length: 8 }, (_, index) => read(index % 2 ? one.project : two.project)));
  await wait(2000);
  check("a healthy file is read during reads in the hanging folders", ok(await within(read(healthy), 25_000)));
  check("those reads end in an error", (await within(deadReads, 60_000))?.every((exit) => exit._tag === "Failure"));
  const sessions = await within(call("agentSessions.scan", {}), 120_000);
  check("the session scan ends and still has the healthy project", ok(sessions) && sessions.value.candidates.some((candidate) => candidate.path === healthy), sessions?.value ?? sessions);
  check("the hanging folders are listed as blocked", (await blocked()).length > 0, await blocked());
  beating = false; await beat;
  check("the server answered all along", slowest < 3000, { slowestAnswerMs: Math.round(slowest) });
  one.resume(); two.resume();
  let back; for (let i = 0; i < 25 && !ok(back); i++) { await wait(1000); back = await within(scan(one.project), 30_000); }
  check("a folder that answers again is scanned", ok(back) && names(back)?.includes("api"), back?.value ?? back);
  let left; for (let i = 0; i < 25; i++) { left = await blocked(); if (left.length === 0) break; await wait(2000); }
  check("and leaves the list of blocked places", left.length === 0, left);
  const ids = helpers().map((line) => line.split(/\s+/)[0]);
  server.kill(windows ? "SIGKILL" : "SIGTERM");
  for (let i = 0; i < 60 && server.exitCode === null && server.signalCode === null; i++) await wait(500);
  await wait(2000);
  const alive = ids.filter((id) => { try { process.kill(Number(id), 0); return true; } catch { return false; } });
  check("no helper outlives the server", alive.length === 0, { helpers: ids.length, alive });
} catch (error) { check("the check ran to its end", false, String(error?.stack ?? error)); console.log(output.slice(-3000).replace(/Token:.*/g, "")); }
server.kill("SIGKILL");
endMounts();
process.exit(failures() === 0 ? 0 : 1);
