import { vi } from "vite-plus/test";
import { assert, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
} from "@t3tools/contracts/auth";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ResolveCommandInput } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import { makeTurnItem } from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
// Holds model-selection planning until both racing commands have read no receipt.
let capabilityGate: Effect.Effect<void, ProviderAdapter.ProviderAdapterError> | undefined;
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => (capabilityGate ?? Effect.void).pipe(Effect.as(CodexProviderCapabilities)),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for metadata controls"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase)),
  OrchestrationEventStore.layer.pipe(Layer.provide(layerDatabase)),
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "receipt-race" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

it.effect("a command id reused concurrently for two threads succeeds for only one", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadIds = [ThreadId.make("thread:race-a"), ThreadId.make("thread:race-b")];
    for (const threadId of threadIds) {
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`create:${threadId}`),
        threadId,
        projectId: ProjectId.make("project:receipt-race"),
        title: threadId,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
    }

    const arrived = yield* Ref.make(0);
    const bothArrived = yield* Deferred.make<void>();
    capabilityGate = Effect.gen(function* () {
      if ((yield* Ref.updateAndGet(arrived, (count) => count + 1)) === 2) {
        yield* Deferred.succeed(bothArrived, undefined);
      }
      yield* Deferred.await(bothArrived);
    });
    const setModel = (threadId: ThreadId) =>
      orchestrator.dispatch({
        type: "thread.model-selection.set",
        commandId: CommandId.make("command:shared"),
        threadId,
        modelSelection: { ...modelSelection, model: "gpt-6" },
      });
    const exits = yield* Effect.forEach(threadIds, (threadId) => Effect.exit(setModel(threadId)), {
      concurrency: "unbounded",
    }).pipe(Effect.ensuring(Effect.sync(() => (capabilityGate = undefined))));

    const winner = exits.findIndex(Exit.isSuccess);
    const loser = exits.findIndex(Exit.isFailure);
    assert.isAtLeast(winner, 0);
    assert.isAtLeast(loser, 0);
    const winnerExit = exits[winner]!;
    const loserExit = exits[loser]!;
    assert.isTrue(Exit.isSuccess(winnerExit) && Exit.isFailure(loserExit));
    if (Exit.isFailure(loserExit)) {
      const error = Cause.findErrorOption(loserExit.cause);
      assert.isTrue(error._tag === "Some");
      if (error._tag === "Some") {
        assert.equal(error.value._tag, "OrchestratorCommandIdConflictError");
        if (error.value._tag === "OrchestratorCommandIdConflictError") {
          assert.equal(error.value.receiptThreadId, threadIds[winner]);
          assert.equal(error.value.commandThreadId, threadIds[loser]);
        }
      }
    }

    const models = yield* Effect.forEach(threadIds, (threadId) =>
      projections.getThreadShell(threadId).pipe(Effect.map((shell) => shell?.modelSelection.model)),
    );
    assert.equal(models[winner], "gpt-6");
    assert.equal(models[loser], "gpt-5.1-codex");

    const noOpArrived = yield* Ref.make(0);
    const bothNoOpsArrived = yield* Deferred.make<void>();
    const getThreadRecords = projections.getThreadRecords;
    using _records = vi.spyOn(projections, "getThreadRecords").mockImplementation((...args) =>
      Effect.gen(function* () {
        if ((yield* Ref.updateAndGet(noOpArrived, (count) => count + 1)) === 2) {
          yield* Deferred.succeed(bothNoOpsArrived, undefined);
        }
        yield* Deferred.await(bothNoOpsArrived);
        return yield* getThreadRecords(...args);
      }),
    );
    const closeShare = (threadId: ThreadId) =>
      orchestrator.dispatch({
        type: "thread.guest-share.close",
        commandId: CommandId.make("command:shared-noop"),
        threadId,
      });
    const noOpExits = yield* Effect.forEach(
      threadIds,
      (threadId) => Effect.exit(closeShare(threadId)),
      {
        concurrency: "unbounded",
      },
    );
    const noOpWinner = noOpExits.findIndex(Exit.isSuccess);
    const noOpLoser = noOpExits.findIndex(Exit.isFailure);
    assert.isAtLeast(noOpWinner, 0);
    assert.isAtLeast(noOpLoser, 0);
    const noOpFailure = noOpExits[noOpLoser]!;
    if (Exit.isFailure(noOpFailure)) {
      const error = Cause.findErrorOption(noOpFailure.cause);
      assert.isTrue(error._tag === "Some");
      if (error._tag === "Some") {
        assert.equal(error.value._tag, "OrchestratorCommandIdConflictError");
      }
    }
    const noOpReplay = yield* closeShare(threadIds[noOpWinner]!);
    const noOpSuccess = noOpExits[noOpWinner]!;
    if (Exit.isSuccess(noOpSuccess)) {
      assert.equal(noOpReplay.sequence, noOpSuccess.value.sequence);
      assert.deepEqual(noOpReplay.storedEvents, []);
    }

    // The winner's own thread still replays its receipt.
    const replay = yield* setModel(threadIds[winner]!);
    if (Exit.isSuccess(winnerExit)) {
      assert.equal(replay.sequence, winnerExit.value.sequence);
      assert.isAbove(replay.storedEvents.length, 0);
      assert.deepEqual(
        replay.storedEvents.map((stored) => stored.sequence),
        winnerExit.value.storedEvents.map((stored) => stored.sequence),
      );
    }
  }).pipe(Effect.provide(layerTest)),
);

const createThread = Effect.fnUntraced(function* (threadId: ThreadId) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${threadId}`),
    threadId,
    projectId: ProjectId.make("project:receipt-race"),
    title: threadId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
});

it.effect("a command that planning could not carry out succeeds under the same id", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:planning-fault");
    yield* createThread(threadId);

    // A storage fault that planning wraps as a dispatch error.
    const setModel = orchestrator.dispatch({
      type: "thread.model-selection.set",
      commandId: CommandId.make("command:set-model"),
      threadId,
      modelSelection: { ...modelSelection, model: "gpt-6" },
    });
    const fault = () =>
      Effect.fail(
        new ProjectionStore.ProjectionStoreReadError({
          threadId,
          cause: new Error("database is locked"),
        }),
      );
    {
      using _context = vi.spyOn(projections, "getThreadProviderContext").mockImplementation(fault);
      assert.equal((yield* Effect.flip(setModel))._tag, "OrchestratorDispatchError");
    }
    yield* setModel;
    assert.equal((yield* projections.getThreadShell(threadId))?.modelSelection.model, "gpt-6");

    // A fault reading what the provider can do, which planning a model change asks it.
    const setNextModel = orchestrator.dispatch({
      type: "thread.model-selection.set",
      commandId: CommandId.make("command:set-next-model"),
      threadId,
      modelSelection: { ...modelSelection, model: "gpt-7" },
    });
    capabilityGate = Effect.fail(
      new ProviderAdapter.ProviderAdapterProtocolError({
        driver: ProviderDriverKind.make("codex"),
        detail: "The provider did not answer.",
      }),
    );
    yield* Effect.flip(setNextModel).pipe(
      Effect.ensuring(Effect.sync(() => (capabilityGate = undefined))),
    );
    yield* setNextModel;
    assert.equal((yield* projections.getThreadShell(threadId))?.modelSelection.model, "gpt-7");

    // A fault reading the thread, which planning reports as a projection error.
    const closeShare = orchestrator.dispatch({
      type: "thread.guest-share.close",
      commandId: CommandId.make("command:close-share"),
      threadId,
    });
    {
      using _records = vi.spyOn(projections, "getThreadRecords").mockImplementation(fault);
      yield* Effect.flip(closeShare);
    }
    yield* closeShare;
  }).pipe(Effect.provide(layerTest)),
);

it.effect("refuses a known command id that arrives as another type of command", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:other-type");
    yield* createThread(threadId);
    const commandId = CommandId.make("command:reused");
    yield* orchestrator.dispatch({
      type: "thread.model-selection.set",
      commandId,
      threadId,
      modelSelection: { ...modelSelection, model: "gpt-6" },
    });

    const refused = yield* orchestrator
      .dispatch({ type: "thread.stop", commandId, threadId })
      .pipe(Effect.flip);
    assert.equal(refused._tag, "OrchestratorCommandIdConflictError");

    // A refusal says nothing of the same command for another thread either.
    const elsewhere = ThreadId.make("thread:other-thread");
    yield* createThread(elsewhere);
    const stop = (id: ThreadId) =>
      orchestrator
        .dispatch({
          type: "run.interrupt",
          commandId: CommandId.make("command:refused"),
          threadId: id,
          runId: RunId.make("run:unknown"),
          holdQueue: true,
        })
        .pipe(Effect.flip);
    assert.equal((yield* stop(threadId))._tag, "OrchestratorDispatchError");
    assert.equal((yield* stop(threadId))._tag, "OrchestratorCommandPreviouslyRejectedError");
    assert.equal((yield* stop(elsewhere))._tag, "OrchestratorCommandIdConflictError");
  }).pipe(Effect.provide(layerTest)),
);

const cursorHere = Effect.gen(function* () {
  const { eventLogId } = yield* OrchestrationEventStore.OrchestrationEventStore;
  return { eventLogId, sequence: 0 };
});
interface Caller {
  readonly scopes: ReadonlyArray<string>;
}
const anyone: Caller = { scopes: [AuthProvidersManageScope, AuthSettingsWriteScope] };
// Operates threads, and may neither sign a provider out nor change settings.
const operator: Caller = { scopes: [AuthOrchestrationOperateScope] };
const sendTo = (threadId: ThreadId, id: string, text = "Hello") =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(id),
      threadId,
      messageId: MessageId.make(`message:${id}`),
      text,
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "user",
      creationSource: "web",
    }),
  );
const messageOutcome = Effect.fnUntraced(function* (
  threadId: ThreadId,
  id: string,
  options: Partial<Omit<OrchestrationV2ResolveCommandInput, "commandId" | "threadId">> = {},
  caller = anyone,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  return yield* orchestrator.resolveCommand(
    {
      commandId: CommandId.make(id),
      threadId,
      sent: { type: "command", commandType: "message.dispatch" },
      cursors: [yield* cursorHere],
      ...options,
    },
    caller,
  );
});
const withdrawn = {
  outcome: "rejected",
  reason: "withdrawn",
  detail: "Withdrawn before it arrived.",
} as const;
const withdrawnForOperator = {
  outcome: "withdrawn-unless",
  needs: [AuthProvidersManageScope, AuthSettingsWriteScope],
} as const;

it.effect("a withdrawal that commits while its command is planned leaves it without effect", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:withdraw");
    yield* createThread(threadId);
    const command = {
      type: "thread.model-selection.set",
      commandId: CommandId.make("withdrawn-while-planned"),
      threadId,
      modelSelection: { ...modelSelection, model: "gpt-6" },
    } as const;
    const withdraw = Effect.gen(function* () {
      return yield* orchestrator.resolveCommand(
        {
          commandId: command.commandId,
          threadId,
          sent: { type: "command", commandType: command.type },
          cursors: [yield* cursorHere],
          withdraw: true,
        },
        anyone,
      );
    });
    // The command has read that there is no receipt, and stops there until the withdrawal is in.
    const planning = yield* Deferred.make<void>();
    const go = yield* Deferred.make<void>();
    capabilityGate = Deferred.succeed(planning, undefined).pipe(Effect.andThen(Deferred.await(go)));
    const sent = yield* Effect.gen(function* () {
      const late = yield* Effect.forkChild(Effect.exit(orchestrator.dispatch(command)));
      yield* Deferred.await(planning);
      assert.deepEqual(yield* withdraw, withdrawn);
      yield* Deferred.succeed(go, undefined);
      return yield* Fiber.join(late);
    }).pipe(Effect.ensuring(Effect.sync(() => (capabilityGate = undefined))));

    const error = Exit.isFailure(sent) ? Cause.findErrorOption(sent.cause) : undefined;
    assert.isTrue(
      error?._tag === "Some" &&
        error.value._tag === "OrchestratorCommandPreviouslyRejectedError" &&
        error.value.reason === "withdrawn",
    );
    assert.equal(
      (yield* projections.getThreadShell(threadId))?.modelSelection.model,
      modelSelection.model,
    );
    assert.deepEqual(yield* withdraw, withdrawn);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("tells accepted, refused, withdrawn, unseen and lost commands apart", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:outcome");
    yield* createThread(threadId);

    assert.deepEqual(yield* messageOutcome(threadId, "outcome"), { outcome: "not-seen" });
    // Asking alone refuses nothing.
    const sent = yield* sendTo(threadId, "outcome");
    const accepted = { outcome: "accepted", sequence: sent.sequence } as const;
    assert.deepEqual(yield* messageOutcome(threadId, "outcome"), accepted);
    assert.deepEqual(yield* messageOutcome(threadId, "outcome", { withdraw: true }), accepted);
    assert.isTrue((yield* sendTo(threadId, "outcome")).replayed);

    const lost = { eventLogId: "a-run-this-database-does-not-hold", sequence: 1 };
    const held = yield* cursorHere;
    for (const cursors of [[], [lost], [held, lost]]) {
      assert.deepEqual(yield* messageOutcome(threadId, "unseen", { cursors }), {
        outcome: "unknown-history",
      });
      // A receipt answers whatever the history.
      assert.deepEqual(yield* messageOutcome(threadId, "outcome", { cursors }), accepted);
    }
    // A shell's cursor also names the policy its rows were read under.
    assert.deepEqual(
      yield* messageOutcome(threadId, "unseen", {
        cursors: [{ ...held, eventLogId: `${held.eventLogId}@approval-required` }],
      }),
      { outcome: "not-seen" },
    );

    // It may have run before the history was lost, so a withdrawal claims only the future.
    for (const _ of [1, 2]) {
      assert.deepEqual(
        yield* messageOutcome(threadId, "lost", { cursors: [lost], withdraw: true }),
        { outcome: "unknown-history" },
      );
    }
    assert.equal(
      (yield* Effect.flip(sendTo(threadId, "lost")))._tag,
      "OrchestratorCommandPreviouslyRejectedError",
    );

    // An id alone reveals nothing: not of another thread, nor of another kind of command.
    const elsewhere = ThreadId.make("thread:outcome-elsewhere");
    assert.deepEqual(yield* messageOutcome(elsewhere, "outcome"), { outcome: "not-seen" });
    assert.deepEqual(yield* messageOutcome(elsewhere, "outcome", { withdraw: true }), withdrawn);
    assert.deepEqual(yield* messageOutcome(threadId, "outcome"), accepted);

    yield* Effect.flip(
      orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make("refused-stop"),
        threadId,
        runId: RunId.make("run:unknown"),
        holdQueue: true,
      }),
    );
    const refused = yield* orchestrator.resolveCommand(
      {
        commandId: CommandId.make("refused-stop"),
        threadId,
        sent: { type: "command", commandType: "run.interrupt" },
        cursors: [held],
        withdraw: true,
      },
      anyone,
    );
    assert.isTrue(refused.outcome === "rejected" && refused.reason === "run-not-known");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("answers a caller without the permission as if nobody had used the id", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:hidden");
    const elsewhere = ThreadId.make("thread:hidden-elsewhere");
    yield* createThread(threadId);
    yield* createThread(elsewhere);

    yield* sendTo(threadId, "accepted", "/logout");
    yield* Effect.flip(
      orchestrator.dispatch({
        type: "queued-run.edit",
        commandId: CommandId.make("refused"),
        threadId,
        runId: RunId.make("run:unknown"),
        text: "/logout",
      }),
    );
    yield* sendTo(elsewhere, "other-thread");
    yield* orchestrator.dispatch({
      type: "thread.interaction-mode.set",
      commandId: CommandId.make("other-type"),
      threadId,
      interactionMode: "plan",
    });
    yield* receipts.insertIfAbsent({
      commandId: CommandId.make("project"),
      projectId: ProjectId.make("project:receipt-race"),
      commandType: "project.create",
      acceptedAt: yield* DateTime.now,
      resultSequence: 1,
      status: "accepted",
      error: null,
    });

    const edit = { sent: { type: "command", commandType: "queued-run.edit" } } as const;
    for (const [id, options] of [
      ["unused", {}],
      ["accepted", {}],
      ["refused", edit],
      ["other-thread", {}],
      ["other-type", {}],
      ["project", {}],
    ] as const) {
      const ask = messageOutcome(threadId, id, options, operator);
      const askWithoutHistory = messageOutcome(threadId, id, { ...options, cursors: [] }, operator);
      const withdraw = messageOutcome(threadId, id, { ...options, withdraw: true }, operator);
      assert.deepEqual(yield* ask, { outcome: "not-seen" }, id);
      assert.deepEqual(yield* askWithoutHistory, { outcome: "unknown-history" }, id);
      assert.deepEqual(yield* withdraw, withdrawnForOperator, id);
      assert.deepEqual(yield* ask, withdrawnForOperator, id);
      assert.deepEqual(yield* askWithoutHistory, { outcome: "unknown-history" }, id);
      assert.deepEqual(yield* withdraw, withdrawnForOperator, id);
    }

    // Accepted by a build that did not store which permission a command needs.
    yield* sendTo(threadId, "older", "/logout");
    yield* sql`DELETE FROM fork_command_scopes WHERE command_id = 'older'`;
    assert.deepEqual(yield* messageOutcome(threadId, "older", {}, operator), {
      outcome: "not-seen",
    });
    assert.equal((yield* messageOutcome(threadId, "older")).outcome, "accepted");

    // Who has the permission still learns what happened, and takes nothing back.
    const extraScope = AuthProvidersManageScope;
    for (const options of [{}, { extraScope }, { extraScope, withdraw: true }] as const) {
      assert.equal((yield* messageOutcome(threadId, "accepted", options)).outcome, "accepted");
      const refused = yield* messageOutcome(threadId, "refused", { ...edit, ...options });
      assert.isTrue(refused.outcome === "rejected" && refused.reason !== "withdrawn");
    }
    assert.equal((yield* messageOutcome(elsewhere, "other-thread")).outcome, "accepted");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("only a withdrawal by who has the permission stops a command that needs it", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:withdraw-scope");
    yield* createThread(threadId);
    const extraScope = AuthProvidersManageScope;
    const withdraw = (id: string, caller: Caller, options: { extraScope?: typeof extraScope }) =>
      messageOutcome(threadId, id, { ...options, withdraw: true }, caller);

    assert.deepEqual(yield* withdraw("by-operator", operator, {}), withdrawnForOperator);
    // The one who may sign out is not told that this can no longer run.
    assert.deepEqual(yield* messageOutcome(threadId, "by-operator"), withdrawnForOperator);
    assert.deepEqual(yield* messageOutcome(threadId, "by-operator", { extraScope }), {
      outcome: "not-seen",
    });
    yield* sendTo(threadId, "by-operator", "/logout");
    assert.equal((yield* messageOutcome(threadId, "by-operator")).outcome, "accepted");
    assert.deepEqual(
      yield* messageOutcome(threadId, "by-operator", {}, operator),
      withdrawnForOperator,
    );

    yield* withdraw("ordinary", operator, {});
    yield* withdraw("by-holder", anyone, { extraScope });
    // Forgetting to name the permission does not let the command run for who has it.
    yield* withdraw("not-named", anyone, {});
    yield* withdraw("by-both", operator, {});
    yield* withdraw("by-both", anyone, { extraScope });
    for (const [id, text] of [
      ["ordinary", "Hello"],
      ["by-holder", "/logout"],
      ["not-named", "/logout"],
      ["by-both", "/logout"],
    ] as const) {
      const late = yield* Effect.flip(sendTo(threadId, id, text));
      assert.equal(late._tag, "OrchestratorCommandPreviouslyRejectedError", id);
    }
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a withdrawal for another thread or type leaves the id to its command", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:withdraw-here");
    const elsewhere = ThreadId.make("thread:withdraw-elsewhere");
    yield* createThread(threadId);
    const withdraw = { withdraw: true, extraScope: AuthProvidersManageScope } as const;
    const otherType = {
      ...withdraw,
      sent: { type: "command", commandType: "queued-run.edit" },
    } as const;

    for (const [id, text] of [
      ["ordinary", "Hello"],
      ["sign-out", "/logout"],
    ] as const) {
      yield* messageOutcome(elsewhere, id, withdraw);
      yield* messageOutcome(threadId, id, otherType);
      assert.deepEqual(yield* messageOutcome(threadId, id), { outcome: "not-seen" }, id);
      yield* sendTo(threadId, id, text);
      assert.equal((yield* messageOutcome(threadId, id)).outcome, "accepted", id);
      assert.deepEqual(yield* messageOutcome(elsewhere, id), withdrawn, id);
    }
    // Only what the command needs decides who may hear of it, not what a withdrawal named.
    assert.equal((yield* messageOutcome(threadId, "ordinary", {}, operator)).outcome, "accepted");
    assert.deepEqual(yield* messageOutcome(threadId, "sign-out", {}, operator), {
      outcome: "not-seen",
    });

    // Someone without the permission named the command, and someone with it another thread.
    yield* messageOutcome(threadId, "not-by-holder", { withdraw: true }, operator);
    yield* messageOutcome(elsewhere, "not-by-holder", withdraw);
    yield* sendTo(threadId, "not-by-holder", "/logout");
    assert.equal((yield* messageOutcome(threadId, "not-by-holder")).outcome, "accepted");

    // One that names it stops it, whichever came first.
    yield* messageOutcome(elsewhere, "both", withdraw);
    yield* messageOutcome(threadId, "both", withdraw);
    const late = yield* Effect.flip(sendTo(threadId, "both", "/logout"));
    assert.isTrue(
      late._tag === "OrchestratorCommandPreviouslyRejectedError" && late.reason === "withdrawn",
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a withdrawal in a deleted thread leaves no record of itself", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:withdraw-deleted");
    yield* createThread(threadId);
    yield* orchestrator.dispatch({
      type: "thread.delete",
      commandId: CommandId.make("delete"),
      threadId,
    });
    assert.deepEqual(yield* messageOutcome(threadId, "late", { withdraw: true }), withdrawn);
    assert.deepEqual(yield* sql`SELECT command_id FROM fork_command_withdrawals`, []);
    assert.equal((yield* Effect.flip(sendTo(threadId, "late")))._tag, "OrchestratorDispatchError");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a withdrawal for another thread that commits meanwhile does not stop a command", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:withdraw-planned-here");
    yield* createThread(threadId);
    const canStartQueuedRun = projections.canStartQueuedRun;
    const withdrawElsewhere = messageOutcome(ThreadId.make("thread:elsewhere"), "planned-here", {
      withdraw: true,
    }).pipe(
      Effect.provideContext(
        yield* Effect.context<
          Orchestrator.OrchestratorV2 | OrchestrationEventStore.OrchestrationEventStore
        >(),
      ),
      Effect.orDie,
    );
    using _gate = vi
      .spyOn(projections, "canStartQueuedRun")
      .mockImplementation((id) => Effect.andThen(withdrawElsewhere, canStartQueuedRun(id)));
    yield* sendTo(threadId, "planned-here", "/logout");
    assert.equal((yield* messageOutcome(threadId, "planned-here")).outcome, "accepted");
    assert.deepEqual(yield* messageOutcome(threadId, "planned-here", {}, operator), {
      outcome: "not-seen",
    });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a sign-out goes on when its id is withdrawn without the permission meanwhile", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:withdraw-planned");
    yield* createThread(threadId);
    const planning = yield* Deferred.make<void>();
    const go = yield* Deferred.make<void>();
    const canStartQueuedRun = projections.canStartQueuedRun;
    using _gate = vi
      .spyOn(projections, "canStartQueuedRun")
      .mockImplementation((id) =>
        Deferred.succeed(planning, undefined).pipe(
          Effect.andThen(Deferred.await(go)),
          Effect.andThen(canStartQueuedRun(id)),
        ),
      );
    const sending = yield* Effect.forkChild(sendTo(threadId, "planned", "/logout"));
    yield* Deferred.await(planning);
    assert.deepEqual(
      yield* messageOutcome(threadId, "planned", { withdraw: true }, operator),
      withdrawnForOperator,
    );
    yield* Deferred.succeed(go, undefined);
    yield* Fiber.join(sending);
    assert.equal((yield* messageOutcome(threadId, "planned")).outcome, "accepted");
    assert.deepEqual(
      yield* messageOutcome(threadId, "planned", {}, operator),
      withdrawnForOperator,
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("tells of an approval the project remembers only who may change settings", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const threadId = ThreadId.make("thread:lasting-approval");
    yield* createThread(threadId);
    const now = yield* DateTime.now;
    for (const [id, option] of [
      ["project", { scope: "project" }],
      ["session", {}],
    ] as const) {
      const requestId = RuntimeRequestId.make(id);
      const nodeId = NodeId.make(`node:${id}`);
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`request:${id}`),
            type: "runtime-request.updated",
            threadId,
            nodeId,
            occurredAt: now,
            payload: {
              id: requestId,
              nodeId,
              providerTurnId: null,
              nativeRequestRef: null,
              kind: "command",
              status: "pending",
              responseCapability: {
                type: "live",
                providerSessionId: ProviderSessionId.make("session:gone"),
              },
              createdAt: now,
              resolvedAt: null,
            },
          },
          {
            id: EventId.make(`item:${id}`),
            type: "turn-item.updated",
            threadId,
            nodeId,
            occurredAt: now,
            payload: makeTurnItem(threadId, TurnItemId.make(`item:${id}`), now, {
              type: "approval_request",
              nodeId,
              status: "waiting",
              completedAt: null,
              requestId,
              requestKind: "command",
              options: [{ decision: "acceptAlways", label: "Always", ...option }],
            }),
          },
        ],
      });
      // The session that asked is gone, so the answer is refused whoever sends it.
      yield* Effect.flip(
        orchestrator.dispatch({
          type: "runtime-request.respond",
          commandId: CommandId.make(`answer:${id}`),
          threadId,
          requestId,
          decision: "acceptAlways",
        }),
      );
    }
    const sent = { type: "command", commandType: "runtime-request.respond" } as const;
    assert.deepEqual(yield* messageOutcome(threadId, "answer:project", { sent }, operator), {
      outcome: "not-seen",
    });
    for (const [id, caller] of [
      ["answer:project", anyone],
      ["answer:session", operator],
    ] as const) {
      assert.equal((yield* messageOutcome(threadId, id, { sent }, caller)).outcome, "rejected", id);
    }
  }).pipe(Effect.provide(layerTest)),
);

it.effect("reads a launch into a thread that exists from its message", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const resolve = Effect.fnUntraced(function* (threadId: ThreadId, withdraw?: true) {
      return yield* orchestrator.resolveCommand(
        {
          commandId: CommandId.make(`launch:${threadId}`),
          threadId,
          sent: { type: "launch", reuseExistingThread: true },
          cursors: [yield* cursorHere],
          ...(withdraw === undefined ? {} : { withdraw }),
        },
        anyone,
      );
    });
    const claim = (threadId: ThreadId) =>
      orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make(`launch:${threadId}`),
        threadId,
        expectedEmpty: true,
      });

    // Stopped between its claim and its message.
    const claimed = ThreadId.make("thread:claimed");
    yield* createThread(claimed);
    yield* claim(claimed);
    assert.deepEqual(yield* resolve(claimed), { outcome: "not-seen" });
    assert.deepEqual(yield* resolve(claimed, true), withdrawn);
    const late = yield* Effect.flip(sendTo(claimed, `launch:${claimed}:initial-message`));
    assert.equal(late._tag, "OrchestratorCommandPreviouslyRejectedError");
    assert.deepEqual(yield* resolve(claimed), withdrawn);

    // Withdrawn before any of it arrived.
    const early = ThreadId.make("thread:unclaimed");
    yield* createThread(early);
    assert.deepEqual(yield* resolve(early, true), withdrawn);
    assert.equal(
      (yield* Effect.flip(claim(early)))._tag,
      "OrchestratorCommandPreviouslyRejectedError",
    );

    const sent = ThreadId.make("thread:launched");
    yield* createThread(sent);
    yield* claim(sent);
    const message = yield* sendTo(sent, `launch:${sent}:initial-message`);
    assert.deepEqual(yield* resolve(sent, true), {
      outcome: "accepted",
      sequence: message.sequence,
    });
  }).pipe(Effect.provide(layerTest)),
);
