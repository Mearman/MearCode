import { describe, expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  RunId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  type OrchestrationV2CommandOutcome,
  OrchestrationV2DispatchCommandError,
  type OrchestrationV2ResolveCommandInput,
  type OrchestrationV2Run,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadFamily,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as TestClock from "effect/testing/TestClock";

import * as EnvironmentRegistry from "../connection/registry.ts";
import {
  AVAILABLE_CONNECTION_STATE,
  BearerConnectionTarget,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  CommandOutboxStorageError,
  CommandOutboxStore,
  makeCommandOutboxStore,
} from "../platform/commandOutboxStore.ts";
import type { CommandOutboxEntry, StoredAction } from "../platform/storedAction.ts";
import { scopeRequiredError } from "../rpc/client.ts";
import { isBranchPullRequestLinkedElsewhere } from "../threadPullRequests.ts";
import type { EnvironmentShellState, EnvironmentShellStatus } from "./shell.ts";
import {
  applyShellStreamEvent,
  getShellArrayReplacementIndex,
  type ShellStreamEvent,
} from "./shellReducer.ts";
import { v2Projection } from "./orchestrationV2TestFixtures.ts";
import { EMPTY_ENVIRONMENT_THREAD_STATE, type EnvironmentThreadState } from "./threadState.ts";
import { createThreadEnvironmentAtoms } from "./threadCommands.ts";
import * as ThreadCommandQueue from "./threadCommandQueue.ts";
import * as EnvironmentShells from "./environmentShells.ts";
import * as EnvironmentThreads from "./environmentThreads.ts";
import type * as ThreadHistoryController from "./threadHistoryController.ts";

const ENVIRONMENT_ID = EnvironmentId.make("remote");
const THREAD_ID = ThreadId.make("thread");
const NOW = DateTime.makeUnsafe("2026-09-12T10:00:00.000Z");
const FUTURE = DateTime.makeUnsafe("2099-01-01T00:00:00.000Z");
const SNAPSHOT: OrchestrationV2ShellSnapshot = {
  snapshotSequence: 1,
  schemaVersion: 2,
  archivedThreads: [],
  projects: [],
  threads: [
    {
      id: THREAD_ID,
      projectId: ProjectId.make("project"),
      title: "Remote thread",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
      providerInstanceId: ProviderInstanceId.make("codex"),
      lineage: { rootThreadId: THREAD_ID, parentThreadId: null, relationshipToParent: null },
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
    },
  ],
};

let randomCalls = 0;

const makeHarness = Effect.fn("TestThreadCommands.makeHarness")(function* (options?: {
  readonly threadChanges?: Stream.Stream<EnvironmentThreadState>;
  readonly loadEarlier?: () => Effect.Effect<ThreadHistoryController.ThreadHistoryLoadEarlierResult>;
  readonly reconcilePendingWork?: (threadId: ThreadId) => Effect.Effect<void>;
  readonly connected?: boolean;
  /** Shared between harnesses to stand in for a restart. */
  readonly storage?: { value: string | null; cursors?: string; full?: boolean };
  /** Runs once a change is on the disk and before the writer knows. */
  readonly written?: () => Effect.Effect<void>;
  /** False for a stock server. */
  readonly storedCommands?: boolean;
  /** What the server says became of a command whose reply was lost. */
  readonly outcome?: (
    input: OrchestrationV2ResolveCommandInput,
  ) => Effect.Effect<OrchestrationV2CommandOutcome, Error>;
  /** The thread's runs on the server, in the fields that a settle is compared by. */
  readonly runs?: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal" | "status">>;
  /** Another tab's writes to `storage`. */
  readonly changes?: Stream.Stream<void>;
  readonly family?: (input: {
    threadId: ThreadId;
  }) => Effect.Effect<OrchestrationV2ThreadFamily, Error>;
}) {
  const requests = yield* Queue.unbounded<{
    command: OrchestrationV2Command;
    reply: Deferred.Deferred<{ sequence: number }, Error>;
  }>();
  const cancelled: OrchestrationV2Command[] = [];
  const reconciled = yield* Queue.unbounded<ThreadId>();
  const asked = yield* Queue.unbounded<OrchestrationV2ResolveCommandInput>();
  const liveSession = Option.some({
    initialConfig: Effect.succeed({
      environment: { capabilities: { storedCommands: options?.storedCommands ?? true } },
    }),
    client: {
      [ORCHESTRATION_V2_WS_METHODS.resolveCommand]: (input: OrchestrationV2ResolveCommandInput) =>
        Queue.offer(asked, input).pipe(
          Effect.andThen(options?.outcome?.(input) ?? Effect.die("unused")),
        ),
      [ORCHESTRATION_V2_WS_METHODS.getThreadProjection]: () =>
        options?.runs === undefined ? Effect.die("unused") : Effect.succeed({ runs: options.runs }),
      [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
        Effect.gen(function* () {
          const reply = yield* Deferred.make<{ sequence: number }, Error>();
          yield* Queue.offer(requests, { command, reply });
          return yield* Deferred.await(reply).pipe(
            Effect.onInterrupt(() => Effect.sync(() => cancelled.push(command))),
          );
        }),
      [ORCHESTRATION_V2_WS_METHODS.getThreadFamily]: (input: { threadId: ThreadId }) =>
        options?.family?.(input) ?? Effect.die("unused"),
    },
  } as unknown as RpcSession);
  const session = yield* SubscriptionRef.make(
    options?.connected === false ? Option.none<RpcSession>() : liveSession,
  );
  const connectionFollowed = yield* Deferred.make<void>();
  const connection = yield* SubscriptionRef.make<SupervisorConnectionState>({
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    phase: "connected",
  });
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: new BearerConnectionTarget({
      environmentId: ENVIRONMENT_ID,
      label: "Test",
      connectionId: "test",
    }),
    state: connection,
    session,
  } as EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const storage = options?.storage ?? { value: null };
  const clock = yield* Clock.Clock;
  const store = makeCommandOutboxStore({
    modify: (next) =>
      Effect.suspend(() => {
        const { entries, cursors } = next({
          entries: storage.value,
          cursors: storage.cursors ?? null,
        });
        if (storage.full === true && (entries ?? cursors) !== undefined) {
          return Effect.fail(CommandOutboxStorageError.of(new Error("full")));
        }
        storage.value = entries ?? storage.value;
        if (cursors !== undefined) storage.cursors = cursors;
        return entries === undefined ? Effect.void : (options?.written?.() ?? Effect.void);
      }),
    keeping: Stream.make("kept"),
    ...(options?.changes === undefined ? {} : { changes: options.changes }),
  });
  const snapshotAtom = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<OrchestrationV2ShellSnapshot | null>(SNAPSHOT),
  );
  const statusAtom = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<EnvironmentShellStatus>(options?.connected === false ? "cached" : "live"),
  );
  const history = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<EnvironmentShellState["commandHistory"]>(undefined),
  );
  const registry = AtomRegistry.make();
  yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
  // The environment's shell as the tests set it through the atoms above.
  const shellChanges = (environmentId: EnvironmentId) =>
    AtomRegistry.toStream(
      registry,
      Atom.make((get) => ({
        ...EnvironmentShells.EMPTY_SHELL_STATE,
        snapshot: Option.fromNullishOr(get(snapshotAtom(environmentId))),
        status: get(statusAtom(environmentId)),
        ...Option.match(Option.fromUndefinedOr(get(history(environmentId))), {
          onNone: () => ({}),
          onSome: (commandHistory) => ({ commandHistory }),
        }),
      })),
    );
  const shells = EnvironmentShells.EnvironmentShells.of({
    changes: shellChanges,
  });
  const runtime = Atom.runtime(
    ThreadCommandQueue.layer.pipe(
      Layer.provide(Layer.succeed(EnvironmentShells.EnvironmentShells, shells)),
      Layer.provideMerge(
        Layer.mergeAll(
          Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, {
            run: (_environmentId, effect) =>
              Effect.provideService(
                effect,
                EnvironmentSupervisor.EnvironmentSupervisor,
                supervisor,
              ),
            followStream: (_environmentId, stream) =>
              Stream.provideService(
                stream,
                EnvironmentSupervisor.EnvironmentSupervisor,
                supervisor,
              ).pipe(Stream.onStart(Deferred.succeed(connectionFollowed, undefined))),
          } as EnvironmentRegistry.EnvironmentRegistry["Service"]),
          Layer.succeed(
            SecureRandom.SecureRandom,
            // Distinct per call, so a resend under a fresh command id would show.
            SecureRandom.make((size) => new Uint8Array(size).fill(++randomCalls % 256)),
          ),
          Layer.succeed(CommandOutboxStore, store),
          // The runtime starts fibers of its own, which would otherwise wait in real time.
          Layer.succeed(Clock.Clock, clock),
          Layer.succeed(
            EnvironmentThreads.EnvironmentThreads,
            EnvironmentThreads.EnvironmentThreads.of({
              changes: () => options?.threadChanges ?? Stream.empty,
              loadEarlier: () => options?.loadEarlier?.() ?? Effect.die("unused"),
              saveLatestPage: () => Effect.succeed({ _tag: "unchanged" }),
              isHeld: () => false,
              savedCopies: () => Effect.succeed([]),
              dropSavedCopy: () => Effect.succeed(false),
              forget: () => Effect.void,
              reconcilePendingWork: ({ threadId }) =>
                options?.reconcilePendingWork?.(threadId) ?? Queue.offer(reconciled, threadId),
            }),
          ),
        ),
      ),
    ),
  );
  const commands = createThreadEnvironmentAtoms(runtime, snapshotAtom, history);
  const visibleAtom = commands.snapshotAtom(ENVIRONMENT_ID);
  registry.mount(visibleAtom);
  const pendingSyncAtom = commands.pendingSyncAtom(ENVIRONMENT_ID);
  registry.mount(pendingSyncAtom);
  const reconnect = (status: EnvironmentShellStatus = "live") =>
    SubscriptionRef.set(session, liveSession).pipe(
      Effect.andThen(Effect.sync(() => registry.set(statusAtom(ENVIRONMENT_ID), status))),
    );
  registry.mount(commands.outboxNoticesAtom);
  const disconnect = SubscriptionRef.set(session, Option.none()).pipe(
    Effect.andThen(Effect.sync(() => registry.set(statusAtom(ENVIRONMENT_ID), "cached"))),
  );
  return {
    registry,
    asked,
    disconnect,
    commands,
    snapshotAtom,
    statusAtom,
    history,
    visibleAtom,
    pendingSyncAtom,
    reconnect,
    store,
    requests,
    cancelled,
    reconciled,
    connection,
    connectionFollowed,
  };
});

it.effect.each(["queue", "auto"] as const)(
  "%s releases the next send when the host shows both the queued run and its message",
  (dispatchMode) =>
    Effect.gen(function* () {
      const threadId = v2Projection.thread.id;
      const messageId = MessageId.make("first");
      const queued = {
        id: RunId.make("queued"),
        threadId,
        ordinal: 2,
        providerInstanceId: v2Projection.thread.providerInstanceId,
        modelSelection: v2Projection.thread.modelSelection,
        providerThreadId: null,
        userMessageId: messageId,
        rootNodeId: null,
        activeAttemptId: null,
        status: "queued" as const,
        requestedAt: NOW,
        startedAt: null,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      };
      const message = {
        id: messageId,
        threadId,
        runId: queued.id,
        nodeId: null,
        createdBy: "user" as const,
        creationSource: "web" as const,
        role: "user" as const,
        text: "Check the tests",
        attachments: [],
        streaming: false,
        createdAt: NOW,
        updatedAt: NOW,
      };
      const update = (
        sequence: number,
        status: "live" | "cached",
        userMessageId: MessageId,
        runStatus: "queued" | "running" = "queued",
        messages = [message],
      ): EnvironmentThreadState => ({
        ...EMPTY_ENVIRONMENT_THREAD_STATE,
        sequence,
        status,
        data: Option.some({
          ...v2Projection,
          runs: [{ ...queued, userMessageId, status: runStatus }],
          messages,
        }),
      });
      const ready = yield* Deferred.make<void>();
      const threadChanges = Stream.make(
        update(0, "live", messageId, "running", dispatchMode === "queue" ? [] : [message]),
        update(1, "cached", messageId),
        update(2, "live", MessageId.make("unrelated")),
        update(3, "live", messageId, "queued", []),
        update(4, "live", messageId, dispatchMode === "queue" ? "running" : "queued"),
      ).pipe(Stream.onStart(Deferred.await(ready)));
      const h = yield* makeHarness({ threadChanges });
      const send = (messageId: MessageId) =>
        h.commands.startTurn.run(h.registry, {
          environmentId: ENVIRONMENT_ID,
          input: {
            threadId,
            message: { messageId, role: "user", text: "Check the tests", attachments: [] },
            runtimeMode: "full-access",
            interactionMode: "default",
            dispatchMode,
          },
        });
      const first = yield* Effect.forkChild(send(messageId));
      const pending = yield* Queue.take(h.requests);
      const second = yield* Effect.forkChild(send(MessageId.make("second")));
      yield* Deferred.succeed(ready, undefined);
      expect(yield* Fiber.join(first)).toEqual({ sequence: 4 });
      const next = yield* Queue.take(h.requests);
      expect(next.command).toMatchObject({ type: "message.dispatch", messageId: "second" });
      yield* Deferred.succeed(next.reply, { sequence: 5 });
      expect(yield* Fiber.join(second)).toEqual({ sequence: 5 });
      // The host may still have work to do after the commit that the thread showed.
      expect(h.cancelled).toEqual([]);
      yield* Deferred.succeed(pending.reply, { sequence: 4 });
    }),
);

describe("history loading", () => {
  it.effect("sends a message on the thread while earlier history is loading", () =>
    Effect.gen(function* () {
      const historyStarted = yield* Deferred.make<void>();
      const historyReply =
        yield* Deferred.make<ThreadHistoryController.ThreadHistoryLoadEarlierResult>();
      const h = yield* makeHarness({
        loadEarlier: () =>
          Deferred.succeed(historyStarted, undefined).pipe(
            Effect.andThen(Deferred.await(historyReply)),
          ),
      });
      yield* Effect.addFinalizer(() => Deferred.succeed(historyReply, { _tag: "loaded" }));
      const history = yield* Effect.forkChild(
        Effect.exit(
          h.commands.loadEarlierHistory.run(h.registry, {
            environmentId: ENVIRONMENT_ID,
            input: { threadId: THREAD_ID },
          }),
        ),
        { startImmediately: true },
      );
      yield* Deferred.await(historyStarted);
      const send = yield* Effect.forkChild(
        Effect.exit(
          h.commands.startTurn.run(h.registry, {
            environmentId: ENVIRONMENT_ID,
            input: {
              threadId: THREAD_ID,
              message: {
                messageId: MessageId.make("message"),
                role: "user",
                text: "Send while history loads",
                attachments: [],
              },
              runtimeMode: "full-access",
              interactionMode: "default",
              dispatchMode: "start",
            },
          }),
        ),
        { startImmediately: true },
      );
      // Dispatched after Send on another thread, so it arrives first only if Send is queued.
      const controlThreadId = ThreadId.make("control-thread");
      const control = yield* Effect.forkChild(
        Effect.exit(
          h.commands.interruptTurn.run(h.registry, {
            environmentId: ENVIRONMENT_ID,
            input: { threadId: controlThreadId, runId: RunId.make("control-run") },
          }),
        ),
        { startImmediately: true },
      );
      const first = yield* Queue.take(h.requests);
      yield* Deferred.succeed(first.reply, { sequence: 1 });
      yield* Deferred.succeed(historyReply, { _tag: "loaded" });
      const second = yield* Queue.take(h.requests);
      yield* Deferred.succeed(second.reply, { sequence: 2 });
      const results = yield* Fiber.joinAll([history, send, control]);

      expect(first.command).toMatchObject({ type: "message.dispatch", threadId: THREAD_ID });
      expect(second.command).toMatchObject({ type: "run.interrupt", threadId: controlThreadId });
      expect(results.map((value) => value._tag)).toEqual(["Success", "Success", "Success"]);
    }),
  );
});

describe("interrupt turn", () => {
  // A stale cached item has nothing left to interrupt, so the server can reject Stop.
  it.effect("reconciles pending work when the server rejects the interrupt", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const result = yield* Effect.forkChild(
        Effect.exit(
          h.commands.interruptTurn.run(h.registry, {
            environmentId: ENVIRONMENT_ID,
            input: { threadId: THREAD_ID, runId: RunId.make("finished-run") },
          }),
        ),
        { startImmediately: true },
      );
      const request = yield* Queue.take(h.requests);
      expect(request.command.type).toBe("run.interrupt");
      yield* Deferred.fail(request.reply, new Error("Run is not interruptible"));
      expect((yield* Fiber.join(result))._tag).toBe("Failure");
      expect(yield* Queue.take(h.reconciled)).toBe(THREAD_ID);
    }),
  );

  // Mirrors the thread state's handler: the lookup runs in the thread's scope and is joined.
  const stopWithBlockedLookup = Effect.fn("stopWithBlockedLookup")(function* () {
    const threadScope = yield* Scope.make();
    const asked = yield* Deferred.make<void>();
    const h = yield* makeHarness({
      reconcilePendingWork: () =>
        Deferred.succeed(asked, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.forkIn(threadScope),
          Effect.flatMap(Fiber.join),
        ),
    });
    const result = yield* Effect.forkChild(
      Effect.exit(
        h.commands.interruptTurn.run(h.registry, {
          environmentId: ENVIRONMENT_ID,
          input: { threadId: THREAD_ID, runId: RunId.make("running-run") },
        }),
      ),
      { startImmediately: true },
    );
    const request = yield* Queue.take(h.requests);
    yield* Deferred.succeed(request.reply, { sequence: 1 });
    yield* Deferred.await(asked);
    return { threadScope, result };
  });

  it.effect("resolves Stop without waiting for the pending work lookup", () =>
    Effect.gen(function* () {
      const { threadScope, result } = yield* stopWithBlockedLookup();
      expect((yield* Fiber.join(result))._tag).toBe("Success");
      yield* Scope.close(threadScope, Exit.void);
    }),
  );
});

describe("remote thread lifecycle commands", () => {
  const actions = [
    ["settle", {}, { settledOverride: "settled", pinnedAt: null, snoozedUntil: null }],
    ["unsettle", { reason: "user" }, { settledOverride: "active", settledAt: null }],
    ["snooze", { snoozedUntil: "2099-01-01T00:00:00.000Z" }, { snoozedUntil: FUTURE }],
    ["unsnooze", { reason: "user" }, { snoozedUntil: null, snoozedAt: null }],
    ["pin", { orderKey: "a" }, { pinnedAt: expect.any(Object), pinOrderKey: "a" }],
    ["unpin", {}, { pinnedAt: null, pinOrderKey: null }],
    ["setAutoSettle", { enabled: false }, { autoSettleDisabledAt: expect.any(Object) }],
    ["reorderPin", { orderKey: "b" }, { pinOrderKey: "b" }],
    ["reorderActive", { orderKey: "b" }, { activeOrderKey: "b" }],
    // Hidden, not deleted: `deletedAt` closes the open thread, and the server can still refuse.
    ["delete", {}, { archivedAt: expect.any(Object), deletedAt: null }],
  ] as const;

  it.effect.each(actions)(
    "shows %s before a delayed remote reply and rolls back a rejection",
    ([action, input, expected]) =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const source = h.snapshotAtom(ENVIRONMENT_ID);
        const initial = {
          ...SNAPSHOT,
          threads: [
            {
              ...SNAPSHOT.threads[0]!,
              ...(action === "unsettle" || action === "pin"
                ? { settledOverride: "settled" as const, settledAt: NOW }
                : {}),
              ...(action === "unsnooze" || action === "settle" || action === "pin"
                ? { snoozedUntil: FUTURE, snoozedAt: NOW }
                : {}),
              ...(action === "unpin" || action === "settle"
                ? { pinnedAt: NOW, pinOrderKey: "a" }
                : {}),
            },
          ],
        };
        h.registry.set(source, initial);
        const result = yield* Effect.forkChild(
          Effect.exit(
            h.commands[action].run(h.registry, {
              environmentId: ENVIRONMENT_ID,
              input: {
                threadId: THREAD_ID,
                commandId: CommandId.make(action),
                reason: "user",
                enabled: false,
                orderKey: "a",
                snoozedUntil: "2099-01-01T00:00:00.000Z",
                ...input,
              },
            }),
          ),
          { startImmediately: true },
        );
        expect(h.registry.get(h.visibleAtom)?.threads[0]).toMatchObject(expected);
        const request = yield* Queue.take(h.requests);
        expect(h.registry.get(source)).toBe(initial);
        yield* Deferred.fail(request.reply, new Error("Remote rejected the action"));
        expect((yield* Fiber.join(result))._tag).toBe("Failure");
        expect(h.registry.get(h.visibleAtom)).toBe(initial);
      }),
  );

  // The socket can close before the reply. Callers stay silent about an interrupt, so an action whose
  // row would come back without a word fails with a reason.
  it.effect.each([
    ["archive", "EnvironmentRpcUnavailableError"],
    ["pin", undefined],
  ] as const)("rolls back %s when the connection drops, with the error %s", ([action, error]) =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const result = yield* Effect.forkChild(
        Effect.exit(
          h.commands[action].run(h.registry, {
            environmentId: ENVIRONMENT_ID,
            input: { threadId: THREAD_ID, orderKey: "a" },
          }),
        ),
        { startImmediately: true },
      );
      expect(h.registry.get(h.visibleAtom)).not.toBe(SNAPSHOT);
      yield* Deferred.interrupt((yield* Queue.take(h.requests)).reply);
      const exit = yield* Fiber.join(result);
      expect(
        Exit.isFailure(exit) && Option.getOrUndefined(Cause.findErrorOption(exit.cause))?._tag,
      ).toBe(error);
      expect(h.registry.get(h.visibleAtom)).toBe(SNAPSHOT);
    }),
  );

  it.effect("shows restored placement after resume", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const source = h.snapshotAtom(ENVIRONMENT_ID);
        h.registry.set(source, { ...SNAPSHOT, snapshotSequence: 10 });
        const settle = yield* Effect.forkChild(
          h.commands.settle.run(h.registry, {
            environmentId: ENVIRONMENT_ID,
            input: { threadId: THREAD_ID },
          }),
          { startImmediately: true },
        );
        const request = yield* Queue.take(h.requests);
        expect(h.registry.get(h.visibleAtom)?.threads[0]?.settledOverride).toBe("settled");

        yield* Deferred.succeed(request.reply, { sequence: 11 });
        yield* Fiber.join(settle);

        h.registry.set(h.statusAtom(ENVIRONMENT_ID), "synchronizing");
        h.registry.set(h.history(ENVIRONMENT_ID), { synchronizedSession: {} as RpcSession });
        h.registry.set(h.statusAtom(ENVIRONMENT_ID), "live");

        // The queue drops the rewound update once it reads the shell change.
        yield* waitFor(
          h.registry,
          h.visibleAtom,
          (visible) => visible?.threads[0]?.settledOverride === null,
        );
      }),
    ),
  );

  it.effect("keeps the preview after acknowledgement until the matching shell update arrives", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const result = yield* Effect.forkChild(
        Effect.exit(
          h.commands.settle.run(h.registry, {
            environmentId: ENVIRONMENT_ID,
            input: { threadId: THREAD_ID },
          }),
        ),
        { startImmediately: true },
      );
      const request = yield* Queue.take(h.requests);
      yield* Deferred.succeed(request.reply, { sequence: 3 });
      expect((yield* Fiber.join(result))._tag).toBe("Success");
      const changed = {
        ...SNAPSHOT,
        snapshotSequence: 2,
        threads: [{ ...SNAPSHOT.threads[0]!, title: "Renamed remotely" }],
      };
      h.registry.set(h.snapshotAtom(ENVIRONMENT_ID), changed);
      expect(h.registry.get(h.visibleAtom)?.threads[0]).toMatchObject({
        title: "Renamed remotely",
        settledOverride: "settled",
      });
      const confirmed = {
        ...changed,
        snapshotSequence: 3,
        threads: [
          {
            ...changed.threads[0]!,
            settledOverride: "settled" as const,
            settledAt: DateTime.makeUnsafe("2026-09-12T12:00:00.000Z"),
          },
        ],
      };
      h.registry.set(h.snapshotAtom(ENVIRONMENT_ID), confirmed);
      expect(h.registry.get(h.visibleAtom)).toBe(confirmed);
      h.registry.set(h.snapshotAtom(ENVIRONMENT_ID), { ...SNAPSHOT, snapshotSequence: 4 });
      expect(h.registry.get(h.visibleAtom)?.threads[0]?.settledOverride).toBeNull();
    }),
  );
});

const waitFor = <A>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<A>,
  done: (value: A) => boolean,
) =>
  Effect.callback<void>((resume) => {
    if (done(registry.get(atom))) return resume(Effect.void);
    const unsubscribe = registry.subscribe(atom, (value) => {
      if (!done(value)) return;
      unsubscribe();
      resume(Effect.void);
    });
    return Effect.sync(unsubscribe);
  });

// regression: #24532 settle and snooze while the thread's machine is offline
describe("settle and snooze while the environment is offline", () => {
  type Harness = Effect.Success<ReturnType<typeof makeHarness>>;
  const target = { environmentId: ENVIRONMENT_ID, input: { threadId: THREAD_ID } };
  const snooze = {
    environmentId: ENVIRONMENT_ID,
    input: { threadId: THREAD_ID, snoozedUntil: "2099-01-01T00:00:00.000Z" },
  };
  const undo = {
    environmentId: ENVIRONMENT_ID,
    input: { threadId: THREAD_ID, reason: "user" as const },
  };
  const queued = (h: Harness) =>
    h.store.update((stored) => stored).pipe(Effect.map(({ entries }) => entries));
  const failures = (h: Harness) =>
    Effect.map(queued(h), (entries) => entries.map(({ failure }) => failure?.reason));
  const dismissed = (h: Harness, commandId: CommandId) =>
    h.commands.closeOutboxNotice.run(h.registry, {
      about: { type: "failed", commandId },
      answer: "dismiss",
    });
  const nothingPending = (h: Harness) =>
    waitFor(h.registry, h.pendingSyncAtom, (threads) => threads.size === 0);
  /** Lets time pass until `effect` ends: each retry starts to wait only once the last one is over. */
  const whileTimePasses = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.raceFirst(effect, TestClock.adjust("1 second").pipe(Effect.forever));
  /** Commands on one thread go out in order, so this one arrives first only if no other was sent. */
  const expectNothingSent = Effect.fn("expectNothingSent")(function* (h: Harness) {
    const pin = yield* Effect.forkChild(
      h.commands.pin.run(h.registry, {
        environmentId: ENVIRONMENT_ID,
        input: { threadId: THREAD_ID, orderKey: "a" },
      }),
      { startImmediately: true },
    );
    const request = yield* Queue.take(h.requests);
    expect(request.command.type).toBe("thread.pin");
    yield* Deferred.succeed(request.reply, { sequence: 9 });
    yield* Fiber.join(pin);
  });

  it.effect.each([
    ["settle", { settledOverride: "settled" }],
    ["snooze", { snoozedUntil: FUTURE }],
  ] as const)("shows a %s at once and sends it once the shell is live", ([action, shown]) =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ connected: false });
      const run =
        action === "settle"
          ? h.commands.settle.run(h.registry, target)
          : h.commands.snooze.run(h.registry, snooze);
      expect(Exit.isSuccess(yield* Effect.exit(run))).toBe(true);
      expect(h.registry.get(h.visibleAtom)?.threads[0]).toMatchObject(shown);
      expect([...h.registry.get(h.pendingSyncAtom)]).toEqual([THREAD_ID]);
      const entries = yield* queued(h);
      expect(entries).toHaveLength(1);

      yield* h.reconnect();
      const request = yield* Queue.take(h.requests);
      expect(request.command).toMatchObject({
        type: `thread.${action}`,
        threadId: THREAD_ID,
        commandId: entries[0]!.commandId,
      });
      yield* Deferred.succeed(request.reply, { sequence: 2 });
      yield* nothingPending(h);
      expect(yield* queued(h)).toEqual([]);
      yield* expectNothingSent(h);
    }),
  );

  it.effect.each([
    ["new work arrived", {}, { latestRunId: RunId.make("run-2"), itemCount: 3 }],
  ] as const)("drops a queued settle when %s on the server meanwhile", ([, before, after]) =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ connected: false });
      h.registry.set(h.snapshotAtom(ENVIRONMENT_ID), {
        ...SNAPSHOT,
        threads: [{ ...SNAPSHOT.threads[0]!, ...before }],
      });
      yield* Effect.exit(h.commands.settle.run(h.registry, target));
      expect(yield* queued(h)).toHaveLength(1);
      yield* h.reconnect("synchronizing");
      const changed = {
        ...SNAPSHOT,
        snapshotSequence: 5,
        threads: [{ ...SNAPSHOT.threads[0]!, ...after }],
      };
      h.registry.set(h.snapshotAtom(ENVIRONMENT_ID), changed);
      h.registry.set(h.statusAtom(ENVIRONMENT_ID), "live");
      yield* nothingPending(h);
      expect(yield* failures(h)).toEqual(["thread-changed"]);
      expect(h.registry.get(h.visibleAtom)).toBe(changed);
      yield* expectNothingSent(h);
    }),
  );

  it.effect("un-settling a queued settle cancels it without contacting the server", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ connected: false });
      yield* Effect.exit(h.commands.settle.run(h.registry, target));
      // The undo plan stops here: the server never cleared the placement or snooze.
      expect(yield* h.commands.unsettle.run(h.registry, undo)).toMatchObject({
        cancelledOnDevice: true,
      });
      expect(h.registry.get(h.pendingSyncAtom).size).toBe(0);
      expect(yield* queued(h)).toEqual([]);
      expect(h.registry.get(h.visibleAtom)).toBe(SNAPSHOT);
      yield* h.reconnect();
      yield* expectNothingSent(h);
    }),
  );

  it.effect("sends a settle queued before a restart", () =>
    Effect.gen(function* () {
      const storage = { value: null as string | null };
      const before = yield* makeHarness({ connected: false, storage });
      yield* Effect.exit(before.commands.settle.run(before.registry, target));
      const [entry] = yield* queued(before);

      const h = yield* makeHarness({ connected: false, storage });
      yield* waitFor(h.registry, h.pendingSyncAtom, (threads) => threads.has(THREAD_ID));
      expect(h.registry.get(h.visibleAtom)?.threads[0]?.settledOverride).toBe("settled");
      yield* h.reconnect();
      const request = yield* Queue.take(h.requests);
      expect(request.command).toMatchObject({
        type: "thread.settle",
        commandId: entry!.commandId,
      });
      yield* Deferred.succeed(request.reply, { sequence: 2 });
      yield* nothingPending(h);
    }),
  );

  /** The thread list as one run of the server has it. */
  const inRun = (eventLogId: string, snapshotSequence: number) => ({
    ...SNAPSHOT,
    eventLogId,
    snapshotSequence,
  });
  const servers = [
    ["MearCode", true],
    ["stock", false],
  ] as const;

  it.effect.each(servers)("keeps a settle that a %s server refuses, until dismissed", ([, own]) =>
    Effect.gen(function* () {
      const detail = "The thread received another run before settlement.";
      const h = yield* makeHarness({
        connected: false,
        storedCommands: own,
        outcome: () => Effect.succeed({ outcome: "rejected", detail }),
      });
      yield* Effect.exit(h.commands.settle.run(h.registry, target));
      yield* h.reconnect();
      const { command, reply } = yield* Queue.take(h.requests);
      yield* Deferred.fail(
        reply,
        new OrchestrationV2DispatchCommandError({
          commandId: command.commandId,
          commandType: command.type,
          message: detail,
        }),
      );
      yield* waitFor(h.registry, h.commands.outboxNoticesAtom, (notices) => notices.length === 1);
      expect(h.registry.get(h.commands.outboxNoticesAtom)).toMatchObject([
        { about: { type: "failed", commandId: command.commandId }, description: detail },
      ]);
      expect(h.registry.get(h.pendingSyncAtom).size).toBe(0);
      expect(h.registry.get(h.visibleAtom)?.threads[0]?.settledOverride).toBeNull();
      yield* expectNothingSent(h);

      yield* dismissed(h, command.commandId);
      expect(h.registry.get(h.commands.outboxNoticesAtom)).toEqual([]);
      expect(yield* queued(h)).toEqual([]);
    }),
  );

  it.effect("sends a settle once more when the server failed instead of refusing it", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({
        connected: false,
        outcome: () => Effect.succeed({ outcome: "not-seen" }),
      });
      yield* Effect.exit(h.commands.settle.run(h.registry, target));
      yield* h.reconnect();
      const first = yield* Queue.take(h.requests);
      yield* Deferred.fail(
        first.reply,
        new OrchestrationV2DispatchCommandError({
          commandId: first.command.commandId,
          commandType: first.command.type,
          message: "disk I/O error",
        }),
      );
      yield* Queue.take(h.asked);
      // The connection stays up.
      const second = yield* whileTimePasses(Queue.take(h.requests));
      expect(second.command.commandId).toBe(first.command.commandId);
      yield* Deferred.succeed(second.reply, { sequence: 2 });
      yield* nothingPending(h);
      expect(yield* queued(h)).toEqual([]);
    }),
  );

  /** Settles on a live link and cuts it before the reply, with the device at `one:5`. */
  const settleWithoutReply = Effect.fn("settleWithoutReply")(function* (h: Harness) {
    h.registry.set(h.snapshotAtom(ENVIRONMENT_ID), inRun("one", 5));
    const settle = yield* Effect.forkChild(Effect.exit(h.commands.settle.run(h.registry, target)), {
      startImmediately: true,
    });
    const { command, reply } = yield* Queue.take(h.requests);
    yield* h.disconnect;
    yield* Deferred.interrupt(reply);
    expect((yield* Fiber.join(settle))._tag).toBe("Success");
    expect(yield* queued(h)).toMatchObject([
      {
        commandId: command.commandId,
        state: "attempted",
        cursors: [{ eventLogId: "one", sequence: 5 }],
      },
    ]);
    return command;
  });

  it.effect("asks what became of a settle whose reply was lost", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({
        outcome: () => Effect.succeed({ outcome: "accepted", sequence: 6 }),
      });
      const command = yield* settleWithoutReply(h);
      yield* h.reconnect();
      yield* nothingPending(h);
      expect(yield* Queue.take(h.asked)).toEqual({
        commandId: command.commandId,
        threadId: THREAD_ID,
        sent: { type: "command", commandType: "thread.settle" },
        cursors: [{ eventLogId: "one", sequence: 5 }],
      });
      expect(yield* queued(h)).toEqual([]);
      yield* expectNothingSent(h);
    }),
  );

  it.effect("repeats it under the same id on the same run of a stock server", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ storedCommands: false });
      const command = yield* settleWithoutReply(h);
      yield* h.reconnect();
      const repeated = yield* Queue.take(h.requests);
      expect(repeated.command.commandId).toBe(command.commandId);
      yield* Deferred.succeed(repeated.reply, { sequence: 6 });
      yield* nothingPending(h);
      expect(yield* queued(h)).toEqual([]);
    }),
  );

  // The server was restored to before the settle: it ran, and so did the script for settling.
  it.effect.each(servers)("drops it when the history of a %s server was lost", ([, own]) =>
    Effect.gen(function* () {
      const storage = { value: null as string | null };
      let connection = "read-only";
      const outcome = () =>
        connection === "read-only"
          ? Effect.fail(scopeRequiredError("orchestration:operate"))
          : Effect.succeed({ outcome: "unknown-history" as const });
      const before = yield* makeHarness({ storage, storedCommands: own, outcome });
      yield* settleWithoutReply(before);

      // The app starts again and syncs with the restored server over a route that may only read.
      const h = yield* makeHarness({ connected: false, storage, storedCommands: own, outcome });
      yield* h.store.recordReached(ENVIRONMENT_ID, { eventLogId: "two", snapshotSequence: 3 });
      if (own) {
        h.registry.set(h.snapshotAtom(ENVIRONMENT_ID), inRun("two", 3));
        yield* h.reconnect();
        yield* Queue.take(h.asked);
        yield* h.disconnect;
        expect(yield* queued(h)).toMatchObject([{ state: "attempted" }]);
        connection = "full";
      }
      h.registry.set(h.snapshotAtom(ENVIRONMENT_ID), inRun("three", 4));
      yield* h.store.recordReached(ENVIRONMENT_ID, { eventLogId: "three", snapshotSequence: 4 });
      yield* h.reconnect();
      yield* waitFor(h.registry, h.commands.outboxNoticesAtom, (notices) => notices.length === 1);
      if (own) {
        expect((yield* Queue.take(h.asked)).cursors).toEqual([
          { eventLogId: "one", sequence: 5 },
          { eventLogId: "two", sequence: 3 },
          { eventLogId: "three", sequence: 4 },
        ]);
      }
      expect(yield* failures(h)).toEqual(["history-lost"]);
      yield* expectNothingSent(h);
    }),
  );

  it.effect("does not repeat it on a stock release that does not name its runs", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ storedCommands: false });
      const settle = yield* Effect.forkChild(
        Effect.exit(h.commands.settle.run(h.registry, target)),
        { startImmediately: true },
      );
      const { reply } = yield* Queue.take(h.requests);
      yield* h.disconnect;
      yield* Deferred.interrupt(reply);
      yield* Fiber.join(settle);
      yield* h.reconnect();
      yield* nothingPending(h);
      expect(yield* failures(h)).toEqual(["history-lost"]);
      yield* expectNothingSent(h);
    }),
  );

  it.effect(
    "sends a settle once when the app died between storing the attempt and sending it",
    () =>
      Effect.gen(function* () {
        const storage = { value: null as string | null };
        const before = yield* makeHarness({ connected: false, storage });
        yield* Effect.exit(before.commands.settle.run(before.registry, target));
        yield* before.store.update((stored) =>
          stored.map((entry) => ({ ...entry, state: "attempted" as const })),
        );

        const h = yield* makeHarness({
          connected: false,
          storage,
          outcome: () => Effect.succeed({ outcome: "not-seen" }),
        });
        const [entry] = yield* queued(h);
        yield* h.reconnect();
        const { command, reply } = yield* Queue.take(h.requests);
        expect(command.commandId).toBe(entry!.commandId);
        yield* Deferred.succeed(reply, { sequence: 2 });
        yield* nothingPending(h);
        expect(yield* queued(h)).toEqual([]);
        yield* expectNothingSent(h);
      }),
  );

  it.effect("keeps a settle for later on a connection that may only read", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ connected: false });
      yield* Effect.exit(h.commands.settle.run(h.registry, target));
      yield* h.reconnect();
      const { reply } = yield* Queue.take(h.requests);
      // Meanwhile another tab took it for lost.
      yield* h.store.update((stored) =>
        stored.map((entry) => ({
          ...entry,
          state: "failed" as const,
          failure: { reason: "history-lost" },
        })),
      );
      yield* Deferred.fail(reply, scopeRequiredError("orchestration:operate"));
      yield* expectNothingSent(h);
      const [entry] = yield* queued(h);
      expect(entry).toMatchObject({ state: "waiting", cursors: [] });
      expect(entry).not.toHaveProperty("failure");
      expect(h.registry.get(h.commands.outboxNoticesAtom)).toEqual([]);
    }),
  );

  it.effect("drops a snooze that ended before it could be sent", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ connected: false });
      const now = yield* DateTime.now;
      const snoozedUntil = DateTime.formatIso(DateTime.add(now, { hours: 1 }));
      yield* h.commands.snooze.run(h.registry, {
        environmentId: ENVIRONMENT_ID,
        input: { threadId: THREAD_ID, snoozedUntil },
      });
      yield* TestClock.adjust("2 hours");
      yield* h.reconnect();
      yield* nothingPending(h);
      expect(yield* failures(h)).toEqual(["ended"]);
      yield* expectNothingSent(h);
    }),
  );

  const RUN = RunId.make("run-1");
  const HIDDEN = RunId.make("run-2");
  it.effect.each([
    ["names a finished run that the list leaves out", "completed", HIDDEN, true],
    ["names it on stock too", "completed", HIDDEN, false],
    ["names a run queued behind the one shown, for the server to decide", "queued", HIDDEN, true],
    ["names that run on stock too", "queued", HIDDEN, false],
    ["is dropped when a run has started that the list does not show yet", "running", null, true],
    ["is dropped then on stock too", "running", null, false],
  ] as const)("a settle %s", ([, status, expected, own]) =>
    Effect.gen(function* () {
      const h = yield* makeHarness({
        connected: false,
        storedCommands: own,
        runs: [
          { id: RUN, ordinal: 1, status: "completed" },
          { id: HIDDEN, ordinal: 2, status },
        ],
      });
      h.registry.set(h.snapshotAtom(ENVIRONMENT_ID), {
        ...SNAPSHOT,
        threads: [{ ...SNAPSHOT.threads[0]!, latestRunId: RUN, status: "completed" }],
      });
      yield* Effect.exit(h.commands.settle.run(h.registry, target));
      yield* h.reconnect();
      if (expected === null) {
        yield* nothingPending(h);
        expect(yield* failures(h)).toEqual(["thread-changed"]);
        return yield* expectNothingSent(h);
      }
      const { command, reply } = yield* Queue.take(h.requests);
      expect(command).toMatchObject({ type: "thread.settle", expectedLatestRunId: expected });
      yield* Deferred.succeed(reply, { sequence: 2 });
      yield* nothingPending(h);
    }),
  );

  it.effect("reports a settle that the device could not store", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ connected: false, storage: { value: null, full: true } });
      const error = yield* Effect.flip(h.commands.settle.run(h.registry, target));
      expect(error).toBeInstanceOf(CommandOutboxStorageError);
      expect(h.registry.get(h.visibleAtom)).toBe(SNAPSHOT);
    }),
  );

  it.effect("takes back an entry of any kind that was never attempted, and no other", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ connected: false });
      const stored = (
        commandId: string,
        action: StoredAction,
        state: CommandOutboxEntry["state"],
      ): CommandOutboxEntry => ({
        commandId: CommandId.make(commandId),
        environmentId: ENVIRONMENT_ID,
        threadId: THREAD_ID,
        action,
        queuedAt: NOW,
        shown: { thread: "[]", latestRunId: null },
        state,
        cursors: [],
      });
      const stop = { type: "stop", runId: RUN } as const;
      const waiting = stored("waiting", stop, "waiting");
      const attempted = stored("attempted", stop, "attempted");
      yield* h.store.update(() => [waiting, attempted]);
      expect(yield* h.commands.discardStored.run(h.registry, waiting.commandId)).toBe(true);
      expect(yield* h.commands.discardStored.run(h.registry, attempted.commandId)).toBe(false);
      yield* dismissed(h, attempted.commandId);
      expect(yield* queued(h)).toEqual([attempted]);
      // It has no checks before delivery yet, so it stays where it is.
      yield* h.reconnect();
      yield* expectNothingSent(h);
      expect(yield* queued(h)).toEqual([attempted]);
    }),
  );

  // regression: a tab gave up on what another one was sending, and said it was not applied
  it.effect("leaves an attempt of another tab alone until it cannot be under way any more", () =>
    Effect.gen(function* () {
      const storage = { value: null as string | null };
      const one = yield* makeHarness({ connected: false, storage, storedCommands: false });
      yield* Effect.exit(one.commands.settle.run(one.registry, target));
      yield* one.reconnect();
      const { reply } = yield* Queue.take(one.requests);

      const two = yield* makeHarness({ storage, storedCommands: false });
      yield* waitFor(two.registry, two.pendingSyncAtom, (threads) => threads.has(THREAD_ID));
      yield* TestClock.adjust("1 second").pipe(Effect.repeat({ times: 30 }));
      expect(yield* failures(two)).toEqual([undefined]);
      yield* Deferred.succeed(reply, { sequence: 2 });
      yield* nothingPending(one);
      yield* TestClock.adjust("2 minutes");
      expect(yield* queued(two)).toEqual([]);
      yield* expectNothingSent(two);
    }),
  );

  it.effect("gives up on a stock server when the tab that was sending is gone", () =>
    Effect.gen(function* () {
      const storage = { value: null as string | null };
      const crashed = yield* makeHarness({ connected: false, storage, storedCommands: false });
      yield* Effect.exit(crashed.commands.settle.run(crashed.registry, target));
      yield* crashed.reconnect();
      yield* Queue.take(crashed.requests);

      // As the tab left it: a copy, so that nothing it still does is seen.
      const h = yield* makeHarness({ storage: { ...storage }, storedCommands: false });
      yield* waitFor(h.registry, h.pendingSyncAtom, (threads) => threads.has(THREAD_ID));
      yield* whileTimePasses(
        waitFor(h.registry, h.commands.outboxNoticesAtom, (notices) => notices.length === 1),
      );
      expect(yield* failures(h)).toEqual(["history-lost"]);
      yield* expectNothingSent(h);
    }),
  );

  // regression: storing a change in another tab failed the send of this one
  it.effect("repeats a send that another tab's change interrupted, on the same session", () =>
    Effect.gen(function* () {
      const storage = { value: null as string | null };
      const changes = yield* Queue.unbounded<void>();
      const h = yield* makeHarness({
        connected: false,
        storage,
        storedCommands: false,
        changes: Stream.fromQueue(changes),
      });
      const other = ThreadId.make("other");
      h.registry.set(h.snapshotAtom(ENVIRONMENT_ID), {
        ...SNAPSHOT,
        threads: [SNAPSHOT.threads[0]!, { ...SNAPSHOT.threads[0]!, id: other }],
      });
      yield* Effect.exit(h.commands.settle.run(h.registry, target));
      yield* h.reconnect();
      const first = yield* Queue.take(h.requests);

      yield* h.store.update((stored) => [
        ...stored,
        {
          ...stored[0]!,
          commandId: CommandId.make("other-settle"),
          threadId: other,
          state: "waiting",
          cursors: [],
        },
      ]);
      yield* Queue.offer(changes, undefined);
      const second = yield* Queue.take(h.requests);
      expect(second.command.commandId).toBe(first.command.commandId);
      yield* Deferred.succeed(second.reply, { sequence: 2 });
      const third = yield* Queue.take(h.requests);
      expect(third.command.commandId).toBe("other-settle");
      yield* Deferred.succeed(third.reply, { sequence: 3 });
      yield* nothingPending(h);
      expect(yield* queued(h)).toEqual([]);
    }),
  );

  // regression: the entry counted as another tab's, and was given up without having been sent
  it.effect("sends a settle whose attempt was interrupted while it was being stored", () =>
    Effect.gen(function* () {
      const changes = yield* Queue.unbounded<void>();
      const storing = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let isConnected = false;
      const h = yield* makeHarness({
        connected: false,
        storedCommands: false,
        changes: Stream.fromQueue(changes),
        written: () =>
          isConnected
            ? Deferred.succeed(storing, undefined).pipe(Effect.andThen(Deferred.await(release)))
            : Effect.void,
      });
      yield* Effect.exit(h.commands.settle.run(h.registry, target));
      isConnected = true;
      yield* h.reconnect();
      yield* Deferred.await(storing);
      // The connection drops and is back at once, on the same session.
      h.registry.set(h.statusAtom(ENVIRONMENT_ID), "synchronizing");
      yield* TestClock.adjust("1 millis");
      h.registry.set(h.statusAtom(ENVIRONMENT_ID), "live");
      yield* TestClock.adjust("1 millis");
      yield* Deferred.succeed(release, undefined);
      const sent = yield* whileTimePasses(
        Effect.raceFirst(
          Effect.map(Queue.take(h.requests), ({ command }) => command.type),
          waitFor(h.registry, h.commands.outboxNoticesAtom, (notices) => notices.length > 0).pipe(
            Effect.as("given up"),
          ),
        ),
      );
      expect(sent).toBe("thread.settle");
    }),
  );

  it.effect("dismissing a notice leaves an entry that went back to waiting", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ connected: false });
      yield* Effect.exit(h.commands.settle.run(h.registry, target));
      const [entry] = yield* queued(h);
      yield* dismissed(h, entry!.commandId);
      expect(yield* queued(h)).toHaveLength(1);
    }),
  );

  it.effect("takes the notices of a removed environment off the screen", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ connected: false });
      yield* Effect.exit(h.commands.settle.run(h.registry, target));
      h.registry.set(h.snapshotAtom(ENVIRONMENT_ID), {
        ...SNAPSHOT,
        threads: [{ ...SNAPSHOT.threads[0]!, itemCount: 9 }],
      });
      yield* h.reconnect();
      yield* waitFor(h.registry, h.commands.outboxNoticesAtom, (notices) => notices.length === 1);
      yield* h.store.clearEnvironment(ENVIRONMENT_ID);
      yield* waitFor(h.registry, h.commands.outboxNoticesAtom, (notices) => notices.length === 0);
    }),
  );

  it.effect("two tabs that race for one entry lead to one effect", () =>
    Effect.gen(function* () {
      const storage = { value: null as string | null };
      const tabs = yield* Effect.all([
        makeHarness({
          connected: false,
          storage,
          outcome: () => Effect.succeed({ outcome: "not-seen" }),
        }),
        makeHarness({
          connected: false,
          storage,
          outcome: () => Effect.succeed({ outcome: "not-seen" }),
        }),
      ]);
      const [one, two] = tabs;
      yield* Effect.exit(one.commands.settle.run(one.registry, target));
      yield* Effect.all([one.reconnect(), two.reconnect()], { concurrency: "unbounded" });
      const sent = yield* Effect.all([Queue.take(one.requests), Queue.take(two.requests)], {
        concurrency: "unbounded",
      });
      // The server answers the second one from the receipt of the first.
      expect(new Set(sent.map(({ command }) => command.commandId)).size).toBe(1);
      yield* Effect.forEach(sent, ({ reply }) => Deferred.succeed(reply, { sequence: 2 }));
      yield* nothingPending(one);
      yield* nothingPending(two);
      expect(yield* queued(one)).toEqual([]);
    }),
  );

  it.effect("keeps a settle that may have run when taking it back fails", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const command = yield* settleWithoutReply(h);
      const undone = yield* Effect.exit(h.commands.unsettle.run(h.registry, undo));
      expect(undone._tag).toBe("Failure");
      expect(yield* queued(h)).toMatchObject([
        { commandId: command.commandId, state: "attempted" },
      ]);
      expect([...h.registry.get(h.pendingSyncAtom)]).toEqual([THREAD_ID]);
    }),
  );

  // Either would keep the turn from being continued.
  it.effect.each([
    ["snooze", "MearCode", true, { status: "running" }, { status: "cancelled" }],
    ["snooze", "stock", false, { status: "running" }, { status: "cancelled" }],
    ["settle", "MearCode", true, {}, { status: "cancelled", latestRunId: RunId.make("run-2") }],
    ["settle", "stock", false, {}, { status: "cancelled", latestRunId: RunId.make("run-2") }],
  ] as const)("drops a %s for %s when a restart cut the turn", ([action, , own, before, after]) =>
    Effect.gen(function* () {
      const row = {
        ...SNAPSHOT.threads[0]!,
        latestRunId: RunId.make("run-1"),
        status: "completed" as const,
        ...before,
      };
      const h = yield* makeHarness({ connected: false, storedCommands: own, runs: [] });
      h.registry.set(h.snapshotAtom(ENVIRONMENT_ID), { ...SNAPSHOT, threads: [row] });
      yield* action === "settle"
        ? h.commands.settle.run(h.registry, target)
        : h.commands.snooze.run(h.registry, snooze);
      h.registry.set(h.snapshotAtom(ENVIRONMENT_ID), {
        ...SNAPSHOT,
        snapshotSequence: 5,
        threads: [{ ...row, ...after }],
      });
      yield* h.reconnect();
      yield* nothingPending(h);
      expect(yield* failures(h)).toEqual(["thread-changed"]);
      yield* expectNothingSent(h);
    }),
  );

  it.effect("a live tab sends a settle another tab queued offline", () =>
    Effect.gen(function* () {
      const storage = { value: null as string | null };
      const changes = yield* Queue.unbounded<void>();
      const pulls = yield* Queue.unbounded<void>();
      // The next change is pulled only once the last one is handled.
      const live = yield* makeHarness({
        storage,
        changes: Stream.fromEffectRepeat(
          Queue.offer(pulls, undefined).pipe(Effect.andThen(Queue.take(changes))),
        ),
      });
      const changed = Queue.offer(changes, undefined).pipe(Effect.andThen(Queue.take(pulls)));
      yield* Queue.take(pulls);
      const offline = yield* makeHarness({ connected: false, storage });
      yield* Effect.exit(offline.commands.settle.run(offline.registry, target));
      const [entry] = yield* queued(offline);

      yield* changed;
      const request = yield* Queue.take(live.requests);
      expect(request.command).toMatchObject({
        type: "thread.settle",
        commandId: entry!.commandId,
      });
      // A change with nothing new leaves the send in flight alone.
      yield* changed;
      yield* Deferred.succeed(request.reply, { sequence: 2 });
      yield* nothingPending(live);
      yield* expectNothingSent(live);
    }),
  );
});

// regression: #65244 settling many threads replaced every waiting row on each change
it.effect.each([
  ["waiting for the server", true],
  ["queued on the device", false],
] as const)("a settle %s keeps its row while another thread is settled", ([, connected]) =>
  Effect.gen(function* () {
    const h = yield* makeHarness({ connected });
    const ids = [ThreadId.make("a"), ThreadId.make("b")];
    h.registry.set(h.snapshotAtom(ENVIRONMENT_ID), {
      ...SNAPSHOT,
      threads: ids.map((id) => ({ ...SNAPSHOT.threads[0]!, id })),
    });
    const settle = (threadId: ThreadId) => {
      const run = h.commands.settle.run(h.registry, {
        environmentId: ENVIRONMENT_ID,
        input: { threadId },
      });
      return connected
        ? Effect.forkChild(run, { startImmediately: true }).pipe(
            Effect.andThen(Queue.take(h.requests)),
          )
        : run;
    };
    const rows = () => h.registry.get(h.visibleAtom)!.threads;
    yield* settle(ids[0]!);
    const waiting = rows()[0];
    yield* settle(ids[1]!);
    expect(rows().map((row) => row.settledOverride)).toEqual(["settled", "settled"]);
    expect(rows()[0]).toBe(waiting);
  }),
);

describe("branch pull requests linked elsewhere", () => {
  type Thread = OrchestrationV2ShellSnapshot["threads"][number];
  const PROJECT_ID = ProjectId.make("project");
  const OWNER = ThreadId.make("owner");
  const BYSTANDER = ThreadId.make("bystander");
  const WORKTREE = ThreadId.make("worktree");
  const pr = (number: number) => ({
    projectId: PROJECT_ID,
    repository: "pingdotgg/t3code",
    number,
    url: `https://github.com/pingdotgg/t3code/pull/${number}`,
  });
  const linkTo = (number: number) => ({
    host: "github.com",
    repository: "pingdotgg/t3code",
    number,
    url: `https://github.com/pingdotgg/t3code/pull/${number}`,
    source: "manual" as const,
    linkedAt: "2026-01-01T00:00:00.000Z",
    snapshot: null,
    stack: null,
  });
  const row = (id: ThreadId, fields: Partial<Thread>): Thread => ({
    ...SNAPSHOT.threads[0]!,
    id,
    projectId: PROJECT_ID,
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    ...fields,
  });
  // The owner links the shared checkout's branch pull request, so the bystander on that
  // checkout hides it and the thread in its own worktree keeps it.
  const shell = (): OrchestrationV2ShellSnapshot => ({
    ...SNAPSHOT,
    threads: [
      row(OWNER, { pullRequests: [linkTo(100)] }),
      row(BYSTANDER, { branchPullRequest: pr(100) }),
      row(WORKTREE, { branchPullRequest: pr(100), worktreePath: "/worktrees/worktree" }),
    ],
  });
  const patch = (
    sequence: number,
    threadId: ThreadId,
    change: Extract<ShellStreamEvent, { readonly kind: "thread.patched" }>["patch"],
  ): ShellStreamEvent => ({
    kind: "thread.patched",
    sequence,
    location: "active",
    threadId,
    patch: change,
  });
  const expectFullScanResult = (
    source: OrchestrationV2ShellSnapshot,
    visible: OrchestrationV2ShellSnapshot | null,
  ) => {
    // A copy builds its own links index, independent of the one the atom cached.
    const threads = [...source.threads];
    const expected = threads.map((thread) =>
      thread.branchPullRequest &&
      isBranchPullRequestLinkedElsewhere(threads, thread, thread.branchPullRequest)
        ? { ...thread, branchPullRequest: null }
        : thread,
    );
    expect(visible?.threads).toEqual(expected);
  };

  it.effect(
    "keeps the streamed row's replacement while a shared checkout's pull request is hidden",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const source = h.snapshotAtom(ENVIRONMENT_ID);
        let current = shell();
        h.registry.set(source, current);
        const hints = [BYSTANDER, OWNER, BYSTANDER, OWNER].map((threadId, tick) => {
          const before = h.registry.get(h.visibleAtom)!;
          current = applyShellStreamEvent(
            current,
            patch(current.snapshotSequence + 1, threadId, { itemCount: tick + 1 }),
          );
          h.registry.set(source, current);
          return getShellArrayReplacementIndex(
            before.threads,
            h.registry.get(h.visibleAtom)!.threads,
          );
        });
        expect(hints, "replacement hints of streamed ticks").toEqual([1, 0, 1, 0]);
      }),
  );

  it.effect("hides the same branch pull requests as a full scan while rows stream", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const source = h.snapshotAtom(ENVIRONMENT_ID);
      let current = shell();
      h.registry.set(source, current);
      expectFullScanResult(current, h.registry.get(h.visibleAtom));
      const step = (event: ShellStreamEvent | null) => {
        const before = h.registry.get(h.visibleAtom)!;
        current =
          event === null
            ? { ...current, snapshotSequence: current.snapshotSequence + 1 }
            : applyShellStreamEvent(current, event);
        h.registry.set(source, current);
        const after = h.registry.get(h.visibleAtom)!;
        expectFullScanResult(current, after);
        return { before, after };
      };
      const next = () => current.snapshotSequence + 1;

      // A streamed hidden row stays hidden, and its siblings keep their objects.
      const streamed = step(patch(next(), BYSTANDER, { itemCount: 7 }));
      expect(streamed.after.threads[1]?.branchPullRequest).toBeNull();
      expect(streamed.after.threads[2]).toBe(streamed.before.threads[2]);
      // A cursor keeps the shown rows.
      expect(step(null).after.threads).toBe(streamed.after.threads);
      step(patch(next(), OWNER, { itemCount: 3 }));
      // Unlinking shows the bystander's pull request again; relinking hides it.
      expect(
        step(patch(next(), OWNER, { pullRequests: [] })).after.threads[1]?.branchPullRequest,
      ).not.toBeNull();
      step(patch(next(), BYSTANDER, { itemCount: 8 }));
      step(patch(next(), OWNER, { pullRequests: [linkTo(100)] }));
      // The bystander linking the pull request itself keeps it.
      step(patch(next(), BYSTANDER, { pullRequests: [linkTo(100)] }));
      step(patch(next(), BYSTANDER, { pullRequests: [] }));
      step(patch(next(), WORKTREE, { worktreePath: null }));
      // Links that have not arrived yet fall back to the legacy single link.
      const { pullRequests: _, ...deferred } = current.threads[0]!;
      step({
        kind: "thread.updated",
        sequence: next(),
        location: "active",
        thread: { ...deferred, linkedPullRequest: pr(100) },
      });
      step(patch(next(), BYSTANDER, { itemCount: 9 }));
      step({ kind: "thread.removed", sequence: next(), location: "active", threadId: OWNER });
      step(patch(next(), BYSTANDER, { itemCount: 10 }));
      const fresh = shell();
      h.registry.set(source, fresh);
      current = fresh;
      expectFullScanResult(fresh, h.registry.get(h.visibleAtom));
      step(patch(next(), BYSTANDER, { itemCount: 11 }));
    }),
  );
});
