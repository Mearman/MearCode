// Temporary, not for merge: presses the hold card's buttons in a built mobile client, against a disposable server.
import * as CP from "node:child_process";
import * as FS from "node:fs";
import * as Path from "node:path";
import { BASE, OUT as ROOT_OUT, SEED, pairingUrl, pending, runLine, sleep, startServer, state, stopServer, until } from "./tmp-202-lib.ts";

const APP = process.env.CHECK_APP as "expo" | "nitro";
const BEFORE = process.env.CHECK_REV === "base";
const ios = process.env.CHECK_PLATFORM === "ios";
const bundle = APP === "expo" ? "com.t3tools.t3code" : "com.t3tools.nitrotrial";
const scheme = APP === "expo" ? "t3code" : "t3nitro";
const { port, environmentId, threads: T } = JSON.parse(FS.readFileSync(SEED, "utf8"));
const OUT = Path.join(ROOT_OUT, "shots");
FS.mkdirSync(OUT, { recursive: true });
const run = (cmd: string, args: string[], timeout = 180_000) => CP.execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28, timeout, stdio: ["ignore", "pipe", "pipe"] });
const adb = (...args: string[]) => run("adb", args);
const simctl = (...args: string[]) => run("xcrun", ["simctl", ...args], 900_000);
let udid = "";

const results: Array<{ name: string; ok: boolean; detail: string }> = [];
const check = (name: string, ok: boolean, detail: unknown = "") => {
  const text = typeof detail === "string" ? detail : JSON.stringify(detail);
  results.push({ name, ok, detail: text });
  console.log(`${ok ? "PASS" : "FAIL"} ${name} | ${text}`);
};

interface Node { label: string; value: string; type: string; x: number; y: number; w: number; h: number; off: boolean }
const unescape = (text: string) => text.replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))).replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const iosNodes = (): Node[] => {
  const found: Node[] = [];
  const walk = (node: any) => {
    if ((node.AXLabel || node.AXValue) && node.frame) found.push({ label: String(node.AXLabel ?? "").replace(/…[\n\u2028 ]/g, ""), value: String(node.AXValue ?? ""), type: node.type ?? "?", x: node.frame.x, y: node.frame.y, w: node.frame.width, h: node.frame.height, off: node.enabled === false });
    node.children?.forEach(walk);
  };
  JSON.parse(run("axe", ["describe-ui", "--udid", udid])).forEach(walk);
  return found;
};
const androidNodes = (): Node[] => {
  adb("shell", "uiautomator", "dump", "/sdcard/ui.xml");
  return [...adb("exec-out", "cat", "/sdcard/ui.xml").matchAll(/<node [^>]*>/g)].flatMap(([tag]) => {
    const read = (name: string) => unescape(new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1] ?? "");
    const box = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(read("bounds"));
    if (!box) return [];
    const [x1, y1, x2, y2] = box.slice(1).map(Number) as [number, number, number, number];
    const base = { value: read("checkable") === "true" ? (read("checked") === "true" ? "1" : "0") : "", type: read("class").split(".").at(-1)!, x: x1, y: y1, w: x2 - x1, h: y2 - y1, off: read("enabled") === "false" };
    const labels = [...new Set([read("text"), read("content-desc")])].filter(Boolean);
    if (labels.length === 0 && base.value !== "") labels.push("");
    return labels.map((label) => ({ ...base, label }));
  });
};
const nodes = async (): Promise<Node[]> => {
  for (let attempt = 0; ; attempt++) {
    try { return ios ? iosNodes() : androidNodes(); } catch (error) { if (attempt === 8) throw error; await sleep(3000); }
  }
};
const find = (seen: Node[], match: RegExp) => seen.findLast((node) => match.test(node.label) && node.type === "Button") ?? seen.findLast((node) => match.test(node.label));
const has = (seen: Node[], match: RegExp) => find(seen, match) !== undefined;
let step = 0;
const cap = async (name: string) => {
  const file = Path.join(OUT, `${String(++step).padStart(2, "0")}-${name}`);
  if (ios) simctl("io", udid, "screenshot", `${file}.png`);
  else FS.writeFileSync(`${file}.png`, CP.execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 1 << 28 }));
  const seen = await nodes();
  const lines = seen.map((node) => [node.type, node.label.replace(/\s+/g, " "), node.value, [node.x, node.y, node.w, node.h].map(Math.round).join(","), node.off ? "disabled" : ""].join(" | "));
  FS.writeFileSync(`${file}.txt`, lines.join("\n"));
  console.log(`== ${Path.basename(file)}\n${lines.map((line) => `   ${line.slice(0, 200)}`).join("\n")}`);
  return seen;
};
const waitFor = async (match: RegExp, ms = 60_000) => {
  const end = Date.now() + ms;
  for (;;) { const found = find(await nodes(), match); if (found) return found; if (Date.now() > end) throw new Error(`Nothing on screen matches ${match}`); await sleep(1500); }
};
const tapAt = async (x: number, y: number) => {
  if (ios) run("axe", ["tap", "-x", String(Math.round(x)), "-y", String(Math.round(y)), "--udid", udid]);
  else adb("shell", "input", "tap", String(Math.round(x)), String(Math.round(y)));
  await sleep(2500);
};
const tap = async (match: RegExp) => { const node = find(await nodes(), match); if (!node) throw new Error(`Nothing to tap matches ${match}`); console.log(`tap ${node.label.slice(0, 60)}`); await tapAt(node.x + node.w / 2, node.y + node.h / 2); };
/** A loaded runner can lose a press, so this repeats it until its effect shows, and says how many it took. */
const press = async (match: RegExp, done: () => Promise<boolean> | boolean, tries = 4) => {
  for (let attempt = 1; attempt <= tries; attempt++) {
    if (has(await nodes(), match)) await tap(match);
    for (let wait = 0; wait < 8; wait++) { if (await done()) return attempt; await sleep(1500); }
  }
  return 0;
};
const size = async () => { const seen = await nodes(); return { width: Math.max(...seen.map((n) => n.x + n.w)), height: Math.max(...seen.map((n) => n.y + n.h)) }; };
const drag = async (from: number, to: number) => { const { width, height } = await size(); const [x, y1, y2] = [width / 2, height * from, height * to].map((v) => String(Math.round(v))) as [string, string, string]; if (ios) run("axe", ["swipe", "--start-x", x, "--start-y", y1, "--end-x", x, "--end-y", y2, "--duration", "0.4", "--udid", udid]); else adb("shell", "input", "swipe", x, y1, x, y2, "500"); await sleep(2000); };
const type = async (text: string) => { if (ios) run("axe", ["type", text, "--udid", udid]); else adb("shell", "input", "text", text.replaceAll(" ", "%s")); await sleep(2500); };
const back = () => adb("shell", "input", "keyevent", "4");
const openUrl = async (url: string) => {
  if (ios) { simctl("openurl", udid, url); await sleep(4000); if (has(await nodes(), /^Open$/)) await tap(/^Open$/); }
  else { adb("shell", `am start -a android.intent.action.VIEW -d '${url}' ${bundle}`); await sleep(5000); }
};
const section = async (name: string, body: () => Promise<void>) => {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  console.log(`\n##### ${name}`);
  try { await body(); } catch (error) { check(`${name}: ran to its end`, false, String(error).slice(0, 400)); await cap(`error-${name.replace(/\W+/g, "-")}`).catch(() => {}); }
};

FS.rmSync(BASE, { recursive: true, force: true });
FS.cpSync(`${BASE}.seed`, BASE, { recursive: true, verbatimSymlinks: true });
await startServer(port);
if (ios) {
  const listed = JSON.parse(simctl("list", "devices", "available", "-j")).devices as Record<string, any[]>;
  const [runtime, devices] = Object.entries(listed).filter(([name, all]) => name.includes("iOS") && all.some((d) => d.name === "iPhone 17 Pro")).sort(([x], [y]) => x.localeCompare(y, "en", { numeric: true })).at(-1)!;
  udid = devices.find((d) => d.name === "iPhone 17 Pro").udid;
  console.log("SIMULATOR", runtime);
  simctl("boot", udid); simctl("bootstatus", udid, "-b");
  simctl("install", udid, process.env.CHECK_BINARY!); simctl("ui", udid, "appearance", "light");
  simctl("spawn", udid, "defaults", "write", "com.apple.launchservices.schemeapproval", `com.apple.CoreSimulator.CoreSimulatorBridge-->${scheme}`, bundle);
  // The boot burst leaves the runner too slow to judge what the app shows.
  for (let i = 0; i < 40; i++) { const load = Number(run("sysctl", ["-n", "vm.loadavg"]).split(/\s+/)[1]); console.log(`LOAD ${load}`); if (load < 15) break; await sleep(30_000); }
  simctl("launch", "--terminate-running-process", udid, bundle);
} else {
  adb("reverse", `tcp:${port}`, `tcp:${port}`);
  adb("shell", "cmd", "uimode", "night", "no");
  adb("shell", "monkey", "-p", bundle, "-c", "android.intent.category.LAUNCHER", "1");
}
await sleep(25_000);
await cap("first-launch");
const FORM = /^Or enter the address and code$|^Pairing code$/i;
await openUrl(`${scheme}://connections/new?pairingUrl=${encodeURIComponent(pairingUrl(port))}&autoConnect=1`);
await sleep(15_000);
await cap("pairing-link");
for (let attempt = 0; attempt < 5 && has(await nodes(), FORM); attempt++) { await tap(/^Add environment$/i); await sleep(8000); }
await cap("paired");

const TITLES: Record<string, RegExp> = { approval: /Waited for an approval/, question: /Waited for a question/, both: /Waited for both/, offApproval: /Continuing off, approval/, offQuestion: /Continuing off, question/ };
const show = async (key: string) => { await openUrl(`${scheme}://threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(T[key])}`); await waitFor(TITLES[key]!, 90_000); await sleep(5000); };
const same = (a: string[], b: string[]) => a.join() === b.join();
const ends = (key: string, runs: string[], requests: string[]) => () => same(runLine(T[key]), runs) && same(pending(T[key]), requests);
const ALLOW = /^Allow once$/, RESUME = /^Resume thread$/, ASKED = /Which option should I use/;
const answer = async (key: string, done: () => boolean) => { await tap(/^First\b/); return done() ? 1 : press(/^Submit answer$/, done); };
await section("question", async () => {
  const ok = await until(ends("question", ["cancelled"], ["question pending message"]));
  await show("question"); const seen = await cap("question-kept"); check("question: open once, and nothing runs, without Resume beside it", ok && has(seen, ASKED) && !has(seen, RESUME), state(T.question));
  check("question: the thread says that it waits for the answer", has(seen, /waits for your answer/));
  const presses = await answer("question", ends("question", ["cancelled", "completed"], [])); await cap("question-answered");
  check("question: the answer starts one run that finishes", presses > 0, { presses, ...state(T.question) }); });
await section("continuing off", async () => {
  await show("offApproval"); const seen = await cap("off-approval");
  check("off: nothing continued, the thread says it was cut and offers Resume", same(runLine(T.offApproval), ["cancelled"]) && has(seen, /server (shut down|restarted)/i) && has(seen, RESUME), state(T.offApproval));
  const presses = await press(RESUME, ends("offApproval", ["cancelled", "running"], ["approval pending live"])); await sleep(2000); const after = await cap("off-resumed");
  check("off: Resume goes on with the turn, which asks again", presses > 0 && !has(after, RESUME), { presses, ...state(T.offApproval) }); });
await section("both", async () => {
  const ok = await until(ends("both", ["cancelled", "running"], ["approval pending live", "question pending message"]));
  await show("both"); await cap("both-asked-again"); check("both: the turn continued, asks for the approval, and the question is open once", ok && has(await nodes(), ALLOW), state(T.both)); });
await section("approval", async () => {
  const ok = await until(ends("approval", ["cancelled", "running"], ["approval pending live"]));
  await show("approval"); check("approval: the turn continued and asks again, once", ok && has(await cap("approval-asked-again"), ALLOW), state(T.approval));
  const presses = await press(ALLOW, ends("approval", ["cancelled", "completed"], [])); await cap("approval-done");
  check("approval: approving the new request finishes the turn", presses > 0, { presses, ...state(T.approval) }); });
await stopServer();
console.log("\n===== RESULTS"); for (const one of results) console.log(`${one.ok ? "PASS" : "FAIL"} ${one.name}`);
process.exit(0);
