// Temporary, not for merge: the disposable server that every client check runs against.
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FS from "node:fs";
import * as Path from "node:path";
import { startEnvironment } from "./mobile-behavior/environment.ts";

export const ROOT = process.env.CHECK_ROOT!;
export const BASE = Path.join(ROOT, "env");
export const CONTROL = process.env.T3_CHECK_CONTROL!;
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
FS.mkdirSync(CONTROL, { recursive: true });
const flag = (name: string) => Path.join(CONTROL, name);
export const on = (...names: string[]) => names.forEach((name) => FS.writeFileSync(flag(name), ""));
export const off = (...names: string[]) => names.forEach((name) => FS.rmSync(flag(name), { force: true }));
/** No frame of any thread and no snapshot leaves the server while this is true. */
export const held = () => FS.existsSync(flag("hold-thread"));

export const results: Array<{ name: string; ok: boolean; detail: string }> = [];
export const check = (name: string, ok: boolean, detail: unknown = "") => {
  const text = typeof detail === "string" ? detail : JSON.stringify(detail);
  results.push({ name, ok, detail: text });
  console.log(`${ok ? "PASS" : "FAIL"} ${name} | ${text.slice(0, 600)}`);
};
export const SECRET = "made-up-value-509";

export interface Check {
  readonly port: number;
  readonly environmentId: string;
  readonly pairingUrl: () => Promise<string>;
  readonly launch: (title: string, script: string) => Promise<string>;
  readonly view: (id: string) => Promise<any>;
  readonly pending: (id: string) => Promise<any>;
  readonly answerQuestion: (id: string, option: string) => Promise<void>;
  readonly outcome: (id: string, ms?: number) => Promise<string>;
}

const uuid = () => crypto.randomUUID();
export const withServer = async (body: (server: Check) => Promise<void>) => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const env = (yield* startEnvironment({ baseDir: BASE, deviceHost: "127.0.0.1" })) as any;
        const context = yield* Effect.context<any>();
        const run = (effect: any): Promise<any> => Effect.runPromise(Effect.provideContext(effect, context) as any);
        const view = (id: string) => run(env.client["orchestration.getThreadProjection"]({ threadId: id }));
        const pending = (id: string) => run(env.client["orchestration.getPendingRequests"]({ threadId: id }));
        const server: Check = {
          port: Number(new URL(env.origin).port),
          environmentId: env.environmentId,
          pairingUrl: () => run(env.pairingUrl()),
          view,
          pending,
          launch: async (title, script) => {
            const id = uuid();
            await run(env.client["orchestration.launchThread"]({
              commandId: uuid(), threadId: id, projectId: env.projectId, title,
              modelSelection: { instanceId: "evalbot", model: "eval/scripted" },
              runtimeMode: script.startsWith("approval") ? "approval-required" : "full-access",
              interactionMode: "default", workspaceStrategy: { type: "root" },
              initialMessage: { text: `Go. [[chk:${script}]]`, attachments: [] },
            }));
            const wanted = script === "both" ? 2 : 1;
            for (let attempt = 0; attempt < 120; attempt++) {
              const now = await view(id);
              const open = now.runtimeRequests.filter((entry: any) => entry.status === "pending").length +
                now.turnItems.filter((item: any) => /^(secret|link)_request$/.test(item.type) && item.status === "waiting").length;
              if (open >= wanted) { console.log(`INFO ${script}: the thread's mode is ${now.thread.runtimeMode}`); return id; }
              if (now.runs.some((entry: any) => ["failed", "completed"].includes(entry.status)))
                throw new Error(`${script} ended early: ${JSON.stringify(now.messages.at(-1)?.text)?.slice(0, 400)} ${JSON.stringify(now.turnItems.filter((item: any) => item.type === "error"))?.slice(0, 400)}`);
              await sleep(500);
            }
            throw new Error(`${script} never asked`);
          },
          answerQuestion: async (id, option) => {
            const now = await view(id);
            const open = now.runtimeRequests.find((entry: any) => entry.status === "pending");
            const card = now.turnItems.find((item: any) => item.type === "user_input_request" && item.requestId === open.id);
            await run(env.client["orchestration.dispatchCommand"]({
              type: "runtime-request.respond", commandId: uuid(), threadId: id, requestId: open.id,
              answers: { [card.questions[0].id]: option },
            }));
          },
          /** What the agent says it was told, once its turn has ended. */
          outcome: async (id, ms = 30_000) => {
            const end = Date.now() + ms;
            for (;;) {
              const said = (await view(id)).messages.filter((message: any) => message.role === "assistant").map((message: any) => message.text).join(" ");
              if (said.includes("RESULT ") && said.trim().endsWith("}")) return said;
              if (Date.now() > end) return `nothing (${said.slice(0, 100)})`;
              await sleep(500);
            }
          },
        };
        yield* Effect.promise(() => body(server));
      }),
    ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)) as any) as Effect.Effect<void>,
  );
};

/** What the read sends for a secret card, and that nothing typed into it is anywhere in the thread. */
export const secretCardFields = async (server: Check, id: string) => {
  const item = (await server.pending(id)).turnItems.find((entry: any) => entry.type === "secret_request");
  return Object.fromEntries(Object.entries(item ?? {}).filter(([key, value]) => value !== null && /label|reason|value|secret|ref|url|placeholder|fields|delivery/i.test(key)));
};
export const itemOf = async (server: Check, id: string, type: string) => (await server.view(id)).turnItems.find((entry: any) => entry.type === type);
export const until = async (what: () => Promise<boolean> | boolean, ms = 25_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await what()) return true; await sleep(400); }
  return what();
};
export const finish = (out: string) => {
  FS.writeFileSync(Path.join(out, "results.json"), JSON.stringify(results, null, 2));
  const failed = results.filter((entry) => !entry.ok);
  console.log(`\n===== ${results.length - failed.length} passed, ${failed.length} failed`);
  for (const { name, detail } of failed) console.log(`FAIL ${name} | ${detail.slice(0, 600)}`);
  process.exit(0);
};
