// Local check only. Drives a disposable server; nothing here is committed.
import * as CP from "node:child_process";
import * as FS from "node:fs";
import * as Path from "node:path";
export const ROOT = process.env.CHECK_ROOT!;
export const BASE = Path.join(ROOT, "env");
export const OUT = Path.join(ROOT, "out");
export const SEED = Path.join(ROOT, "seed.json");
FS.mkdirSync(OUT, { recursive: true });
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let server: CP.ChildProcess | null = null;
export const startServer = async (port: number, workspace: string) => {
  const log = FS.openSync(Path.join(OUT, "server.log"), "a");
  server = CP.spawn(process.execPath, ["apps/server/src/bin.ts", "serve", "--host", "127.0.0.1", "--port", String(port), "--base-dir", BASE, "--no-browser", "--log-level", "warn", workspace],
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
export const addProject = (folder: string) => console.log(cli("project", "add", folder, "--base-dir", BASE).trim());
