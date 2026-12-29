import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FS from "node:fs";
import * as Path from "node:path";
import { startEnvironment } from "./mobile-behavior/environment.ts";
import { BASE, SEED, db, runLine } from "./tmp-530-lib.ts";
const uuid = () => crypto.randomUUID();
const settingsFile = Path.join(BASE, "userdata/settings.json");
let instances: any;
const seeded = await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  const env = (yield* startEnvironment({ baseDir: BASE, deviceHost: "127.0.0.1", prepareWorkspace: () => Effect.sync(() => {
    const s = JSON.parse(FS.readFileSync(settingsFile, "utf8"));
    const one = s.providerInstances.evalbot; one.environment = one.environment.map((v: any) => ({ ...v, sensitive: false }));
    s.providerInstances = { evalbot: { ...one, displayName: "Eval Bot" }, evalbot_two: { ...one, displayName: "Machine Bot" }, evalbot_three: { ...one, displayName: "Project Bot" } };
    instances = s.providerInstances;
    FS.writeFileSync(settingsFile, JSON.stringify(s));
  }) })) as any;
  const mutate = (input: any) => env.client["projects.mutate"]({ commandId: uuid(), ...input });
  const root = Path.join(BASE, "workspace/project-a"); FS.mkdirSync(root, { recursive: true });
  const a = uuid(); yield* mutate({ type: "project.create", projectId: a, title: "project-a", workspaceRoot: root });
  const b = (yield* env.shellAll()).projects.find((p: any) => p.title === "acme-app").id;
  const control = Path.join(BASE, "control");
  const launch = Effect.fn(function* (title: string, o: any = {}) {
    const id = uuid();
    yield* env.client["orchestration.launchThread"]({ commandId: uuid(), threadId: id, projectId: o.project ?? b, title, modelSelection: { instanceId: o.instance ?? "evalbot", model: "eval/scripted" }, runtimeMode: "full-access", interactionMode: "default", workspaceStrategy: o.workspace ?? { type: "root" }, initialMessage: { text: o.text ?? "First question. [[eval:reply]]", attachments: [] } });
    if (!o.loose) yield* env.settled(id);
    return id as string;
  });
  const busy = Effect.fn(function* (id: string, key: string, queued: string[]) {
    yield* env.send(id, `Second question. [[eval:hold:${key}]]`);
    const run = yield* env.until("a running turn", id, (v: any) => v.runs.find((r: any) => r.status === "running"));
    for (const text of queued) yield* env.send(id, text);
    yield* env.until("queued", id, (v: any) => v.runs.filter((r: any) => r.status === "queued").length === queued.length ? true : undefined);
    return run.id as string;
  });
  const release = (key: string) => FS.writeFileSync(Path.join(control, `release-${key}`), "");
  const idle = (id: string) => env.until("nothing running", id, (v: any) => v.runs.every((r: any) => !["running", "starting", "preparing", "waiting"].includes(r.status)) ? true : undefined);
  const stop = Effect.fn(function* (title: string, texts: string[]) {
    const id = yield* launch(title); const runId = yield* busy(id, id.slice(0, 8), texts);
    yield* env.client["orchestration.dispatchCommand"]({ type: "run.interrupt", commandId: uuid(), threadId: id, runId, holdQueue: true });
    yield* idle(id); return id;
  });
  const t: Record<string, string> = {};
  const two = ["Add a test for the parser", "Then update the README"];
  t.stopResume = yield* stop("Stopped, resume the queue", two);
  t.stopCancel = yield* stop("Stopped, cancel from the composer", two);
  t.stopSend = yield* stop("Stopped, send a new message", ["Add a test for the parser"]);
  yield* Effect.sleep("2 seconds");
  return { port: Number(new URL(env.origin).port), environmentId: env.environmentId, projects: { a, b }, threads: t };
})).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)) as any) as Effect.Effect<any>);
const T = seeded.threads;
console.log("BEFORE INJECTION", JSON.stringify(Object.fromEntries(Object.entries(T).map(([k, id]) => [k, runLine(id as string)]))));
FS.writeFileSync(SEED, JSON.stringify(seeded, null, 2));
console.log("SEEDED", JSON.stringify(seeded)); console.log("RUNS", JSON.stringify(Object.fromEntries(Object.entries(T).map(([k, id]) => [k, runLine(id as string)]))));
process.exit(0);
