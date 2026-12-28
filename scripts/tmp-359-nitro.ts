// Temporary, not for merge: the saved-copy header and a thread whose settings cannot be read.
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { startEnvironment } from "./mobile-behavior/environment.ts";
import * as kit from "./tmp-mobile-kit.ts";

const FIELDS = [
  { key: "branch", title: "Branch cannot be read", button: /^Continue without a branch$/ },
  { key: "worktreePath", title: "Folder cannot be read", button: /^Use the project folder$/ },
  { key: "modelSelection", title: "Model cannot be read", button: /^Use (?!the|Supervised)/ },
  { key: "runtimeMode", title: "Access mode cannot be read", button: /^Use Supervised$/, column: "runtime_mode" },
  { key: "interactionMode", title: "Plan mode cannot be read", button: /^Turn plan mode off$/, column: "interaction_mode" },
  { key: "toolOverrides", title: "Tool switches cannot be read", button: /^Use the default tools$/ },
  { key: "projectId", title: "Project cannot be read", button: /^Choose a project$/ },
] as const;

// Seeded through the server's own commands: a finished turn, a turn a person stopped, and two messages held behind it.
const seeded = await Effect.runPromise(
  Effect.scoped(
    Effect.gen(function* () {
      const env = (yield* startEnvironment({ baseDir: kit.BASE, deviceHost: "127.0.0.1" })) as any;
      const saved = yield* env.launch("Offline reading", "Summarize the module. [[eval:reply]]");
      yield* env.settled(saved);
      const held = Effect.fn(function* (title: string, key: string) {
        const id = yield* env.launch(title, "First question. [[eval:reply]]");
        yield* env.settled(id);
        yield* env.send(id, `Second question. [[eval:hold:${key}]]`);
        const run = yield* env.until("a running turn", id, (value: any) =>
          value.runs.find((entry: any) => entry.status === "running"),
        );
        yield* env.send(id, "First held message");
        yield* env.send(id, "Second held message");
        yield* env.until("two queued runs", id, (value: any) =>
          value.runs.filter((entry: any) => entry.status === "queued").length === 2 ? true : undefined,
        );
        yield* env.client["orchestration.dispatchCommand"]({
          type: "run.interrupt",
          commandId: yield* env.command,
          threadId: id,
          runId: run.id,
          holdQueue: true,
        });
        yield* env.until("a held queue", id, (value: any) =>
          value.runs.some((entry: any) => entry.id === run.id && entry.status === "interrupted") &&
          value.runs.filter((entry: any) => entry.status === "queued" && entry.queueHeld).length === 2
            ? true
            : undefined,
        );
        return id as string;
      });
      const control = yield* held("Every setting can be read", "control");
      const damaged: Record<string, string> = {};
      for (const field of FIELDS) damaged[field.key] = yield* held(field.title, field.key);
      return {
        port: Number(new URL(env.origin).port),
        environmentId: env.environmentId as string,
        saved: saved as string,
        control,
        damaged,
      };
    }),
  ).pipe(
    Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)) as any,
  ) as Effect.Effect<any>,
);
console.log("SEEDED", JSON.stringify(Object.keys(seeded.damaged)));
const open = async (threadId: string, title: string) => {
  await kit.openUrl(kit.threadUrl(seeded.environmentId, threadId));
  await kit.waitFor(new RegExp(title), 60_000);
  await kit.sleep(4000);
};
const PILL = /^\d+ queued|^Open queue/i;
const openQueue = async () => {
  for (let attempt = 0; attempt < 8 && !kit.has(/^Queue paused$/); attempt++) {
    await kit.tap(PILL);
    await kit.sleep(4000);
  }
  await kit.waitFor(/^Queue paused$/);
};
const closeQueue = async () => {
  for (let attempt = 0; attempt < 8 && kit.has(/^Queue paused$/); attempt++) {
    if (kit.has(/^(Close|Done)$/)) await kit.tap(/^(Close|Done)$/);
    else await kit.swipeDown();
    await kit.sleep(3000);
  }
  await kit.waitGone(/^Queue paused$/);
};
const press = async (button: RegExp, done: () => boolean) => {
  for (let attempt = 1; attempt <= 8; attempt++) {
    // A press held a little longer still counts as a press, and is less easily lost on a loaded runner.
    await kit.tap(button, attempt % 2 === 0 ? "longPressOn" : "tapOn");
    for (let wait = 0; wait < 6; wait++) {
      if (done()) return attempt;
      await kit.sleep(2500);
    }
  }
  return 0;
};

const damage = () =>
  kit.database((db) => {
    for (const field of FIELDS) {
      db.prepare(
        "UPDATE orchestration_v2_projection_threads SET payload_json = json_set(payload_json, ?, 7) WHERE thread_id = ?",
      ).run(`$.${field.key}`, seeded.damaged[field.key]);
      const id = seeded.damaged[field.key];
      if ("column" in field)
        db.exec(`UPDATE orchestration_v2_projection_threads SET ${field.column} = 'unknown' WHERE thread_id = '${id}'`);
      if (field.key === "projectId")
        db.exec(`UPDATE orchestration_v2_projection_threads SET project_id = '' WHERE thread_id = '${id}'`);
    }
  }, false);
if (process.env.CHECK_SEED_ONLY) {
  damage();
  await kit.startServer(seeded.port);
  for (const thread of (await kit.shell(seeded.port)).threads)
    console.log("THREAD", JSON.stringify([thread.title, thread.unreadableFields, thread.branch, thread.runtimeMode, thread.latestRun?.status]));
  await kit.stopServer();
  process.exit(0);
}

await kit.startServer(seeded.port);
await kit.bootDevice();
await kit.pair(seeded.port);

const only = process.env.CHECK_ONLY ? process.env.CHECK_ONLY.split(" ") : null;

// Values that the stored thread's contract refuses, written while the server is down.
await kit.stopServer();
damage();
await kit.startServer(seeded.port);

const NOTICE = /^Some settings of this thread cannot be read$/;
if (only === null) await kit.section("control", async () => {
  await open(seeded.control, "Every setting can be read");
  const seen = kit.capture("control-thread");
  kit.check("359 control: no notice card", !kit.has(NOTICE, seen));
  kit.check("359 control: the composer offers Resume thread", kit.has(/^Resume thread$/, seen));
  await openQueue();
  const sheet = kit.capture("control-queue");
  kit.check("359 control: queue sheet says Queue paused", kit.has(/^Queue paused$/, sheet));
  kit.check("359 control: queue sheet offers Resume queue", kit.has(/^Resume queue$/, sheet));
  kit.check("359 control: queue sheet offers Send now", kit.has(/^Send now/, sheet));
  await closeQueue();
});

for (const field of FIELDS.filter(({ key }) => only === null || only.includes(key)))
  await kit.section(field.key, async () => {
    const id = seeded.damaged[field.key]!;
    await open(id, field.title);
    const seen = kit.capture(`${field.key}-card`);
    kit.check(`359 ${field.key}: the notice card shows`, kit.has(NOTICE, seen));
    const button = seen.find((label) => field.button.test(label));
    kit.check(`359 ${field.key}: the card has its button`, button !== undefined, button);
    // This agent cannot resume its own session, so Resume thread only ever stands for the held queue here.
    kit.check(`359 ${field.key}: Resume thread is not offered`, !kit.has(/^Resume thread$/, seen));
    await openQueue();
    const sheet = kit.capture(`${field.key}-queue`);
    kit.check(`359 ${field.key}: the queue sheet lists the held messages`, kit.has(/^Actions for queued message 2$/, sheet) && kit.has(/^Queue paused$/, sheet));
    kit.check(`359 ${field.key}: no Resume queue`, !kit.has(/^Resume queue$/, sheet));
    kit.check(`359 ${field.key}: no Send now`, !kit.has(/^Send now/, sheet));
    if (field.key === "branch") {
      await kit.tap(/^Actions for queued message 1$/, "longPressOn");
      const menu = kit.capture("branch-queue-menu");
      kit.check("359 branch: the message menu has no Send now either", !kit.has(/^Send now/, menu) && kit.has(/^Remove$/, menu));
      kit.maestro([`- tapOn:\n    point: "50%,8%"`]);
      await kit.sleep(1500);
    }
    await closeQueue();
    if (button === undefined) return;
    if (field.key === "projectId") {
      await press(field.button, () => kit.has(/^Move thread$/));
      kit.capture("projectId-picker");
      await kit.tap(/^acme-app/);
      await kit.tap(/^Move thread$/);
      await kit.sleep(5000);
      const refused = kit.capture("projectId-moved-with-held-messages").find((label) => /^Finish or stop/.test(label));
      kit.check("359 projectId: a thread with held messages can be moved", refused === undefined, refused);
      if (refused === undefined) {
        await kit.waitGone(NOTICE, 45_000);
        await kit.sleep(3000);
        const after = kit.capture("projectId-fixed-with-held-messages");
        const project = kit.threadPayload(id).projectId;
        kit.check("359 projectId: the move stores a project", typeof project === "string", String(project));
        kit.check("359 projectId: Resume thread is offered again", kit.has(/^Resume thread$/, after));
        await openQueue();
        const fixed = kit.capture("projectId-queue-fixed");
        kit.check("359 projectId: Resume queue and Send now are back", kit.has(/^Resume queue$/, fixed) && kit.has(/^Send now/, fixed));
        kit.check("359 projectId: the queue stayed held", kit.has(/^Queue paused$/, fixed));
        return;
      }
      for (let attempt = 0; attempt < 4 && kit.has(/^Move thread$/); attempt++) await kit.tap(/^Close$/);
      await openQueue();
      for (const left of [1, 0]) {
        await kit.tap(/^Actions for queued message 1$/, "longPressOn");
        await kit.tap(/^Remove$/);
        await kit.sleep(4000);
        console.log("LEFT", left);
      }
      kit.capture("projectId-queue-emptied");
      await press(field.button, () => kit.has(/^Move thread$/));
      await kit.tap(/^acme-app/);
      await kit.tap(/^Move thread$/);
      await kit.waitGone(NOTICE, 45_000);
      kit.capture("projectId-fixed");
      const project = kit.threadPayload(id).projectId;
      kit.check("359 projectId: once the queue is empty the move stores a project", typeof project === "string", String(project));
      return;
    }
    const presses = await press(field.button, () => !kit.has(NOTICE));
    kit.check(`359 ${field.key}: pressing the button clears the card`, presses > 0, `${presses} press(es)`);
    const after = kit.capture(`${field.key}-fixed`);
    const stored = kit.threadPayload(id)[field.key];
    kit.check(`359 ${field.key}: the press stored a readable value`, stored !== 7 && stored !== false, JSON.stringify(stored));
    kit.check(`359 ${field.key}: Resume thread is offered again`, kit.has(/^Resume thread$/, after));
    await openQueue();
    const fixed = kit.capture(`${field.key}-queue-fixed`);
    kit.check(`359 ${field.key}: Resume queue and Send now are back`, kit.has(/^Resume queue$/, fixed) && kit.has(/^Send now/, fixed));
    kit.check(`359 ${field.key}: the queue stayed held`, kit.has(/^Queue paused$/, fixed));
    await closeQueue();
    if (field.key === "branch") {
      const runs = () =>
        kit.database((db) =>
          db
            .prepare("SELECT payload_json FROM orchestration_v2_projection_runs WHERE thread_id = ?")
            .all(id)
            .map((row) => JSON.parse(String(row.payload_json)) as { status: string }),
        );
      const before = runs().length;
      await kit.tap(/^Resume thread$/);
      await kit.sleep(8000);
      kit.capture("branch-resumed");
      const now = runs();
      kit.check(
        "359 branch: pressing Resume thread starts work",
        now.length > before || now.some((run) => ["running", "starting", "preparing"].includes(run.status)),
        `${before} runs, then ${now.map((run) => run.status).join(", ")}`,
      );
    }
  });

kit.finish();
await kit.stopServer();
process.exit(0);
