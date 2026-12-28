import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FS from "node:fs";
import * as Path from "node:path";
import { startEnvironment } from "./mobile-behavior/environment.ts";
import { BASE, SEED, state } from "./tmp-202-lib.ts";
const uuid = () => crypto.randomUUID();
const seeded = await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  const env = (yield* startEnvironment({ baseDir: BASE, deviceHost: "127.0.0.1" })) as any;
  const mutate = (input: any) => env.client["projects.mutate"]({ commandId: uuid(), ...input });
  const root = Path.join(BASE, "workspace/project-a"); FS.mkdirSync(root, { recursive: true });
  const a = uuid(); yield* mutate({ type: "project.create", projectId: a, title: "project-a", workspaceRoot: root });
  const b = (yield* env.shellAll()).projects.find((p: any) => p.title === "acme-app").id;
  // Project A is where continuing is turned off.
  yield* env.client["server.updateSettings"]({ patch: { projectSettingsOverrides: { [a]: { continueThreadsAfterServerUpdate: false } } } });
  const waits = Effect.fn(function* (title: string, project: string, script: string, count: number) {
    const id = uuid();
    yield* env.client["orchestration.launchThread"]({ commandId: uuid(), threadId: id, projectId: project, title, modelSelection: { instanceId: "evalbot", model: "eval/scripted" }, runtimeMode: "approval-required", interactionMode: "default", workspaceStrategy: { type: "root" }, initialMessage: { text: `Deploy it. [[eval:${script}]]`, attachments: [] } });
    yield* env.until("a waiting turn", id, (v: any) => v.runtimeRequests.filter((q: any) => q.status === "pending").length === count ? true : undefined);
    return id as string;
  });
  const t: Record<string, string> = {};
  t.approval = yield* waits("Waited for an approval", b, "approval", 1);
  t.question = yield* waits("Waited for a question", b, "question", 1);
  t.both = yield* waits("Waited for both", b, "both", 2);
  t.offApproval = yield* waits("Continuing off, approval", a, "approval", 1);
  t.offQuestion = yield* waits("Continuing off, question", a, "question", 1);
  yield* Effect.sleep("2 seconds");
  return { port: Number(new URL(env.origin).port), environmentId: env.environmentId, projects: { a, b }, threads: t };
})).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)) as any) as Effect.Effect<any>);
FS.writeFileSync(SEED, JSON.stringify(seeded, null, 2));
// The scope has ended, so the server was told to stop: this is what a planned restart leaves.
for (const [key, id] of Object.entries(seeded.threads)) console.log("STOPPED", key, JSON.stringify(state(id as string)));
process.exit(0);
