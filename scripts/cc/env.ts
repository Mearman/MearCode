// Temporary, not for merge: disposable servers with a scripted agent, each behind a link that the check controls.
import * as NodeWS from "@effect/platform-node/NodeWS";
import { ORCHESTRATION_PROTOCOL_HEADER, ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import { WsRpcGroup } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";
import * as CP from "node:child_process";
import * as FS from "node:fs";
import * as Net from "node:net";
import * as OS from "node:os";
import * as Path from "node:path";
import * as Sqlite from "node:sqlite";

export const ROOT = process.env.CHECK_ROOT!;
export const CONTROL = process.env.T3_CHECK_CONTROL!;
FS.mkdirSync(CONTROL, { recursive: true });
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const flag = (name: string) => Path.join(CONTROL, name);
export const on = (...names: string[]) => names.forEach((name) => FS.writeFileSync(flag(name), ""));
export const off = (...names: string[]) => names.forEach((name) => FS.rmSync(flag(name), { force: true }));
export const uuid = () => crypto.randomUUID() as string;
export const until = async (what: () => Promise<boolean> | boolean, ms = 40_000, every = 500) => { const end = Date.now() + ms; while (Date.now() < end) { if (await what()) return true; await sleep(every); } return what(); };

export const results: Array<{ name: string; ok: boolean; detail: string }> = [];
export const check = (name: string, ok: boolean, detail: unknown = "") => {
  const text = typeof detail === "string" ? detail : JSON.stringify(detail);
  results.push({ name, ok, detail: text });
  console.log(`${ok ? "PASS" : "FAIL"} ${name} | ${text.slice(0, 700)}`);
};
export const finish = (out: string) => {
  FS.mkdirSync(out, { recursive: true });
  FS.writeFileSync(Path.join(out, "results.json"), JSON.stringify(results, null, 2));
  const failed = results.filter((entry) => !entry.ok);
  console.log(`\n===== ${results.length - failed.length} passed, ${failed.length} failed`);
  for (const { name, detail } of failed) console.log(`FAILED ${name} | ${detail.slice(0, 700)}`);
  children.forEach((child) => child.kill("SIGKILL"));
  process.exit(0);
};

const children = new Set<CP.ChildProcess>();
const freePort = () => new Promise<number>((resolve) => { const probe = Net.createServer(); probe.listen(0, () => { const { port } = probe.address() as Net.AddressInfo; probe.close(() => resolve(port)); }); });
/** Where the device finds this machine. No loopback address: the apps never call such a link slow. */
export const HOST = process.env.CHECK_PLATFORM === "android" ? "10.0.2.2" : process.env.CHECK_PLATFORM === "ios" ? Object.values(OS.networkInterfaces()).flat().find((entry) => entry!.family === "IPv4" && !entry!.internal)!.address : "127.0.0.1";

export interface Options { readonly program?: ReadonlyArray<string>; readonly env?: Record<string, string>; readonly settings?: (settings: any) => void; /** No project. */ readonly bare?: boolean }
export class Server {
  readonly base: string; readonly workspace: string; readonly control: string; readonly log: string;
  port = 0; proxyPort = 0; controlPort = 0; environmentId = ""; projectId = ""; token = ""; process: CP.ChildProcess | null = null;
  readonly name: string; readonly options: Options;
  constructor(name: string, options: Options = {}) {
    this.name = name; this.options = options;
    this.base = Path.join(ROOT, `env-${name}`); this.workspace = Path.join(this.base, "workspace/acme-app"); this.control = Path.join(this.base, "control"); this.log = Path.join(ROOT, `link-${name}.jsonl`);
  }
  get program() { return this.options.program ?? ["node", "apps/server/src/bin.ts"]; }
  cli(...args: string[]) { const [command, ...rest] = this.program; return CP.execFileSync(command!, [...rest, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, HOME: Path.join(this.base, "home") } }); }
  async create() {
    for (const folder of ["userdata", "control", "home", "workspace/acme-app"]) FS.mkdirSync(Path.join(this.base, folder), { recursive: true });
    FS.writeFileSync(Path.join(this.workspace, "README.md"), "# acme app\n");
    const git = (...args: string[]) => CP.execFileSync("git", ["-C", this.workspace, ...args], { stdio: "ignore" });
    git("init", "-q"); git("add", "-A"); git("-c", "user.name=check", "-c", "user.email=check@example.com", "commit", "-qm", "init"); git("remote", "add", "origin", "https://github.com/example/acme-app.git");
    const launcher = Path.join(this.base, "fx");
    FS.writeFileSync(launcher, `#!/bin/sh\nexec node ${JSON.stringify(Path.resolve("scripts/mobile-behavior/fake-fx.ts"))} "$@"\n`, { mode: 0o755 });
    const instance = (displayName: string) => ({ driver: "fx", displayName, environment: [{ name: "T3_EVAL_FX_CONTROL_DIR", value: this.control, sensitive: false }], config: { enabled: true, binaryPath: launcher } });
    const settings: any = { providerInstances: { evalbot: instance("Eval Bot"), evalbot_two: instance("Second Bot") } };
    this.options.settings?.(settings);
    this.settings = settings;
    FS.writeFileSync(Path.join(this.base, "userdata/settings.json"), JSON.stringify(settings));
    [this.port, this.proxyPort, this.controlPort] = [await freePort(), await freePort(), await freePort()];
    await this.start();
    const proxy = CP.spawn("node", ["scripts/cc/proxy.ts", String(this.port), String(this.proxyPort), String(this.controlPort), this.log], { stdio: ["ignore", "pipe", "inherit"] });
    children.add(proxy); await new Promise<void>((resolve) => proxy.stdout!.once("data", () => resolve()));
    this.token = this.cli("auth", "session", "issue", "--base-dir", this.base, "--token-only").trim().split("\n").at(-1)!.trim();
    this.environmentId = (await (await fetch(`${this.origin}/.well-known/t3/environment`)).json() as any).environmentId;
    if (!this.options.bare) this.projectId = await this.project("acme-app", this.workspace);
    return this;
  }
  settings: any;
  get origin() { return `http://127.0.0.1:${this.port}`; }
  headers() { return { authorization: `Bearer ${this.token}`, [ORCHESTRATION_PROTOCOL_HEADER]: String(ORCHESTRATION_PROTOCOL_VERSION) }; }
  /** On loopback only: a server on every address tells clients of them, and they would go round the link. */
  async start() {
    const out = FS.openSync(Path.join(ROOT, `server-${this.name}.log`), "a"); const [command, ...rest] = this.program;
    this.process = CP.spawn(command!, [...rest, "serve", "--host", "127.0.0.1", "--port", String(this.port), "--base-dir", this.base, "--no-browser", "--log-level", "warn", ...(this.options.bare ? [] : [this.workspace])], { env: { ...process.env, T3CODE_ENVIRONMENT_LABEL: `Machine ${this.name.toUpperCase()}`, ...this.options.env, HOME: Path.join(this.base, "home"), T3CODE_TELEMETRY_ENABLED: "false" }, stdio: ["ignore", out, out] });
    children.add(this.process);
    if (!(await until(async () => { const status = await fetch(`${this.origin}/api/auth/session`).then((r) => r.status, () => 0); return status !== 0 && status !== 503; }, 120_000))) throw new Error(`Server ${this.name} never started`);
  }
  async stop(signal: NodeJS.Signals = "SIGTERM") { const child = this.process!; const closed = new Promise((resolve) => child.once("exit", resolve)); child.kill(signal); await Promise.race([closed, sleep(20_000).then(() => child.kill("SIGKILL"))]); children.delete(child); }
  async link(path: string) { await fetch(`http://127.0.0.1:${this.controlPort}/${path}`); }
  hold(name: string, re: string) { return this.link(`hold?name=${encodeURIComponent(name)}&re=${encodeURIComponent(re)}`); }
  release(name: string) { return this.link(`release?name=${encodeURIComponent(name)}`); }
  /** Holds back everything that asks for this thread's detail. */
  holdThread(id: string) { return this.hold(id, `(orchestration\\.(subscribeThread|getThread(Projection|Family))|/api/orchestration/threads/).*${id}`); }
  /** Holds the thread itself back and lets a client read the newest page for its waiting requests, all a stock server offers. */
  holdSync(id: string) { return this.hold(id, `(orchestration\\.(subscribeThread|getThread(Projection|Family)) ${id}|/threads/${id}/bounded.*historyGap)`); }
  requests(since = 0): Array<{ at: number; what: string; held?: boolean }> { return FS.existsSync(this.log) ? FS.readFileSync(this.log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => entry.at >= since) : []; }
  pages(id: string, since = 0) { return this.requests(since).filter(({ what }) => what.includes(id) && /subscribeThread|\/threads\//.test(what)); }
  pairingUrl = (base = `http://${HOST}:${this.proxyPort}`) => /Pair URL:\s*(\S+)/.exec(this.cli("auth", "pairing", "create", "--base-dir", this.base, "--base-url", base, "--ttl", "30m", "--label", "check"))![1]!;
  async rpc(method: string, payload: any): Promise<any> {
    const answer = await fetch(`${this.origin}/api/auth/websocket-ticket`, { method: "POST", headers: this.headers() });
    const { ticket } = (await answer.json()) as { ticket: string };
    const origin = this.origin;
    return Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      const protocol = yield* Layer.build(RpcClient.layerProtocolSocket().pipe(
        Layer.provide(Socket.layerWebSocket(`${origin.replace("http", "ws")}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}&wsTicket=${encodeURIComponent(ticket)}`)),
        Layer.provide(RpcSerialization.layerJson), Layer.provide(NodeWS.layerWebSocketConstructor)));
      const client: any = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));
      return yield* client[method](payload);
    }) as any).pipe(Effect.timeout("60 seconds")) as any);
  }
  command(input: any) { return this.rpc("orchestration.dispatchCommand", { commandId: uuid(), ...input }); }
  async project(title: string, workspaceRoot: string) {
    FS.mkdirSync(workspaceRoot, { recursive: true }); const projectId = uuid();
    const answer = await fetch(`${this.origin}/api/projects/mutate`, { method: "POST", headers: { ...this.headers(), "content-type": "application/json" }, body: JSON.stringify({ type: "project.create", commandId: uuid(), projectId, title, workspaceRoot }) });
    if (!answer.ok) throw new Error(`project ${answer.status} ${(await answer.text()).slice(0, 200)}`);
    return projectId;
  }
  view(id: string) { return this.rpc("orchestration.getThreadProjection", { threadId: id }); }
  async launch(title: string, text: string | null, more: { mode?: string; instance?: string; wait?: boolean } = {}) {
    const id = uuid();
    await this.rpc("orchestration.launchThread", { commandId: uuid(), threadId: id, projectId: this.projectId, title, modelSelection: { instanceId: more.instance ?? "evalbot", model: "eval/scripted" }, runtimeMode: more.mode ?? "full-access", interactionMode: "default", workspaceStrategy: { type: "root" }, ...(text === null ? {} : { initialMessage: { text, attachments: [] } }) });
    if (more.wait !== false && text !== null) await this.settled(id);
    return id;
  }
  async send(id: string, text: string) { const messageId = uuid(); await this.command({ type: "message.dispatch", threadId: id, messageId, text, attachments: [], dispatchMode: { type: "queue_after_active" }, createdBy: "user", creationSource: "server" }); return messageId; }
  async settled(id: string) { if (!(await until(async () => { const { runs } = await this.view(id); return runs.length > 0 && runs.every((r: any) => ["completed", "failed", "interrupted", "cancelled"].includes(r.status)); }, 120_000))) throw new Error(`Thread never settled: ${JSON.stringify((await this.view(id)).runs.map((r: any) => r.status))}`); }
  async turn(id: string, text: string) { await this.send(id, text); await sleep(700); await this.settled(id); }
  async interrupt(id: string, more: object = {}) { const active = (await this.view(id)).runs.find((r: any) => ["running", "starting", "preparing", "waiting"].includes(r.status)); await this.command({ type: "run.interrupt", threadId: id, runId: active.id, ...more }); }
  async running(id: string) { if (!(await until(async () => (await this.view(id)).runs.some((r: any) => r.status === "running"), 40_000))) throw new Error("No running turn"); }
  /** A file in the folder of the scripted agent, which reads some of them as switches. */
  put(name: string) { FS.writeFileSync(Path.join(this.control, name), ""); }
  take(name: string) { FS.rmSync(Path.join(this.control, name), { force: true }); }
  letGo(key: string) { FS.writeFileSync(Path.join(this.control, `release-${key}`), ""); }
  db<A>(use: (db: Sqlite.DatabaseSync) => A, readOnly = false): A { const db = new Sqlite.DatabaseSync(Path.join(this.base, "userdata/statev2.sqlite"), { readOnly, timeout: 10_000 }); try { return use(db); } finally { db.close(); } }
  async runs(id: string) { return (await this.view(id)).runs.map((r: any) => `${r.status}${r.queueHeld ? `:held(${r.queueHoldCause ?? "-"})` : ""}`) as string[]; }
}
