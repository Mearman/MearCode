// Local check only. Drives a disposable server; nothing here is committed.
import * as CP from "node:child_process";
import * as FS from "node:fs";
import * as Path from "node:path";
import * as Sqlite from "node:sqlite";
import { ORCHESTRATION_PROTOCOL_HEADER, ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
export const ROOT = process.env.CHECK_ROOT!;
export const BASE = Path.join(ROOT, "env");
export const OUT = Path.join(ROOT, "out");
export const SEED = Path.join(ROOT, "seed.json");
FS.mkdirSync(OUT, { recursive: true });
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let server: CP.ChildProcess | null = null;
export const startServer = async (port: number) => {
  const log = FS.openSync(Path.join(OUT, "server.log"), "a");
  server = CP.spawn(process.execPath, ["apps/server/src/bin.ts", "serve", "--host", "127.0.0.1", "--port", String(port), "--base-dir", BASE, "--no-browser", "--log-level", "warn", Path.join(BASE, "workspace/acme-app")],
    { cwd: process.cwd(), env: { ...process.env, HOME: Path.join(BASE, "home"), T3CODE_TELEMETRY_ENABLED: "false" }, stdio: ["ignore", log, log] });
  for (let i = 0; i < 240; i++) {
    const s = await fetch(`http://127.0.0.1:${port}/api/auth/session`).then((r) => r.status, () => 0);
    if (s !== 0 && s !== 503) return console.log("SERVER up");
    await sleep(500);
  }
  throw new Error("server never started");
};
export const stopServer = async () => {
  const s = server; if (!s) return; server = null;
  const closed = new Promise((r) => s.once("exit", r));
  s.kill("SIGTERM");
  await Promise.race([closed, sleep(20000).then(() => s.kill("SIGKILL"))]);
  console.log("SERVER down");
};
const cli = (...args: string[]) => CP.execFileSync(process.execPath, ["apps/server/src/bin.ts", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
export const pairingUrl = (port: number) => /Pair URL:\s*(\S+)/.exec(cli("auth", "pairing", "create", "--base-dir", BASE, "--base-url", `http://127.0.0.1:${port}`, "--ttl", "30m", "--label", "check"))![1]!;
export const shell = async (port: number): Promise<any> => {
  const token = cli("auth", "session", "issue", "--base-dir", BASE, "--token-only").trim().split("\n").at(-1)!.trim();
  const r = await fetch(`http://127.0.0.1:${port}/api/orchestration/shell`, { headers: { authorization: `Bearer ${token}`, [ORCHESTRATION_PROTOCOL_HEADER]: String(ORCHESTRATION_PROTOCOL_VERSION) } });
  if (!r.ok) throw new Error(`shell ${r.status}`);
  return r.json();
};
export const db = <A>(use: (d: Sqlite.DatabaseSync) => A, readOnly = true): A => {
  const d = new Sqlite.DatabaseSync(Path.join(BASE, "userdata/statev2.sqlite"), { readOnly, timeout: 10000 });
  try { return use(d); } finally { d.close(); }
};
export const payload = (id: string): any => db((d) => JSON.parse((d.prepare("SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ?").get(id) as any).payload_json));
export const runs = (id: string) => db((d) => (d.prepare("SELECT payload_json FROM orchestration_v2_projection_runs WHERE thread_id = ?").all(id) as any[]).map((r) => JSON.parse(r.payload_json)).sort((a, b) => a.ordinal - b.ordinal));
export const runLine = (id: string) => runs(id).map((v) => `${v.status}${v.queueHeld ? `:held(${v.queueHoldCause ?? "-"})` : ""}`);
/** The server's start holds the message behind a usage limit "after a restart". Without that restart it waits with no hold of its own, so the hold is taken off again. */
export const unhold = async (id: string) => {
  for (let i = 0; i < 40 && !runs(id).some((r) => r.queueHeld); i++) await sleep(500);
  const changed = db((d) => (d.prepare("SELECT rowid, payload_json FROM orchestration_v2_projection_runs WHERE thread_id = ?").all(id) as any[]).filter((r) => {
    const v = JSON.parse(r.payload_json); if (v.status !== "queued" || !v.queueHeld) return false;
    delete v.queueHeld; delete v.queueHoldCause; d.prepare("UPDATE orchestration_v2_projection_runs SET payload_json = ? WHERE rowid = ?").run(JSON.stringify(v), r.rowid); return true;
  }).length, false);
  console.log("UNHELD", changed, runLine(id));
};
const busyState = (id: string): Array<{ status: string; tasks: number }> => db((d) => d.prepare("SELECT json_extract(s.payload_json, '$.status') AS status, coalesce(json_array_length(t.payload_json, '$.pendingBackgroundTasks'), 0) AS tasks FROM orchestration_v2_projection_provider_threads t JOIN orchestration_v2_projection_provider_sessions s ON s.provider_session_id = json_extract(t.payload_json, '$.providerSessionId') WHERE json_extract(t.payload_json, '$.appThreadId') = ?").all(id) as any[]);
export const isBusy = (id: string) => busyState(id).some((row) => row.status === "ready" && row.tasks > 0);
/** Puts a running command on the thread's live session, which the scripted agent cannot start. The hold rule then has to place that work. The server's start clears such work, so it counts only once it has stayed. */
export const makeBusy = async (id: string) => {
  for (let attempt = 1; attempt <= 12; attempt++) {
    db((d) => {
      d.prepare("UPDATE orchestration_v2_projection_provider_sessions SET payload_json = json_set(payload_json, '$.status', 'ready') WHERE thread_id = ?1 OR provider_session_id IN (SELECT json_extract(payload_json, '$.providerSessionId') FROM orchestration_v2_projection_provider_threads WHERE json_extract(payload_json, '$.appThreadId') = ?1)").run(id);
      d.prepare("UPDATE orchestration_v2_projection_provider_threads SET payload_json = json_set(payload_json, '$.pendingBackgroundTasks', json(?2)) WHERE json_extract(payload_json, '$.appThreadId') = ?1").run(id, JSON.stringify([{ taskId: "check-build", kind: "command", description: "Watching the build" }]));
    }, false);
    await sleep(6000);
    if (isBusy(id)) return console.log("BUSY after", attempt);
  }
  throw new Error(`The work never stayed: ${JSON.stringify(busyState(id))}`);
};
