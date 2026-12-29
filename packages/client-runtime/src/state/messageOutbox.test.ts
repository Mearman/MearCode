import { describe, expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  type OrchestrationV2CommandOutcome,
  OrchestrationV2DispatchCommandError,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";

import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import { BearerConnectionTarget } from "../connection/model.ts";
import type * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { dispatchInSession } from "../operations/commands.ts";
import { CommandOutboxStore, makeCommandOutboxStore } from "../platform/commandOutboxStore.ts";
import { currentSession, EnvironmentRpcUnavailableError } from "../rpc/client.ts";
import type { RpcSession } from "../rpc/session.ts";
import { makeCommandOutbox } from "./commandOutbox.ts";
import { EMPTY_SHELL_STATE, type EnvironmentShellState } from "./environmentShells.ts";
import { messageActionOf } from "./messageActions.ts";

const ENVIRONMENT = EnvironmentId.make("environment");
const THREAD = ThreadId.make("thread");
const thread = { environmentId: ENVIRONMENT, threadId: THREAD };
const RUN = RunId.make("run-1");
const NOW = DateTime.makeUnsafe("2026-12-01T10:00:00.000Z");
const LATER = DateTime.makeUnsafe("2026-12-01T11:00:00.000Z");

const ROW: OrchestrationV2ThreadShell = {
  id: THREAD,
  projectId: ProjectId.make("project"),
  title: "Thread",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "approval-required",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  createdBy: "user",
  creationSource: "web",
  providerInstanceId: ProviderInstanceId.make("codex"),
  lineage: { rootThreadId: THREAD, parentThreadId: null, relationshipToParent: null },
  forkedFrom: null,
  activeProviderThreadId: null,
  latestRunId: null,
  activeRunId: null,
  status: "idle",
  pendingRuntimeRequest: null,
  latestVisibleMessage: null,
  itemCount: 0,
  visibleItemCount: 0,
  deletedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  pullRequests: [],
  latestUserMessageAt: null,
  hasActionableProposedPlan: false,
};
const working = { latestRunId: RUN, activeRunId: RUN, latestRunRequestedAt: NOW } as const;

const refusal = (command: OrchestrationV2Command, reason?: string) =>
  new OrchestrationV2DispatchCommandError({
    commandId: command.commandId,
    commandType: command.type,
    message: "Refused.",
    ...(reason === undefined ? {} : { reason }),
  });

type Reply = "accept" | "lose" | { readonly refuse: string };
/** What is left on the device; a harness made anew on it is the app after a restart. */
const makeDisk = () => new Map<string, string>();

let randomCalls = 0;

const makeHarness = Effect.fn("TestMessageOutbox.makeHarness")(function* (options: {
  readonly disk?: Map<string, string>;
  readonly live?: boolean;
  readonly stock?: boolean;
  readonly row?: Partial<OrchestrationV2ThreadShell>;
  /** By message text, and for a command without one by its type. */
  readonly replies?: Readonly<Record<string, ReadonlyArray<Reply>>>;
  readonly outcome?: OrchestrationV2CommandOutcome;
}) {
  const disk = options.disk ?? makeDisk();
  const sent = yield* Queue.unbounded<OrchestrationV2Command>();
  const taken = new Map<string, number>();
  const makeSession = () =>
    ({
      initialConfig: Effect.succeed({
        environment: { capabilities: options.stock ? {} : { storedCommands: true } },
      }),
      client: {
        [ORCHESTRATION_V2_WS_METHODS.resolveCommand]: () =>
          Effect.succeed(options.outcome ?? { outcome: "not-seen" }),
        [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
          Effect.gen(function* () {
            const key = command.type === "message.dispatch" ? command.text : command.type;
            const count = taken.get(key) ?? 0;
            taken.set(key, count + 1);
            const reply = options.replies?.[key]?.[count] ?? "accept";
            yield* Queue.offer(sent, command);
            if (reply === "accept") return { sequence: 10 };
            if (reply === "lose") {
              return yield* new EnvironmentRpcUnavailableError({
                environmentId: ENVIRONMENT,
                outcomeUnknown: true,
                message: "The connection dropped.",
              });
            }
            return yield* refusal(command, reply.refuse);
          }),
      },
    }) as unknown as RpcSession;
  const shellOf = (
    row: Partial<OrchestrationV2ThreadShell>,
    status: EnvironmentShellState["status"],
  ): EnvironmentShellState => ({
    ...EMPTY_SHELL_STATE,
    status,
    snapshot: Option.some<OrchestrationV2ShellSnapshot>({
      snapshotSequence: 1,
      schemaVersion: 2,
      eventLogId: "log",
      archivedThreads: [],
      projects: [],
      threads: [{ ...ROW, ...row }],
    }),
  });
  const session = yield* SubscriptionRef.make(
    options.live === true ? Option.some(makeSession()) : Option.none<RpcSession>(),
  );
  const shell = yield* SubscriptionRef.make(
    shellOf(options.row ?? {}, options.live === true ? "live" : "cached"),
  );
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: new BearerConnectionTarget({
      environmentId: ENVIRONMENT,
      label: "Test",
      connectionId: "test",
    }),
    session,
  } as unknown as EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (_environmentId, effect) =>
    Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const store = makeCommandOutboxStore({
    modify: (next) =>
      Effect.sync(() => {
        const { entries, cursors } = next({
          entries: disk.get("entries") ?? null,
          cursors: disk.get("cursors") ?? null,
        });
        if (entries !== undefined) disk.set("entries", entries);
        if (cursors !== undefined) disk.set("cursors", cursors);
      }),
    keeping: Stream.make("kept"),
  });
  const outbox = yield* makeCommandOutbox({
    shells: { changes: () => SubscriptionRef.changes(shell) },
    registry: { run },
    runInLane: (_thread, effect) => effect,
    show: (_thread, _update, effect) => effect,
  }).pipe(
    Effect.provideService(CommandOutboxStore, store),
    // Distinct per call, so that a resend under a new id shows.
    Effect.provideService(
      SecureRandom.SecureRandom,
      SecureRandom.make((size) => new Uint8Array(size).fill(++randomCalls % 256)),
    ),
  );
  yield* Stream.runDrain(outbox.queued(ENVIRONMENT)).pipe(Effect.forkScoped);

  const send = (text: string, more: Partial<Parameters<typeof messageActionOf>[0]> = {}) => {
    const toAction = messageActionOf({
      threadId: THREAD,
      message: {
        messageId: MessageId.make(`message-${text}`),
        role: "user",
        text,
        attachments: [],
      },
      runtimeMode: options.row?.runtimeMode ?? ROW.runtimeMode,
      interactionMode: "default",
      ...more,
    });
    if (toAction === undefined) return Effect.die("The message cannot be stored.");
    return outbox.sendMessage(
      thread,
      { toAction, hasFiles: false, onStored: Effect.void },
      (commandId) =>
        run(
          ENVIRONMENT,
          currentSession().pipe(
            Effect.flatMap((current) =>
              dispatchInSession(current, {
                type: "message.dispatch",
                commandId,
                threadId: THREAD,
                messageId: MessageId.make(`message-${text}`),
                text,
                attachments: [],
                createdBy: "user",
                creationSource: "web",
                deliveryIntent: "auto",
                dispatchMode: { type: "start_immediately" },
              }),
            ),
          ),
        ),
    );
  };
  const stored = store
    .update((entries) => entries)
    .pipe(
      Effect.map(({ entries }) =>
        entries.map(({ action, state, failure }) => [
          "text" in action ? action.text : action.type,
          state,
          failure?.reason,
        ]),
      ),
    );
  /** Lets everything that can happen without the passing of time happen, and then retries. */
  const settle = Effect.gen(function* () {
    for (let step = 0; step < 6; step++) {
      yield* TestClock.adjust("20 seconds");
    }
  });
  return {
    disk,
    outbox,
    store,
    send,
    stored,
    settle,
    show: (
      row: Partial<OrchestrationV2ThreadShell>,
      status: "live" | "cached" = "live",
      { settle: settles }: { readonly settle: boolean } = { settle: true },
    ) =>
      Effect.gen(function* () {
        if (status === "live" && Option.isNone(yield* SubscriptionRef.get(session))) {
          yield* SubscriptionRef.set(session, Option.some(makeSession()));
        }
        if (status === "cached") yield* SubscriptionRef.set(session, Option.none());
        yield* SubscriptionRef.set(shell, shellOf(row, status));
        if (settles) yield* settle;
        else yield* TestClock.adjust(0);
      }),
    sent: Queue.clear(sent),
  };
});
const idOf = (commands: ReadonlyArray<OrchestrationV2Command>) =>
  commands.map(({ commandId }) => commandId);
const texts = (commands: ReadonlyArray<OrchestrationV2Command>) =>
  commands.map((command) => (command.type === "message.dispatch" ? command.text : command.type));

describe.each([
  ["MearCode", false],
  ["stock", true],
] as const)("messages that wait on the device, against %s", (_name, stock) => {
  it.effect("sends at once on a live link with the command it is given, and keeps nothing", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ stock, live: true });
      expect(yield* h.send("now")).toEqual({ sequence: 10 });
      expect(yield* h.sent).toMatchObject([
        { text: "now", deliveryIntent: "auto", dispatchMode: { type: "start_immediately" } },
      ]);
      yield* h.settle;
      expect(yield* h.stored).toEqual([]);
      expect(yield* h.sent).toEqual([]);
    }),
  );

  it.effect("keeps messages over a restart, and sends each once and in order", () =>
    Effect.gen(function* () {
      const before = yield* makeHarness({ stock, row: { itemCount: 4 } });
      expect(yield* before.send("one")).toMatchObject({ waits: true });
      yield* before.send("two", { dispatchMode: "queue" });
      const after = yield* makeHarness({ stock, disk: before.disk, row: { itemCount: 4 } });
      expect(yield* after.stored).toEqual([
        ["one", "waiting", undefined],
        ["two", "waiting", undefined],
      ]);
      // Somebody else's run is active on arrival. Neither message says to join it.
      yield* after.show({ ...working, itemCount: 4 });
      const sent = yield* after.sent;
      expect(sent).toMatchObject([
        { text: "one", dispatchMode: { type: "start_immediately" } },
        { text: "two", dispatchMode: { type: "queue_after_active" } },
      ]);
      for (const command of sent) expect(command).not.toHaveProperty("deliveryIntent");
      expect(yield* after.stored).toEqual([]);
    }),
  );

  it.effect("repeats a message whose reply was lost under the same id, as an ordinary one", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ stock, live: true, replies: { hello: ["lose"] } });
      expect(yield* h.send("hello")).toMatchObject({ waits: true });
      yield* h.settle;
      const sent = yield* h.sent;
      expect(sent).toHaveLength(2);
      expect(new Set(idOf(sent)).size).toBe(1);
      expect(sent[1]).not.toHaveProperty("deliveryIntent");
      expect(yield* h.stored).toEqual([]);
    }),
  );

  it.effect("returns a refusal on a live link to the sender, who has the text", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({
        stock,
        live: true,
        replies: { no: [{ refuse: "not-allowed" }] },
      });
      const error = yield* Effect.flip(h.send("no"));
      expect(error).toMatchObject({ _tag: "OrchestrationV2DispatchCommandError" });
      expect(yield* h.stored).toEqual([]);
    }),
  );

  it.effect("a refused message holds back the later ones until the person lets them go", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ stock, replies: { one: [{ refuse: "not-allowed" }] } });
      yield* h.send("one");
      yield* h.send("two");
      yield* h.show({});
      expect(texts(yield* h.sent)).toEqual(["one"]);
      expect(yield* h.stored).toEqual([
        ["one", "failed", "not-allowed"],
        ["two", "waiting", undefined],
      ]);
      const { entries } = yield* h.store.update((all) => all);
      yield* h.outbox.sendTheRest(entries[0]!.commandId);
      yield* h.settle;
      expect(texts(yield* h.sent)).toEqual(["two"]);
      // The refused text stays until it is taken back.
      const back = yield* h.outbox.takeBack(entries[0]!.commandId);
      expect(back?.action).toMatchObject({ text: "one" });
      expect(yield* h.stored).toEqual([]);
    }),
  );

  it.effect("takes back a message that was never attempted", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ stock });
      yield* h.send("typo");
      const { entries } = yield* h.store.update((all) => all);
      expect((yield* h.outbox.takeBack(entries[0]!.commandId))?.action).toMatchObject({
        text: "typo",
      });
      yield* h.show({});
      expect(yield* h.sent).toEqual([]);
    }),
  );

  it.effect("a steer goes to the run on screen, and is a queued message once that is over", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({
        stock,
        row: working,
        // A stock server is never asked: there the device compares the run itself.
        replies: stock ? {} : { late: [{ refuse: "run-ended" }] },
      });
      yield* h.send("steer", { dispatchMode: "steer" });
      yield* h.show(working);
      expect(yield* h.sent).toMatchObject([
        { dispatchMode: { type: "steer_active", targetRunId: RUN } },
      ]);

      yield* h.show(working, "cached");
      yield* h.send("late", { dispatchMode: "steer" });
      yield* h.show({
        latestRunId: RunId.make("run-2"),
        activeRunId: RunId.make("run-2"),
        latestRunRequestedAt: LATER,
      });
      const sent = yield* h.sent;
      expect(sent.at(-1)).toMatchObject({
        text: "late",
        dispatchMode: { type: "queue_after_active" },
      });
      expect(new Set(idOf(sent)).size).toBe(sent.length);
      expect(yield* h.stored).toEqual([]);
    }),
  );

  it.effect("refuses to settle a thread while a message for it waits", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ stock });
      yield* h.send("first");
      const error = yield* Effect.flip(
        h.outbox.queueWhenOffline(thread, { type: "settle" }, () =>
          Effect.succeed({ sequence: 1 }),
        ),
      );
      expect(error).toMatchObject({ _tag: "MessagesWaitError" });
    }),
  );

  it.effect("a message takes back a settle that has not gone out", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ stock });
      yield* h.outbox.queueWhenOffline(thread, { type: "settle" }, () =>
        Effect.fail(
          new EnvironmentRpcUnavailableError({ environmentId: ENVIRONMENT, message: "Offline." }),
        ),
      );
      expect(yield* h.stored).toEqual([["settle", "waiting", undefined]]);
      yield* h.send("go on");
      expect(yield* h.stored).toEqual([["go on", "waiting", undefined]]);
    }),
  );
});

it.effect("leaves a message alone that another tab is still sending", () =>
  Effect.gen(function* () {
    const one = yield* makeHarness({ live: true, replies: { hello: ["lose"] } });
    yield* one.send("hello");
    yield* one.sent;
    const other = yield* makeHarness({ disk: new Map(one.disk) });
    yield* other.show({}, "live", { settle: false });
    expect(yield* other.sent).toEqual([]);
    yield* TestClock.adjust("2 minutes");
    yield* other.settle;
    expect(texts(yield* other.sent)).toEqual(["hello"]);
  }),
);

describe("what a message was written against", () => {
  it.effect("gives back the first message of a thread that somebody has used since", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({});
      yield* h.send("first");
      yield* h.send("second");
      yield* h.show({ itemCount: 2, latestRunId: RUN, latestRunRequestedAt: NOW });
      expect(yield* h.sent).toEqual([]);
      expect(yield* h.stored).toEqual([
        ["first", "failed", "thread-changed"],
        ["second", "waiting", undefined],
      ]);
      const { entries } = yield* h.store.update((all) => all);
      yield* h.outbox.sendAnyway(entries[0]!.commandId);
      yield* h.settle;
      expect(texts(yield* h.sent)).toEqual(["first", "second"]);
    }),
  );

  it.effect("sends what was seen to MearCode, which compares it", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({
        row: { ...working, sendState: { stopCommandId: CommandId.make("stop") } },
      });
      yield* h.send("one", { runtimeMode: "full-access" });
      yield* h.send("two");
      yield* h.show({});
      const [one, two] = yield* h.sent;
      expect(one).toMatchObject({
        runtimeMode: "full-access",
        seen: {
          runtimeMode: "approval-required",
          latestRunId: RUN,
          stopCommandId: "stop",
          holdCauses: [],
          ownCommandIds: [],
        },
      });
      expect(two).toMatchObject({ seen: { ownCommandIds: [one!.commandId] } });
    }),
  );

  it.effect(
    "asks before a message written ahead of someone's Stop, and sends it once told to",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({ replies: { "go on": [{ refuse: "stopped-or-held" }] } });
        yield* h.send("go on");
        yield* h.show({ sendState: { stopCommandId: CommandId.make("theirs") } });
        expect(yield* h.stored).toEqual([["go on", "failed", "stopped-or-held"]]);
        const { entries } = yield* h.store.update((all) => all);
        const [refused] = yield* h.sent;
        yield* h.outbox.sendAnyway(entries[0]!.commandId);
        yield* h.settle;
        const [again] = yield* h.sent;
        expect(again).toMatchObject({ text: "go on", seen: { stopCommandId: "theirs" } });
        expect(again!.commandId).not.toBe(refused!.commandId);
        expect(yield* h.stored).toEqual([]);
      }),
  );

  it.effect("a message sent again under a new id still counts as this device's own", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ replies: { one: [{ refuse: "stopped-or-held" }] } });
      yield* h.send("one", { runtimeMode: "full-access" });
      yield* h.send("two");
      yield* h.show({});
      const { entries } = yield* h.store.update((all) => all);
      yield* h.sent;
      yield* h.outbox.sendAnyway(entries[0]!.commandId);
      yield* h.settle;
      const [one, two] = yield* h.sent;
      expect(one!.commandId).not.toBe(entries[0]!.commandId);
      // The server refuses the second for the first one's mode unless that is named as seen.
      expect(two).toMatchObject({ text: "two", seen: { ownCommandIds: [one!.commandId] } });
    }),
  );

  it.effect("raises no mode on stock when it repeats a message whose reply was lost", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({
        stock: true,
        replies: { "thread.runtime-mode.set": ["lose"] },
      });
      yield* h.send("one", { runtimeMode: "full-access" });
      yield* h.show({});
      const { entries } = yield* h.store.update((all) => all);
      yield* h.outbox.sendAnyway(entries[0]!.commandId);
      yield* h.settle;
      expect(texts(yield* h.sent)).toEqual(["thread.runtime-mode.set"]);
      expect(yield* h.stored).toEqual([["one", "failed", "history-lost"]]);
    }),
  );

  it.effect("asks on stock after a Stop or a change of mode elsewhere, and sends nothing", () =>
    Effect.gen(function* () {
      const stopped = yield* makeHarness({ stock: true, row: working });
      yield* stopped.send("go on");
      yield* stopped.show({
        latestRunId: RUN,
        latestRunRequestedAt: NOW,
        latestRunStopRequested: true,
      });
      expect(yield* stopped.stored).toEqual([["go on", "failed", "stopped-or-held"]]);

      const lowered = yield* makeHarness({ stock: true, row: { runtimeMode: "full-access" } });
      yield* lowered.send("go on");
      yield* lowered.show({ runtimeMode: "approval-required" });
      expect(yield* lowered.stored).toEqual([["go on", "failed", "mode-changed"]]);

      const late = yield* makeHarness({ stock: true, row: working });
      yield* late.send("steer", { dispatchMode: "steer" });
      yield* late.show({
        latestRunId: RUN,
        latestRunRequestedAt: NOW,
        latestRunStopRequested: true,
      });
      expect(yield* late.stored).toEqual([["steer", "failed", "run-stopped"]]);
      expect([...(yield* stopped.sent), ...(yield* lowered.sent), ...(yield* late.sent)]).toEqual(
        [],
      );
    }),
  );

  it.effect("steers no other run that a restored stock server gave the same id", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ stock: true, row: working });
      yield* h.send("steer", { dispatchMode: "steer" });
      yield* h.show({ ...working, latestRunRequestedAt: LATER });
      expect(yield* h.sent).toMatchObject([
        { text: "steer", dispatchMode: { type: "queue_after_active" } },
      ]);
    }),
  );

  it.effect("asks once on stock for two messages that choose the same new mode", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ stock: true });
      yield* h.send("one", { runtimeMode: "full-access" });
      yield* h.send("two", { runtimeMode: "full-access" });
      yield* h.show({});
      expect(yield* h.stored).toEqual([
        ["one", "failed", "mode-changed"],
        ["two", "waiting", undefined],
      ]);
      const { entries } = yield* h.store.update((all) => all);
      yield* h.outbox.sendAnyway(entries[0]!.commandId);
      yield* h.settle;
      expect(texts(yield* h.sent)).toEqual(["thread.runtime-mode.set", "one"]);
    }),
  );

  it.effect("says that a stock server took the mode of a message that it then refused", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ stock: true, replies: { one: [{ refuse: "not-allowed" }] } });
      yield* h.send("one", { runtimeMode: "full-access" });
      yield* h.show({});
      const { entries } = yield* h.store.update((all) => all);
      yield* h.outbox.sendAnyway(entries[0]!.commandId);
      yield* h.settle;
      const { entries: left } = yield* h.store.update((all) => all);
      expect(left[0]?.failure).toMatchObject({
        reason: "not-allowed",
        modesBefore: { runtimeMode: "approval-required" },
      });
    }),
  );

  it.effect("asks instead of repeating once the server's history was lost", () =>
    Effect.gen(function* () {
      const before = yield* makeHarness({ live: true, replies: { work: ["lose"] } });
      const sending = yield* Effect.forkChild(before.send("work"));
      yield* Fiber.join(sending);
      const after = yield* makeHarness({
        disk: new Map(before.disk),
        outcome: { outcome: "unknown-history" },
      });
      yield* TestClock.adjust("5 minutes");
      yield* after.show({});
      expect(yield* after.sent).toEqual([]);
      expect(yield* after.stored).toEqual([["work", "failed", "history-lost"]]);
      const { entries } = yield* after.store.update((all) => all);
      const id = entries[0]!.commandId;
      yield* after.outbox.sendAnyway(id);
      yield* after.settle;
      expect(idOf(yield* after.sent)).toEqual([id]);
    }),
  );
});
