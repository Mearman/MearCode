import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it, vi } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Command,
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2Subagent,
  OrchestrationV2TurnItem,
  QueuedSendReason,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as OpenCodeRuntime from "@t3tools/provider-opencode/server/OpenCodeRuntime";
import * as OpenCode2Adapter from "@t3tools/provider-opencode/server/v2/adapter";
import * as OpenCode2Client from "@t3tools/provider-opencode/server/v2/OpenCode2Client";
import * as OpenCode2Server from "@t3tools/provider-opencode/server/v2/OpenCode2Server";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scheduler from "effect/Scheduler";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  ThreadWorktreeRestore,
  WorktreeRecreateError,
} from "../workspace/restoreMissingWorktree.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CommandOutputHub from "./CommandOutputHub.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EventSink from "./EventSink.ts";
import * as LegacyV1ThreadImporter from "./legacy/LegacyV1ThreadImporter.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import {
  makeDynamicToolItem,
  makeMessage,
  makeNode,
  makeProviderSession,
  makeProviderThread,
  makeRun,
  makeThread,
  makeTurnItem,
  messageUpdatedEvent,
  nodeUpdatedEvent,
  providerThreadUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderRuntimeRecovery from "./ProviderRuntimeRecoveryService.ts";
import { runOutcome } from "./RestartBackgroundNote.ts";
import { shouldPublishShellApplicationEvent } from "./ShellStream.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const driver = ProviderDriverKind.make("codex");
const codexInstanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId: codexInstanceId, model: "gpt-5.4" };

const makeStubAdapter = (
  instanceId: ProviderInstanceId,
): ProviderAdapter.ProviderAdapter["Service"] => ({
  instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("ThreadManagementService test does not execute provider turns"),
});

const makeLayer = (options?: {
  readonly settings?: Parameters<typeof ServerSettings.layerTest>[0];
  readonly adapters?: ReadonlyArray<ProviderAdapter.ProviderAdapter["Service"]>;
  readonly worktreeRestore?: Layer.Layer<ThreadWorktreeRestore>;
  readonly agentScope?: Layer.Layer<never>;
  readonly runEffectWorker?: boolean;
}) => {
  const layerDb = SqlitePersistence.layerMemory;
  const layerSettings = ServerSettings.layerTest(options?.settings);
  const layerCore = ProviderReplayHarness.layerWithRegistry(
    { name: "thread-management-test" },
    ProviderAdapterRegistry.layerFromAdapters(
      options?.adapters ?? [makeStubAdapter(codexInstanceId)],
    ),
    {
      databaseLayer: layerDb,
      runEffectWorker: options?.runEffectWorker ?? false,
      ...(options?.settings === undefined ? {} : { settings: options.settings }),
    },
  );
  const layerReceipts = CommandReceiptStore.layer.pipe(Layer.provide(layerDb));
  // Built together, so that a test sees the executor that the service uses.
  const layerMgmt = Layer.fresh(
    Layer.merge(ThreadManagementService.layerWithLegacyImporter, ThreadCommandExecutor.layer),
  ).pipe(
    Layer.provide(
      options?.worktreeRestore === undefined
        ? Layer.mergeAll(layerCore, layerReceipts, layerSettings)
        : Layer.mergeAll(
            layerCore,
            layerReceipts,
            layerSettings,
            LegacyV1ThreadImporter.layer.pipe(Layer.provide(Layer.mergeAll(layerCore, layerDb))),
            options.worktreeRestore,
          ),
    ),
  );
  const base = Layer.mergeAll(layerDb, layerCore, layerReceipts, layerSettings, layerMgmt).pipe(
    Layer.provideMerge(NodeCrypto.layer),
  );
  return options?.agentScope === undefined ? base : base.pipe(Layer.provide(options.agentScope));
};

it("stamps authoritative provenance on commands that create threads or messages", () => {
  const command: OrchestrationV2Command = {
    type: "thread.create",
    createdBy: "agent",
    creationSource: "mcp",
    commandId: CommandId.make("command:thread-management:create"),
    threadId: ThreadId.make("thread:thread-management:create"),
    projectId: ProjectId.make("project:thread-management"),
    title: "Thread management",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    reviewPullRequest: {
      host: "github.com",
      repository: "acme/app",
      number: 42,
      url: "https://github.com/acme/app/pull/42",
    },
    linkOrigin: { sessionId: "forged", label: "Somewhere else" },
    delegatedFrom: {
      environmentId: EnvironmentId.make("environment:elsewhere"),
      threadId: ThreadId.make("thread:elsewhere"),
      title: "Somewhere else",
    },
    initialMessage: {
      messageId: MessageId.make("message:thread-management:forged"),
      text: "Forged",
      attachments: [],
    },
    workflowRun: {
      environmentId: EnvironmentId.make("environment:elsewhere"),
      runId: "run-1",
      workflow: "fix",
      step: "write",
    },
    importedNativeThread: {
      ref: { driver: ProviderDriverKind.make("codex"), nativeId: "forged", strength: "strong" },
    },
  };

  const stamped = ThreadManagementService.withCreationProvenance(command, {
    createdBy: "user",
    creationSource: "web",
  });
  expect(stamped).toMatchObject({ createdBy: "user", creationSource: "web" });
  expect(stamped).not.toHaveProperty("reviewPullRequest");
  expect(stamped).not.toHaveProperty("linkOrigin");
  expect(stamped).not.toHaveProperty("delegatedFrom");
  expect(stamped).not.toHaveProperty("initialMessage");
  expect(stamped).not.toHaveProperty("workflowRun");
  expect(stamped).not.toHaveProperty("importedNativeThread");
});

it.effect(
  "refuses continuation dispatch on a project-disabled instance but allows replaying an accepted command",
  () => {
    const projectId = ProjectId.make("project:thread-management:chokepoint");
    const threadId = ThreadId.make("thread:thread-management:chokepoint");
    const instanceId = ProviderInstanceId.make("codex_work");
    const layer = makeLayer({
      adapters: [makeStubAdapter(instanceId)],
      settings: {
        providerInstances: { [instanceId]: { driver: "codex", enabled: true } },
        projectSettingsOverrides: {
          [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
        },
      },
    });

    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;

      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("command:chokepoint:create"),
        threadId,
        projectId,
        title: "Chokepoint",
        modelSelection: { instanceId, model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });

      const error = yield* Effect.flip(
        threads.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("command:chokepoint:disabled"),
          threadId,
          messageId: MessageId.make("message:chokepoint:disabled"),
          text: "Background task completed.",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
        }),
      );
      expect(error).toBeInstanceOf(
        ThreadManagementService.ThreadManagementProviderInstanceDisabledError,
      );
      expect(error).toMatchObject({ projectId, instanceId });
      expect((yield* orchestrator.getThreadProjection(threadId)).runs).toHaveLength(0);

      const replayCommandId = CommandId.make("command:chokepoint:replay");
      yield* receipts.insertIfAbsent({
        commandId: replayCommandId,
        threadId,
        commandType: "message.dispatch",
        acceptedAt: yield* DateTime.now,
        resultSequence: 1,
        status: "accepted",
        error: null,
      });

      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: replayCommandId,
        threadId,
        messageId: MessageId.make("message:chokepoint:replay"),
        text: "Replay accepted.",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      });
    }).pipe(Effect.provide(layer));
  },
);

const startRunningTurn = Effect.fn(function* (threadId: ThreadId) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`${threadId}:first`),
    threadId,
    messageId: MessageId.make(`${threadId}:first`),
    text: "Running turn",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  const projection = yield* orchestrator.getThreadProjection(threadId);
  const run = projection.runs[0]!;
  const now = yield* DateTime.now;
  const providerThreadId = run.providerThreadId ?? ProviderThreadId.make(`${threadId}:pt`);
  yield* eventSink.write({
    events: [
      {
        id: EventId.make(`${threadId}:run-running`),
        type: "run.updated",
        threadId,
        runId: run.id,
        occurredAt: now,
        payload: { ...run, status: "running", startedAt: now },
      },
      {
        id: EventId.make(`${threadId}:turn-running`),
        type: "provider-turn.updated",
        threadId,
        runId: run.id,
        occurredAt: now,
        payload: {
          id: ProviderTurnId.make(`${threadId}:turn`),
          providerThreadId,
          nodeId: run.rootNodeId!,
          runAttemptId: run.activeAttemptId,
          nativeTurnRef: null,
          ordinal: 1,
          status: "running",
          startedAt: now,
          completedAt: null,
        },
      },
    ],
  });
  return { run: { ...run, status: "running" as const, startedAt: now }, now };
});

it.effect.each([
  { label: "fails a send that starts a turn", running: false },
  { label: "still steers a running turn", running: true },
])("sendToThread with an unrecoverable missing worktree $label", ({ running }) => {
  const projectId = ProjectId.make(`project:worktree-gone:${running}`);
  const threadId = ThreadId.make(`thread:worktree-gone:${running}`);
  const layer = makeLayer({
    worktreeRestore: Layer.succeed(ThreadWorktreeRestore, {
      markSetupPending: () => Effect.void,
      pendingSetup: () => Effect.undefined,
      setupDone: () => Effect.void,
      runSetupOnce: (_worktreePath, setup) => setup,
      restoreLeased: () => Effect.void,
      restore: () =>
        Effect.fail(
          new WorktreeRecreateError({
            worktreePath: "/worktrees/gone",
            branch: "t3/gone",
            cause: new Error("branch_checked_out_in_worktree"),
          }),
        ),
    }),
  });

  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;

    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${threadId}:create`),
      threadId,
      projectId,
      title: "Missing worktree",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: "t3/gone",
      worktreePath: "/worktrees/gone",
      createdBy: "user",
      creationSource: "web",
    });

    if (running) {
      yield* startRunningTurn(threadId);
    }

    const result = yield* Effect.result(
      threads.sendToThread({
        projectId,
        threadId,
        commandId: CommandId.make(`${threadId}:send`),
        messageId: MessageId.make(`${threadId}:send`),
        text: "Reply with ok.",
        attachments: [],
        mode: "auto",
        createdBy: "agent",
        creationSource: "mcp",
      }),
    );

    if (running) {
      expect(result._tag).toBe("Success");
    } else {
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(result.failure._tag).toBe("ThreadManagementWorktreeRestoreError");
      }
    }
  }).pipe(Effect.provide(layer));
});

it.effect("sendToThread names where a moved thread went before any other refusal", () => {
  const projectId = ProjectId.make("project:moved-send");
  const threadId = ThreadId.make("thread:moved-send");
  const destination = {
    environmentId: EnvironmentId.make("environment:box"),
    threadId: ThreadId.make("thread:import:moved-send"),
  };
  const restored: Array<unknown> = [];
  const layer = makeLayer({
    worktreeRestore: Layer.succeed(ThreadWorktreeRestore, {
      markSetupPending: () => Effect.void,
      pendingSetup: () => Effect.undefined,
      setupDone: () => Effect.void,
      runSetupOnce: (_worktreePath, setup) => setup,
      restoreLeased: () => Effect.void,
      restore: (thread) => Effect.sync(() => void restored.push(thread)),
    }),
  });

  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const send = (mode: "auto" | "steer" | "restart" | "queue", key: string) =>
      threads.sendToThread({
        projectId,
        threadId,
        commandId: CommandId.make(`${threadId}:send:${key}`),
        messageId: MessageId.make(`${threadId}:send:${key}`),
        text: "Reply with ok.",
        attachments: [],
        mode,
        createdBy: "agent",
        creationSource: "mcp",
      });
    const move = { handoffId: "handoff:moved-send", label: "Box" };

    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${threadId}:create`),
      threadId,
      projectId,
      title: "Moved",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: "t3/moved",
      worktreePath: "/worktrees/moved",
      createdBy: "user",
      creationSource: "web",
    });
    const accepted = yield* send("auto", "accepted");
    // A thread moves only once nothing runs on it.
    const now = yield* DateTime.now;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`${threadId}:run-completed`),
          type: "run.updated",
          threadId,
          runId: accepted.run.id,
          occurredAt: now,
          payload: { ...accepted.run, status: "completed", startedAt: now, completedAt: now },
        },
      ],
    });
    const restoredBefore = restored.length;

    yield* orchestrator.dispatch({
      type: "thread.handoff.update",
      commandId: CommandId.make(`${threadId}:departing`),
      threadId,
      expected: null,
      handoff: {
        ...move,
        state: "departing",
        environmentId: destination.environmentId,
        projectId,
      },
    });
    expect(yield* Effect.flip(send("restart", "departing"))).toMatchObject({
      _tag: "OrchestratorThreadMovedError",
      state: "departing",
    });

    yield* orchestrator.dispatch({
      type: "thread.handoff.update",
      commandId: CommandId.make(`${threadId}:departed`),
      threadId,
      expected: "departing",
      handoff: { ...move, ...destination, state: "departed" },
    });
    const moved = { _tag: "OrchestratorThreadMovedError", state: "departed", destination };
    for (const mode of ["auto", "steer", "restart", "queue"] as const) {
      expect(yield* Effect.flip(send(mode, `departed-${mode}`))).toMatchObject(moved);
    }
    expect(restored).toHaveLength(restoredBefore);
    expect((yield* send("auto", "accepted")).run.id).toBe(accepted.run.id);

    yield* orchestrator.dispatch({
      type: "thread.archive",
      commandId: CommandId.make(`${threadId}:archive`),
      threadId,
    });
    expect(yield* Effect.flip(send("auto", "archived"))).toMatchObject(moved);
    expect(yield* Effect.flip(send("auto", "accepted"))).toMatchObject(moved);
  }).pipe(Effect.provide(layer));
});

it.effect("sendToThread steer starts one turn when no turn is running", () => {
  const projectId = ProjectId.make("project:steer-idle");
  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const create = (threadId: ThreadId) =>
      orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId,
        title: "Steer",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
    const send = (threadId: ThreadId, mode: "steer" | "restart", key: string) =>
      threads.sendToThread({
        projectId,
        threadId,
        commandId: CommandId.make(`${threadId}:${key}`),
        messageId: MessageId.make(`${threadId}:${key}`),
        text: key,
        attachments: [],
        mode,
        createdBy: "agent",
        creationSource: "mcp",
      });

    const idle = ThreadId.make("thread:steer-idle");
    yield* create(idle);
    expect((yield* Effect.flip(send(idle, "restart", "restart")))._tag).toBe(
      "ThreadManagementNoSteerableRunError",
    );
    const started = yield* send(idle, "steer", "steer");
    expect(started.delivery).toBe("started");
    const retried = yield* send(idle, "steer", "steer");
    expect(retried).toMatchObject({ delivery: "started", dispatch: { replayed: true } });
    expect(retried.run.id).toBe(started.run.id);
    // The new turn has not reached its provider, so the next steer waits behind it.
    expect((yield* send(idle, "steer", "second")).delivery).toBe("queued");
    const projection = yield* orchestrator.getThreadProjection(idle);
    expect(projection.messages.map((message) => message.text)).toEqual(["steer", "second"]);

    // The turn is stopped after the send picks it and before the dispatch takes the thread lock.
    const ending = ThreadId.make("thread:steer-ending");
    yield* create(ending);
    const { run, now } = yield* startRunningTurn(ending);
    const getThreadRecords = orchestrator.getThreadRecords;
    vi.spyOn(orchestrator, "getThreadRecords").mockImplementationOnce((...args) =>
      getThreadRecords(...args).pipe(
        Effect.tap(() =>
          eventSink
            .write({
              events: [
                {
                  id: EventId.make(`${ending}:run-interrupted`),
                  type: "run.updated",
                  threadId: ending,
                  runId: run.id,
                  occurredAt: now,
                  payload: { ...run, status: "interrupted", completedAt: now },
                },
              ],
            })
            .pipe(Effect.orDie),
        ),
      ),
    );
    const late = yield* send(ending, "steer", "late");
    expect(late.delivery).toBe("started");
    expect(late.run.id).not.toBe(run.id);
  }).pipe(Effect.provide(makeLayer()));
});

it.effect(
  "waitForThread waits past an ended run for delegated work, not for an independent queued message",
  () => {
    const projectId = ProjectId.make("project:thread-management:wait");
    const parentId = ThreadId.make("thread:thread-management:wait-parent");
    const layer = makeLayer();

    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const now = yield* DateTime.now;

      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("wait:parent:create"),
        threadId: parentId,
        projectId,
        title: "Parent",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("wait:parent:first"),
        threadId: parentId,
        messageId: MessageId.make("wait:parent:first"),
        text: "Delegate work",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("wait:parent:queued"),
        threadId: parentId,
        messageId: MessageId.make("wait:parent:queued"),
        text: "Independent queued send",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      });
      const firstRun = (yield* orchestrator.getThreadProjection(parentId)).runs[0]!;

      yield* orchestrator.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("wait:delegate"),
        parentThreadId: parentId,
        parentRunId: firstRun.id,
        parentNodeId: firstRun.rootNodeId!,
        task: "Do child work",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        completionWake: "always",
        createdBy: "agent",
        creationSource: "mcp",
      });
      const parentAfterDelegate = yield* orchestrator.getThreadProjection(parentId);
      const subagent = parentAfterDelegate.subagents[0]!;
      const childId = subagent.childThreadId!;

      // Parent's first run completes while its delegated child is still running.
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("wait:parent:run1-complete"),
            type: "run.updated",
            threadId: parentId,
            runId: firstRun.id,
            occurredAt: now,
            payload: { ...firstRun, status: "completed", startedAt: now, completedAt: now },
          },
        ],
      });

      // Waiting with untilDelegatedWorkSettled stays open while the child is still running.
      const wait = threads.waitForThread({
        projectId,
        threadId: parentId,
        runId: firstRun.id,
        untilDelegatedWorkSettled: true,
        timeoutMs: 60_000,
      });
      const waiter = yield* wait.pipe(Effect.forkChild);
      yield* TestClock.adjust("50 millis");
      expect(waiter.pollUnsafe()).toBeUndefined();

      // Hold a second wait's read after it saw the child still running.
      const getThreadRecords = orchestrator.getThreadRecords;
      const sawRunning = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const reads = vi
        .spyOn(orchestrator, "getThreadRecords")
        .mockImplementation((threadId, fields, options) => {
          const read = getThreadRecords(threadId, fields, options);
          return fields.includes("subagents") && !Deferred.isDoneUnsafe(sawRunning)
            ? read.pipe(
                Effect.tap(() =>
                  Deferred.succeed(sawRunning, undefined).pipe(
                    Effect.andThen(Deferred.await(release)),
                  ),
                ),
              )
            : read;
        });
      yield* Effect.addFinalizer(() => Effect.sync(() => reads.mockRestore()));
      const readingWaiter = yield* wait.pipe(Effect.forkChild);
      yield* Deferred.await(sawRunning);

      // Completing the delegated child (without finishing the unrelated queued run) resolves the wait.
      const childRun = (yield* orchestrator.getThreadProjection(childId)).runs[0]!;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("wait:child:complete"),
            type: "run.updated",
            threadId: childId,
            runId: childRun.id,
            occurredAt: now,
            payload: { ...childRun, status: "completed", completedAt: now },
          },
          {
            id: EventId.make("wait:task:complete"),
            type: "subagent.updated",
            threadId: parentId,
            runId: firstRun.id,
            occurredAt: now,
            payload: {
              ...subagent,
              status: "completed",
              result: "Done",
              completedAt: now,
              updatedAt: now,
            },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "delegated_task.completion-delivery.dispose",
        commandId: CommandId.make("wait:task:dispose"),
        parentThreadId: parentId,
        taskId: subagent.id,
      });

      // No later event would wake this wait, so it must not decide from the held read.
      const lateWaiter = yield* wait.pipe(
        // Runs it up to the held read before the release.
        Effect.provideService(Scheduler.MaxOpsBeforeYield, Number.POSITIVE_INFINITY),
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Deferred.succeed(release, undefined);

      for (const fiber of [waiter, readingWaiter, lateWaiter]) {
        expect(yield* Fiber.join(fiber)).toMatchObject({
          timedOut: false,
          run: { id: firstRun.id, status: "completed" },
          resultRun: { id: firstRun.id },
        });
      }

      // Once the work settles, two simultaneous waits need one delegated work read.
      reads.mockClear();
      yield* Effect.all([wait, wait], { concurrency: "unbounded" }).pipe(
        Effect.provideService(Scheduler.MaxOpsBeforeYield, Number.POSITIVE_INFINITY),
      );
      expect(reads.mock.calls.filter(([, fields]) => fields.includes("subagents"))).toHaveLength(1);
    }).pipe(Effect.provide(layer));
  },
);

/** A queued message that Send now moved into the running turn, and named waits on it. */
const promotedMessage = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const sink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  const thread = makeThread(ThreadId.make("thread:promoted"), now);
  const active = makeRun(thread.id, RunId.make("active"), now, { status: "running" });
  const original = makeRun(thread.id, RunId.make("original"), now, {
    ordinal: 2,
    status: "cancelled",
    startedAt: null,
    completedAt: now,
  });
  const message = makeMessage(thread.id, original.userMessageId, now, {
    role: "user",
    runId: active.id,
  });
  const steer = {
    id: IdAllocator.derive.userTurnItem({ messageId: message.id }),
    type: "user_message",
    threadId: thread.id,
    runId: active.id,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "pending",
    title: null,
    createdBy: "user",
    creationSource: "web",
    messageId: message.id,
    inputIntent: "promoted_queued_to_steer",
    text: message.text,
    attachments: [],
    startedAt: now,
    completedAt: null,
    updatedAt: now,
  } satisfies OrchestrationV2TurnItem;
  yield* sink.write({
    events: [
      threadCreatedEvent("thread", thread),
      runEvent("active", "run.created", active),
      runEvent("original", "run.created", original),
      messageUpdatedEvent("promoted", message),
      turnItemUpdatedEvent("steer", steer),
    ],
  });
  const wait = Effect.fnUntraced(function* (
    options: Pick<
      Parameters<typeof threads.waitForThread>[0],
      "questionCursor" | "untilDelegatedWorkSettled" | "untilStarted"
    > = {},
  ) {
    const waiter = yield* threads
      .waitForThread({
        threadId: thread.id,
        projectId: thread.projectId,
        runId: original.id,
        timeoutMs: 15_000,
        ...options,
      })
      .pipe(Effect.forkChild);
    yield* TestClock.adjust(0);
    return waiter;
  });
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const hasUnreadSteer = orchestrator.hasUnreadSteer;
  const sawUnread = yield* Deferred.make<void>();
  vi.spyOn(orchestrator, "hasUnreadSteer").mockImplementation((...args) =>
    hasUnreadSteer(...args).pipe(
      Effect.tap((unread) => (unread ? Deferred.succeed(sawUnread, undefined) : Effect.void)),
    ),
  );
  const retry = makeRun(active.threadId, RunId.make("retry"), now, {
    ordinal: 3,
    userMessageId: message.id,
    status: "queued",
  });
  const requeue = sink.write({
    events: [
      runEvent("retry", "run.created", retry),
      messageUpdatedEvent("requeued", { ...message, runId: retry.id }),
      turnItemUpdatedEvent("steer-requeued", {
        ...steer,
        runId: retry.id,
        inputIntent: "queued_turn",
      }),
    ],
  });
  const endHost = sink.write({
    events: [
      runEvent("active-done", "run.updated", { ...active, status: "completed", completedAt: now }),
    ],
  });
  const endRetry = sink.write({
    events: [
      runEvent("retry-done", "run.updated", {
        ...retry,
        status: "completed",
        startedAt: now,
        completedAt: now,
      }),
    ],
  });
  return {
    sink,
    now,
    active,
    steer,
    wait,
    retry,
    requeue,
    endHost,
    endRetry,
    sawUnread: Deferred.await(sawUnread),
  };
});

it.effect.each([
  { label: "", options: {} },
  { label: " when its question cursor changed", options: { questionCursor: "answered" } },
])("waitForThread holds an ended host for its unread promoted message$label", ({ options }) =>
  Effect.gen(function* () {
    const { wait, retry, requeue, endHost, endRetry, sawUnread } = yield* promotedMessage;
    yield* endHost;
    const waiter = yield* wait(options);
    const premature = yield* Effect.raceFirst(Fiber.join(waiter), sawUnread);
    expect(premature).toBeUndefined();
    yield* requeue;
    yield* endRetry;
    expect(yield* Fiber.join(waiter)).toMatchObject({ timedOut: false, run: { id: retry.id } });
  }).pipe(Effect.provide(makeLayer())),
);

it.effect("waitForThread untilStarted settles on an ended host with an unread message", () =>
  Effect.gen(function* () {
    const { wait, active, endHost } = yield* promotedMessage;
    yield* endHost;
    const waiter = yield* wait({ untilStarted: true });
    yield* TestClock.adjust(15_000);
    expect(yield* Fiber.join(waiter)).toMatchObject({ timedOut: false, run: { id: active.id } });
  }).pipe(Effect.provide(makeLayer())),
);

it.effect("waitForThread sees a declined promoted message cancelled while its host runs", () =>
  Effect.gen(function* () {
    const { sink, now, wait, retry, requeue } = yield* promotedMessage;
    const waiter = yield* wait();
    yield* requeue;
    yield* sink.write({
      events: [
        runEvent("retry-cancelled", "run.updated", {
          ...retry,
          status: "cancelled",
          completedAt: now,
        }),
      ],
    });
    expect(yield* Fiber.join(waiter)).toMatchObject({
      timedOut: false,
      run: { id: retry.id, status: "cancelled" },
    });
  }).pipe(Effect.provide(makeLayer())),
);

it.effect(
  "waitForThread follows a promoted message back to the queue when steering is declined",
  () =>
    Effect.gen(function* () {
      const { wait, retry, requeue, endHost, endRetry } = yield* promotedMessage;
      const waiter = yield* wait({ untilDelegatedWorkSettled: true });
      yield* requeue;
      yield* endHost;
      yield* endRetry;
      const waited = yield* Fiber.join(waiter);
      expect(waited.run?.id).toBe(retry.id);
      expect(waited.resultRun?.id).toBe(retry.id);
    }).pipe(Effect.provide(makeLayer())),
);

it.effect("waitForThread settles a queued run that starts behind a newer one", () =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const thread = makeThread(ThreadId.make("thread:overtaken"), now);
    const waited = makeRun(thread.id, RunId.make("waited"), now, {
      ordinal: 2,
      status: "queued",
      startedAt: null,
      completedAt: null,
    });
    const newer = makeRun(thread.id, RunId.make("newer"), now, { ordinal: 3 });
    const created = (run: OrchestrationV2Run) => [
      runEvent(`run:${run.id}`, "run.created", run),
      messageUpdatedEvent(
        `message:${run.id}`,
        makeMessage(thread.id, run.userMessageId, now, { role: "user", runId: run.id }),
      ),
    ];
    yield* sink.write({ events: [threadCreatedEvent("thread", thread), ...created(waited)] });
    const waiter = yield* threads
      .waitForThread({
        threadId: thread.id,
        projectId: thread.projectId,
        runId: waited.id,
        untilDelegatedWorkSettled: true,
        timeoutMs: 15_000,
      })
      .pipe(Effect.forkChild);
    yield* TestClock.adjust(0);

    yield* sink.write({
      events: [
        ...created(newer),
        runEvent("waited-done", "run.updated", {
          ...waited,
          ordinal: 4,
          status: "completed",
          startedAt: now,
          completedAt: now,
        }),
      ],
    });

    const result = yield* Fiber.join(waiter).pipe(
      Effect.timeoutOption("5 seconds"),
      TestClock.withLive,
    );
    expect(Option.getOrNull(result)).toMatchObject({
      timedOut: false,
      resultRun: { id: waited.id },
    });
  }).pipe(Effect.provide(makeLayer())),
);

it.effect.each([{ read: true }, { read: false }])(
  "a restart holds a steer for resending only when its provider has no record of it ($read)",
  ({ read }) =>
    Effect.gen(function* () {
      const { sink, now, active, steer } = yield* promotedMessage;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const providerThread = makeProviderThread(
        active.threadId,
        ProviderThreadId.make("provider-thread:cut"),
        now,
      );
      yield* sink.write({
        commandId: CommandId.make("command:runtime-reconcile:cut"),
        events: [
          providerThreadUpdatedEvent("cut-provider-thread", providerThread),
          turnItemUpdatedEvent("cut-steer", {
            ...steer,
            providerThreadId: providerThread.id,
            providerTurnId: ProviderTurnId.make("turn:cut"),
          }),
          runEvent("cut", "run.updated", {
            ...active,
            providerThreadId: providerThread.id,
            status: "cancelled",
            completedAt: now,
          }),
        ],
      });

      yield* orchestrator.recoverThreadWork;

      const { runs, turnItems } = yield* orchestrator.getThreadProjection(active.threadId);
      expect(runs.filter((run) => run.queueHeld === true)).toHaveLength(read ? 0 : 1);
      expect(turnItems.find((item) => item.id === steer.id)).toMatchObject(
        read ? { runId: active.id, status: "completed" } : { inputIntent: "queued_turn" },
      );
    }).pipe(
      Effect.provide(
        makeLayer({
          adapters: [
            {
              ...makeStubAdapter(codexInstanceId),
              readSteers: ({ steers }) =>
                Effect.succeed(
                  read
                    ? steers.flatMap((steer) =>
                        steer.providerTurnId === "turn:cut" ? [steer.messageId] : [],
                      )
                    : [],
                ),
            },
          ],
        }),
      ),
    ),
);

it.effect("waitForThread settles once Stop discards the promoted message's unread steer", () =>
  Effect.gen(function* () {
    const { sink, now, active, steer, wait, sawUnread } = yield* promotedMessage;
    const waiter = yield* wait({ untilDelegatedWorkSettled: true });
    yield* sink.write({
      events: [
        runEvent("active-stopped", "run.updated", {
          ...active,
          status: "interrupted",
          completedAt: now,
        }),
      ],
    });
    yield* sawUnread;
    yield* sink.write({
      events: [
        turnItemUpdatedEvent("steer-discarded", {
          ...steer,
          status: "cancelled",
          completedAt: now,
        }),
      ],
    });
    const waited = yield* Fiber.join(waiter);
    expect(waited).toMatchObject({ timedOut: false, resultRun: { id: active.id } });
  }).pipe(Effect.provide(makeLayer())),
);

it.effect("waitForThread returns the result of the turn that answered a cut run's question", () =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const thread = makeThread(ThreadId.make("thread:cut-question"), now);
    const cut = makeRun(thread.id, RunId.make("cut"), now, {
      status: "cancelled",
      completedAt: now,
      outputSchema: { type: "object" },
    });
    const requestId = RuntimeRequestId.make("request:color");
    const nodeId = NodeId.make("node:color");
    yield* sink.write({
      events: [
        threadCreatedEvent("thread", thread),
        runEvent("cut", "run.created", cut),
        {
          id: EventId.make("question-node"),
          type: "node.updated",
          threadId: thread.id,
          runId: cut.id,
          nodeId,
          occurredAt: now,
          payload: {
            id: nodeId,
            threadId: thread.id,
            runId: cut.id,
            parentNodeId: null,
            rootNodeId: nodeId,
            kind: "user_input_request",
            status: "waiting",
            countsForRun: false,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            runtimeRequestId: requestId,
            checkpointScopeId: null,
            startedAt: now,
            completedAt: null,
          },
        },
        {
          id: EventId.make("question-request"),
          type: "runtime-request.updated",
          threadId: thread.id,
          nodeId,
          occurredAt: now,
          payload: {
            id: requestId,
            nodeId,
            providerTurnId: null,
            nativeRequestRef: null,
            kind: "user_input",
            status: "pending",
            responseCapability: { type: "message" },
            createdAt: now,
            resolvedAt: null,
          },
        },
        turnItemUpdatedEvent(
          "question",
          makeTurnItem(thread.id, TurnItemId.make("question"), now, {
            type: "user_input_request",
            runId: cut.id,
            nodeId,
            status: "waiting",
            completedAt: null,
            requestId,
            questions: [{ id: "color", header: "Color", question: "Which color?", options: [] }],
          }),
        ),
      ],
    });
    const wait = threads.waitForThread({
      threadId: thread.id,
      projectId: thread.projectId,
      runId: cut.id,
      timeoutMs: 15_000,
    });
    const unanswered = yield* wait.pipe(Effect.forkChild);
    yield* TestClock.adjust(15_000);
    expect(yield* Fiber.join(unanswered)).toMatchObject({ timedOut: true, run: { id: cut.id } });

    const waiter = yield* wait.pipe(Effect.forkChild);
    yield* TestClock.adjust(0);
    yield* orchestrator.dispatch({
      type: "runtime-request.respond",
      commandId: CommandId.make("answer"),
      threadId: thread.id,
      requestId,
      answers: { color: "Teal" },
    });
    const { runId } = yield* threads.submitRunOutput({
      threadId: thread.id,
      commandId: CommandId.make("submit"),
      json: '{"color":"Teal"}',
    });
    expect(runId).not.toBe(cut.id);
    const answer = (yield* orchestrator.getThreadProjection(thread.id)).runs.find(
      (run) => run.id === runId,
    )!;
    yield* sink.write({
      events: [
        runEvent("answer-done", "run.updated", {
          ...answer,
          status: "completed",
          startedAt: now,
          completedAt: now,
        }),
      ],
    });
    expect(yield* Fiber.join(waiter)).toMatchObject({
      timedOut: false,
      run: { id: runId, status: "completed", output: { value: { color: "Teal" } } },
    });
  }).pipe(Effect.provide(makeLayer())),
);

it.effect("waitForThread leaves a cut run when its answer was steered into another run", () =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const thread = makeThread(ThreadId.make("thread:steered-answer"), now);
    const outputSchema = { type: "object" };
    const cut = makeRun(thread.id, RunId.make("cut"), now, {
      status: "cancelled",
      completedAt: now,
      outputSchema,
    });
    const other = makeRun(thread.id, RunId.make("other"), now, {
      ordinal: 2,
      completedAt: now,
      outputSchema,
      output: { value: { count: 3 }, submittedAt: DateTime.formatIso(now) },
    });
    const requestId = RuntimeRequestId.make("request:color");
    yield* sink.write({
      events: [
        threadCreatedEvent("thread", thread),
        runEvent("cut", "run.created", cut),
        runEvent("other", "run.created", other),
        turnItemUpdatedEvent(
          "question",
          makeTurnItem(thread.id, TurnItemId.make("question"), now, {
            type: "user_input_request",
            runId: cut.id,
            requestId,
            questions: [{ id: "color", header: "Color", question: "Which color?", options: [] }],
          }),
        ),
        messageUpdatedEvent(
          "answer",
          makeMessage(thread.id, MessageId.make(`async-answer:${requestId}`), now, {
            role: "user",
            runId: other.id,
          }),
        ),
      ],
    });
    const waited = yield* threads.waitForThread({
      threadId: thread.id,
      projectId: thread.projectId,
      runId: cut.id,
      timeoutMs: 15_000,
    });
    expect(waited).toMatchObject({ timedOut: false, run: { id: cut.id, status: "cancelled" } });
  }).pipe(Effect.provide(makeLayer())),
);

// The first run awaits a command that a later message's run leaves open.
const awaitedCommandBeforeLaterRun = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const sink = yield* EventSink.EventSinkV2;
  const recovery = yield* ProviderRuntimeRecovery.ProviderRuntimeRecoveryService;
  const now = yield* DateTime.now;
  const thread = makeThread(ThreadId.make("thread:restart-wait"), now);
  const session = makeProviderSession(ProviderSessionId.make("session:restart-wait"), now);
  const providerThreadId = ProviderThreadId.make("provider-thread:restart-wait");
  const awaiting = makeRun(thread.id, RunId.make("awaiting"), now, { providerThreadId });
  const later = makeRun(thread.id, RunId.make("later"), now, { ordinal: 2, providerThreadId });
  yield* sink.write({
    events: [
      threadCreatedEvent("thread", thread),
      {
        id: EventId.make("session"),
        type: "provider-session.attached",
        threadId: thread.id,
        driver: session.driver,
        providerInstanceId: session.providerInstanceId,
        occurredAt: now,
        payload: session,
      },
      ...[awaiting, later].flatMap((run) => [
        runEvent(`run:${run.id}`, "run.created", run),
        messageUpdatedEvent(
          `message:${run.id}`,
          makeMessage(thread.id, run.userMessageId, now, { role: "user", runId: run.id }),
        ),
      ]),
      providerThreadUpdatedEvent(
        "roster",
        makeProviderThread(thread.id, providerThreadId, now, {
          providerSessionId: session.id,
          nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
          lastRunOrdinal: 2,
          pendingBackgroundTasks: [
            { taskId: "build", kind: "command", awaited: true, runId: awaiting.id },
          ],
        }),
      ),
    ],
  });
  return { threads, sink, recovery, now, thread, providerThreadId, awaiting, later };
});

it.effect(
  "waitForThread holds a run whose awaited command a restart cut after a later message",
  () =>
    Effect.gen(function* () {
      const { threads, sink, recovery, now, thread, providerThreadId, awaiting, later } =
        yield* awaitedCommandBeforeLaterRun;
      const wait = threads.waitForThread({
        threadId: thread.id,
        projectId: thread.projectId,
        runId: awaiting.id,
        untilDelegatedWorkSettled: true,
        timeoutMs: 15_000,
      });
      const waiter = yield* wait.pipe(Effect.forkChild);
      yield* TestClock.adjust(0);

      yield* recovery.reconcile("startup");
      yield* TestClock.adjust(15_000);

      // The restart continuation, still to run, restarts the command and gives the final reply.
      const waited = yield* Fiber.join(waiter);
      expect(waited.resultRun?.id).toBeUndefined();
      expect(waited.timedOut).toBe(true);

      const continuation = makeRun(thread.id, RunId.make("continuation"), now, {
        ordinal: 3,
        providerThreadId,
        restartContinuationOfRunId: later.id,
      });
      yield* sink.commitCommand({
        commandId: CommandId.make("continued"),
        threadId: thread.id,
        commandType: "message.dispatch",
        acceptedAt: now,
        events: [runEvent("run:continuation", "run.created", continuation)],
        effects: [],
        cancelUnsettledEffects: {
          effectTypes: ["provider-runtime.continue"],
          reason: "The continuation ran.",
        },
      });
      expect((yield* wait).resultRun?.id).toBe(continuation.id);

      // Claude reports each stopped shell after resuming. Those wakes have no report of their own.
      const wakes = ["wake-1", "wake-2"].map((id, index) =>
        makeRun(thread.id, RunId.make(id), now, { ordinal: 4 + index, providerThreadId }),
      );
      const reply = (run: typeof continuation, text: string) =>
        turnItemUpdatedEvent(
          `reply:${run.id}`,
          makeTurnItem(thread.id, TurnItemId.make(`reply:${run.id}`), now, {
            type: "assistant_message",
            messageId: MessageId.make(`answer:${run.id}`),
            runId: run.id,
            text,
            streaming: false,
          }),
        );
      yield* sink.write({
        events: [
          reply(continuation, "FINAL"),
          ...wakes.flatMap((wake) => [
            runEvent(`run:${wake.id}`, "run.created", wake),
            messageUpdatedEvent(
              `message:${wake.id}`,
              makeMessage(thread.id, wake.userMessageId, now, {
                role: "user",
                runId: wake.id,
                notification: {
                  source: { kind: "background_task" },
                  outcome: "updated",
                  summary: "Background activity updated",
                },
              }),
            ),
          ]),
        ],
      });
      const named = yield* wait;
      yield* sink.write({ events: wakes.map((wake) => reply(wake, "  ")) });
      const waitUnscoped = threads.waitForThread({
        threadId: thread.id,
        projectId: thread.projectId,
        untilDelegatedWorkSettled: true,
        timeoutMs: 1000,
      });
      const unscoped = yield* waitUnscoped;
      expect([named.resultRun?.id, unscoped.resultRun?.id]).toEqual([
        continuation.id,
        continuation.id,
      ]);

      // A question steered into the last wake went unanswered; FINAL is not its answer.
      yield* sink.write({
        events: [
          messageUpdatedEvent(
            "steer",
            makeMessage(thread.id, MessageId.make("steer"), now, {
              role: "user",
              runId: RunId.make("wake-2"),
            }),
          ),
        ],
      });
      expect((yield* waitUnscoped).resultRun?.id).toBe("wake-2");
    }).pipe(Effect.provide(makeLayer())),
);

it.effect(
  "waitForThread names the reporting run when a delegated completion wake says nothing",
  () =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const thread = makeThread(ThreadId.make("thread:silent-completion-wake"), now);
      const parent = makeRun(thread.id, RunId.make("parent"), now);
      const wake = makeRun(thread.id, RunId.make("wake"), now, { ordinal: 2 });
      yield* sink.write({
        events: [
          threadCreatedEvent("thread", thread),
          runEvent("run:parent", "run.created", parent),
          messageUpdatedEvent(
            "message:parent",
            makeMessage(thread.id, parent.userMessageId, now, { role: "user", runId: parent.id }),
          ),
          turnItemUpdatedEvent(
            "reply:parent",
            makeTurnItem(thread.id, TurnItemId.make("reply:parent"), now, {
              type: "assistant_message",
              messageId: MessageId.make("answer:parent"),
              runId: parent.id,
              text: "FINAL",
              streaming: false,
            }),
          ),
          runEvent("run:wake", "run.created", wake),
          messageUpdatedEvent(
            "message:wake",
            makeMessage(thread.id, wake.userMessageId, now, {
              role: "user",
              runId: wake.id,
              delegatedCompletion: {
                parentRunId: parent.id,
                generation: 1,
                taskIds: [NodeId.make("task")],
              },
            }),
          ),
        ],
      });
      const wait = (runId?: RunId) =>
        threads
          .waitForThread({
            threadId: thread.id,
            projectId: thread.projectId,
            ...(runId === undefined ? {} : { runId }),
            untilDelegatedWorkSettled: true,
            timeoutMs: 1000,
          })
          .pipe(Effect.map(({ resultRun }) => resultRun?.id));
      expect([yield* wait(parent.id), yield* wait()]).toEqual([parent.id, parent.id]);
    }).pipe(Effect.provide(makeLayer())),
);

it.effect(
  "waitForThread untilOutput returns the result a restart's rerun submitted after a later message",
  () =>
    Effect.gen(function* () {
      const { threads, sink, recovery, now, thread, providerThreadId, awaiting, later } =
        yield* awaitedCommandBeforeLaterRun;
      const outputSchema = { required: ["built"] };
      yield* sink.write({
        events: [runEvent("run:asked", "run.updated", { ...awaiting, outputSchema })],
      });
      yield* recovery.reconcile("startup");
      const continuation = makeRun(thread.id, RunId.make("continuation"), now, {
        ordinal: 3,
        providerThreadId,
        restartContinuationOfRunId: later.id,
        outputSchema,
        status: "running",
        completedAt: null,
      });
      yield* sink.commitCommand({
        commandId: CommandId.make("continued"),
        threadId: thread.id,
        commandType: "message.dispatch",
        acceptedAt: now,
        events: [runEvent("run:continuation", "run.created", continuation)],
        effects: [],
        cancelUnsettledEffects: {
          effectTypes: ["provider-runtime.continue"],
          reason: "The continuation ran.",
        },
      });

      const startWait = threads
        .waitForThread({
          threadId: thread.id,
          projectId: thread.projectId,
          runId: awaiting.id,
          untilOutput: true,
          timeoutMs: 1000,
        })
        .pipe(Effect.forkChild);
      // A workflow step reads an unfinished rerun as a stopped turn, so a timeout names the asked run.
      const early = yield* startWait;
      yield* TestClock.adjust(1000);
      expect(yield* Fiber.join(early)).toMatchObject({ timedOut: true, run: { id: awaiting.id } });

      const waiter = yield* startWait;
      yield* TestClock.adjust(0);
      yield* sink.write({
        events: [
          runEvent("run:continuation:done", "run.updated", {
            ...continuation,
            status: "completed",
            completedAt: now,
            output: { value: { built: true }, submittedAt: DateTime.formatIso(now) },
          }),
        ],
      });
      yield* TestClock.adjust(1000);
      const waited = yield* Fiber.join(waiter);
      expect({ timedOut: waited.timedOut, output: waited.run?.output?.value }).toEqual({
        timedOut: false,
        output: { built: true },
      });
    }).pipe(Effect.provide(makeLayer())),
);

it.effect(
  "waitForThread answers for a finished run while a restart reruns an earlier run's command",
  () =>
    Effect.gen(function* () {
      const { threads, sink, recovery, now, thread, providerThreadId, awaiting, later } =
        yield* awaitedCommandBeforeLaterRun;
      yield* recovery.reconcile("startup");
      yield* sink.commitCommand({
        commandId: CommandId.make("continued"),
        threadId: thread.id,
        commandType: "message.dispatch",
        acceptedAt: now,
        events: [
          runEvent(
            "run:continuation",
            "run.created",
            makeRun(thread.id, RunId.make("continuation"), now, {
              ordinal: 3,
              providerThreadId,
              restartContinuationOfRunId: later.id,
              status: "running",
              completedAt: null,
            }),
          ),
        ],
        effects: [],
        cancelUnsettledEffects: {
          effectTypes: ["provider-runtime.continue"],
          reason: "The continuation ran.",
        },
      });

      const waiter = yield* threads
        .waitForThread({
          threadId: thread.id,
          projectId: thread.projectId,
          runId: later.id,
          untilDelegatedWorkSettled: true,
          timeoutMs: 1000,
        })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust(1000);
      const waited = yield* Fiber.join(waiter);
      expect({ timedOut: waited.timedOut, resultRun: waited.resultRun?.id }).toEqual({
        timedOut: false,
        resultRun: later.id,
      });
      expect(runOutcome(waited.resultRun!)).toBe("completed");

      // The rerun command finishes and wakes the agent, which reports for the earlier run.
      const wake = makeRun(thread.id, RunId.make("wake"), now, { ordinal: 4, providerThreadId });
      yield* sink.write({
        events: [
          runEvent(
            "run:continuation:done",
            "run.updated",
            makeRun(thread.id, RunId.make("continuation"), now, {
              ordinal: 3,
              providerThreadId,
              restartContinuationOfRunId: later.id,
            }),
          ),
          runEvent("run:wake", "run.created", wake),
          messageUpdatedEvent(
            "message:wake",
            makeMessage(thread.id, wake.userMessageId, now, {
              role: "user",
              runId: wake.id,
              notification: {
                source: { kind: "command", commandCount: 1 },
                outcome: "completed",
                summary: "Build finished",
              },
            }),
          ),
        ],
      });
      const resultFor = (runId: RunId) =>
        threads
          .waitForThread({
            threadId: thread.id,
            projectId: thread.projectId,
            runId,
            untilDelegatedWorkSettled: true,
            timeoutMs: 1000,
          })
          .pipe(Effect.map(({ resultRun }) => resultRun?.id));
      expect([yield* resultFor(later.id), yield* resultFor(awaiting.id)]).toEqual([
        later.id,
        wake.id,
      ]);
    }).pipe(Effect.provide(makeLayer())),
);

it.effect.each([
  { step: "that ran the cut command stops the restart's run", target: "awaiting", stops: true },
  { step: "that had finished leaves the restart's run alone", target: "later", stops: false },
  {
    step: "that ran the cut command stops a continuation still to start",
    target: "awaiting",
    stops: true,
    pending: true,
  },
  {
    step: "that had finished leaves a continuation still to start alone",
    target: "later",
    stops: false,
    pending: true,
  },
])("interruptThread following a restart from a run $step", ({ target, stops, pending }) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    const threadId = ThreadId.make("thread:restart-interrupt");
    const projectId = ProjectId.make("project:restart-interrupt");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create"),
      threadId,
      projectId,
      title: "Restart interrupt",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    const { run: started, now } = yield* startRunningTurn(threadId);
    const providerThreadId = started.providerThreadId!;
    const awaiting = makeRun(threadId, RunId.make("awaiting"), now, {
      ordinal: 2,
      providerThreadId,
      rootNodeId: started.rootNodeId,
    });
    const later = makeRun(threadId, RunId.make("later"), now, {
      ordinal: 3,
      providerThreadId,
      rootNodeId: started.rootNodeId,
      restartCancelledBackgroundWork: [
        { kind: "shell", label: "build", awaited: true, runId: awaiting.id },
      ],
    });
    const continuation = {
      ...started,
      ordinal: 4,
      restartContinuationOfRunId: later.id,
    };
    yield* sink.writeWithEffects({
      events: [
        runEvent("awaiting", "run.created", awaiting),
        runEvent("later", "run.created", later),
        runEvent(
          "continuation",
          "run.updated",
          pending ? { ...started, status: "completed", completedAt: now } : continuation,
        ),
      ],
      effects: pending
        ? [
            {
              id: `effect:restart-continuation:${later.id}`,
              commandId: CommandId.make("continue"),
              threadId,
              request: { type: "provider-runtime.continue", sourceRunId: later.id },
            },
          ]
        : [],
    });

    const result = yield* threads.interruptThread({
      projectId,
      threadId,
      commandId: CommandId.make("cancel-step"),
      runId: RunId.make(target),
      followRestart: true,
    });

    expect(result).toMatchObject(
      stops
        ? { type: "interrupt_requested", run: { id: pending ? awaiting.id : continuation.id } }
        : { type: "already_terminal", run: { id: later.id } },
    );
    if (!stops) return;

    if (pending) {
      // The effect was already on its way when the cancel committed.
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("late-continuation"),
        threadId,
        messageId: MessageId.make("late-continuation"),
        text: "Restart the build",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "server",
        restartContinuationOfRunId: later.id,
      });
      const { runs, turnItems } = yield* threads.getThreadRecords(threadId, ["runs", "turnItems"]);
      expect(runs.some((run) => run.restartContinuationOfRunId === later.id)).toBe(false);
      expect(
        turnItems.flatMap((item) => (item.type === "run_interrupt_request" ? [item.runId] : [])),
      ).toEqual([awaiting.id]);
      return;
    }
    yield* sink.write({
      events: [
        runEvent("stopped", "run.updated", {
          ...continuation,
          status: "interrupted",
          completedAt: now,
        }),
      ],
    });
    // The other step's turn keeps its own ending.
    const waited = yield* threads.waitForThread({
      projectId,
      threadId,
      runId: later.id,
      timeoutMs: 1,
    });
    expect(waited.run).toMatchObject({ id: later.id, status: "completed" });
  }).pipe(Effect.provide(makeLayer())),
);

function delegatedTaskEvents(
  threadId: ThreadId,
  runId: RunId,
  providerThreadId: ProviderThreadId,
  now: DateTime.Utc,
): ReadonlyArray<OrchestrationV2DomainEvent> {
  const rootNodeId = NodeId.make(`root:${runId}`);
  const subagentId = NodeId.make(`task:${runId}`);
  const providerTurnId = ProviderTurnId.make(`turn:${runId}`);
  const task = {
    origin: "app_owned",
    driver,
    providerInstanceId: codexInstanceId,
    childThreadId: ThreadId.make("thread:task"),
    prompt: "Do the work",
    title: "Worker",
    model: null,
    result: null,
    status: "running",
  } as const;
  return [
    nodeUpdatedEvent("node:root", makeNode(threadId, rootNodeId, now, { runId })),
    nodeUpdatedEvent(
      "node:task",
      makeNode(threadId, subagentId, now, {
        runId,
        kind: "subagent",
        parentNodeId: rootNodeId,
        rootNodeId,
      }),
    ),
    {
      id: EventId.make("provider-turn"),
      type: "provider-turn.updated",
      threadId,
      runId,
      occurredAt: now,
      payload: {
        id: providerTurnId,
        providerThreadId,
        nodeId: rootNodeId,
        runAttemptId: null,
        nativeTurnRef: null,
        ordinal: 1,
        status: "completed",
        startedAt: now,
        completedAt: now,
      },
    },
    {
      id: EventId.make("task"),
      type: "subagent.updated",
      threadId,
      runId,
      nodeId: subagentId,
      occurredAt: now,
      payload: {
        ...task,
        id: subagentId,
        threadId,
        runId,
        parentNodeId: rootNodeId,
        providerThreadId: null,
        createdBy: "agent",
        nativeTaskRef: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      },
    },
    turnItemUpdatedEvent(
      "task-item",
      makeTurnItem(threadId, TurnItemId.make("task-item"), now, {
        ...task,
        type: "subagent",
        subagentId,
        runId,
        nodeId: subagentId,
        providerThreadId,
        providerTurnId,
      }),
    ),
  ];
}

const seedRuns = Effect.fnUntraced(function* (
  name: string,
  runs: ReadonlyArray<Partial<OrchestrationV2Run> & { readonly name: string }>,
  options: {
    readonly continues?: string;
    readonly writtenBy?: "user" | "agent";
    /** The run whose delegated task is still running. */
    readonly delegatedBy?: string;
  } = {},
) {
  const sink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  const thread = makeThread(ThreadId.make(`thread:${name}`), now);
  const providerThreadId = ProviderThreadId.make(`provider-thread:${name}`);
  const seeded = runs.map(({ name: runName, ...overrides }, index) =>
    makeRun(thread.id, RunId.make(runName), now, {
      ordinal: index + 1,
      providerThreadId,
      rootNodeId: NodeId.make(`root:${runName}`),
      ...overrides,
    }),
  );
  yield* sink.writeWithEffects({
    events: [
      threadCreatedEvent("thread", thread),
      providerThreadUpdatedEvent(
        "provider-thread",
        makeProviderThread(thread.id, providerThreadId, now),
      ),
      ...seeded.flatMap((run) => [
        runEvent(`run:${run.id}`, "run.created", run),
        messageUpdatedEvent(
          `message:${run.id}`,
          makeMessage(thread.id, run.userMessageId, now, {
            role: "user",
            runId: run.id,
            createdBy: options.writtenBy ?? "user",
          }),
        ),
      ]),
      ...(options.delegatedBy === undefined
        ? []
        : delegatedTaskEvents(thread.id, RunId.make(options.delegatedBy), providerThreadId, now)),
    ],
    effects:
      options.continues === undefined
        ? []
        : [
            {
              id: `effect:restart-continuation:${options.continues}`,
              commandId: CommandId.make("restart"),
              threadId: thread.id,
              request: {
                type: "provider-runtime.continue",
                sourceRunId: RunId.make(options.continues),
              },
            },
          ],
  });
  return thread;
});

const runsAndStops = Effect.fnUntraced(function* (threadId: ThreadId) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const { runs, turnItems } = yield* orchestrator.getThreadProjection(threadId);
  return {
    runs: runs.map((run) => (run.queueHeld === true ? `${run.status}:held` : run.status)),
    stopped: turnItems.flatMap((item) =>
      item.type === "run_interrupt_request" ? [item.runId] : [],
    ),
  };
});

it.effect.each([
  { writtenBy: "user", after: "queued" },
  { writtenBy: "agent", after: "cancelled" },
] as const)(
  "interruptThread naming a message the $writtenBy queued leaves it $after",
  ({ writtenBy, after }) =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const thread = yield* seedRuns("named-queued", [{ name: "queued", status: "queued" }], {
        writtenBy,
      });
      const refused = yield* threads
        .interruptThread({
          projectId: thread.projectId,
          commandId: CommandId.make("interrupt"),
          threadId: thread.id,
          runId: RunId.make("queued"),
        })
        .pipe(
          Effect.as(undefined),
          Effect.catch((error) => Effect.succeed(error._tag)),
        );
      expect(refused).toBe(
        writtenBy === "user" ? "ThreadManagementThreadNotInterruptibleError" : undefined,
      );
      expect((yield* runsAndStops(thread.id)).runs).toEqual([after]);
    }).pipe(Effect.provide(makeLayer())),
);

it.effect("interruptThread on a run a restart cut ends its continuation and nothing else", () =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const thread = yield* seedRuns(
      "interrupt-cut",
      [
        { name: "cut", status: "cancelled" },
        { name: "queued", status: "queued" },
      ],
      { continues: "cut" },
    );
    const interrupted = yield* threads.interruptThread({
      projectId: thread.projectId,
      commandId: CommandId.make("interrupt"),
      threadId: thread.id,
      runId: RunId.make("cut"),
    });
    expect(interrupted).toMatchObject({ type: "already_terminal", run: { status: "cancelled" } });
    expect(yield* runsAndStops(thread.id)).toEqual({
      runs: ["cancelled", "queued"],
      stopped: ["cut"],
    });
  }).pipe(Effect.provide(makeLayer())),
);

it.effect("interruptThread naming no run stops the continuation of a cut turn", () =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const thread = yield* seedRuns(
      "interrupt-cut-unnamed",
      [
        { name: "cut", status: "cancelled" },
        { name: "queued", status: "queued" },
      ],
      { continues: "cut" },
    );
    const interrupted = yield* threads.interruptThread({
      projectId: thread.projectId,
      commandId: CommandId.make("interrupt"),
      threadId: thread.id,
    });
    expect(interrupted).toMatchObject({ type: "interrupt_requested", run: { id: "cut" } });
    expect((yield* runsAndStops(thread.id)).stopped).toEqual(["cut"]);
  }).pipe(Effect.provide(makeLayer())),
);

it.effect.each([
  { command: "Stop", queue: "queued:held", tasks: "no tasks" },
  { command: "Stop", queue: "queued:held", tasks: "a running task" },
  { command: "interruptThread", queue: "queued", tasks: "no tasks" },
])("$command naming a cut run with $tasks cancels its continuation", ({ command, queue, tasks }) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const thread = yield* seedRuns(
      "cut-continuation-queued",
      [
        { name: "cut", status: "cancelled" },
        {
          name: "continuation",
          status: "queued",
          restartContinuationOfRunId: RunId.make("cut"),
        },
        { name: "queued", status: "queued" },
      ],
      tasks === "a running task" ? { delegatedBy: "cut" } : {},
    );
    const target = {
      commandId: CommandId.make("stop"),
      threadId: thread.id,
      runId: RunId.make("cut"),
    };
    yield* command === "Stop"
      ? orchestrator.dispatch({ type: "run.interrupt", ...target, holdQueue: true })
      : threads.interruptThread({ projectId: thread.projectId, ...target });
    expect((yield* runsAndStops(thread.id)).runs).toEqual(["cancelled", "cancelled", queue]);
  }).pipe(Effect.provide(makeLayer())),
);

it.effect("interruptThread leaves alone a run that already continues the named one", () =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const thread = yield* seedRuns("cut-continuation-running", [
      { name: "cut", status: "cancelled" },
      {
        name: "continuation",
        status: "running",
        restartContinuationOfRunId: RunId.make("cut"),
      },
    ]);
    const interrupted = yield* threads.interruptThread({
      projectId: thread.projectId,
      commandId: CommandId.make("interrupt"),
      threadId: thread.id,
      runId: RunId.make("cut"),
    });
    expect(interrupted).toMatchObject({ type: "already_terminal", run: { status: "cancelled" } });
    expect(yield* runsAndStops(thread.id)).toEqual({ runs: ["cancelled", "running"], stopped: [] });
  }).pipe(Effect.provide(makeLayer())),
);

// Every run here has ended; `older` sits below the child's newest run.
it.effect.each([
  { label: "leaves a finished child alone", stopped: false },
  {
    label: "stops a child whose older run still owes a wake",
    older: {
      delegatedCompletion: {
        disposition: "open",
        nextGeneration: 2,
        delivery: { generation: 1, messageId: MessageId.make("wake"), taskIds: [] },
      },
    },
    stopped: true,
  },
  { label: "stops a child whose older run left work open", openItem: true, stopped: true },
  {
    label: "ignores open work of a rolled-back run",
    older: { status: "rolled_back" },
    openItem: true,
    stopped: false,
  },
  {
    label: "leaves what a moved thread's finished children do now alone",
    moved: true,
    openItem: true,
    stopped: false,
  },
] satisfies ReadonlyArray<{
  label: string;
  moved?: boolean;
  older?: Partial<OrchestrationV2Run>;
  openItem?: boolean;
  stopped: boolean;
}>)("stopDelegatedTasks $label without reading its finished runs", (scenario) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const sink = yield* EventSink.EventSinkV2;
    const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const now = yield* DateTime.now;
    const box = EnvironmentId.make("environment-box");
    const moved = "moved" in scenario;
    const parent = {
      ...makeThread(ThreadId.make("thread:stop-parent"), now),
      ...(moved
        ? {
            handoff: {
              state: "departed" as const,
              handoffId: "handoff:stop-parent",
              environmentId: box,
              label: "Box",
              threadId: ThreadId.make("thread:parent-on-box"),
            },
          }
        : {}),
    };
    const child = makeThread(ThreadId.make("thread:stop-child"), now);
    const parentRun = makeRun(parent.id, RunId.make("parent-run"), now);
    const older = makeRun(child.id, RunId.make("older"), now, {
      ordinal: 2,
      completedAt: now,
      ...("older" in scenario ? scenario.older : {}),
    });
    const newest = makeRun(child.id, RunId.make("newest"), now, { ordinal: 3 });
    yield* sink.write({
      events: [
        threadCreatedEvent("parent", parent),
        threadCreatedEvent("child", child),
        runEvent("parent-run", "run.created", parentRun),
        ...[
          { id: "task", childThreadId: child.id },
          {
            id: "remote-task",
            childThreadId: null,
            remoteChild: {
              environmentId: box,
              threadId: ThreadId.make("thread:child-on-box"),
              label: "Box",
              stoppedThere: true,
            },
          },
        ].map(({ id, ...child }) => ({
          id: EventId.make(id),
          type: "subagent.updated" as const,
          threadId: parent.id,
          runId: parentRun.id,
          occurredAt: now,
          payload: {
            id: NodeId.make(id),
            threadId: parent.id,
            runId: parentRun.id,
            parentNodeId: NodeId.make("parent-node"),
            origin: "app_owned" as const,
            createdBy: "agent" as const,
            driver,
            providerInstanceId: codexInstanceId,
            providerThreadId: null,
            ...child,
            nativeTaskRef: null,
            prompt: "Do child work",
            title: null,
            model: null,
            status: "completed" as const,
            result: "Done",
            startedAt: now,
            completedAt: now,
            updatedAt: now,
          },
        })),
        runEvent("older", "run.created", older),
        runEvent("newest", "run.created", newest),
        ...("openItem" in scenario
          ? [
              turnItemUpdatedEvent(
                "open-item",
                makeDynamicToolItem(child.id, TurnItemId.make("open-item"), now, {
                  runId: older.id,
                  status: "running",
                }),
              ),
            ]
          : []),
      ],
    });
    // Reading this run fails.
    yield* sql`INSERT INTO orchestration_v2_projection_runs
      (run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json)
      VALUES ('obsolete-run', ${child.id}, 1, 'codex', 'completed', '1969-01-01T00:00:00.000Z',
        '1969-01-01T00:00:00.000Z', '{"obsolete":true}')`;

    yield* threads.stopDelegatedTasks({
      threadId: parent.id,
      commandId: CommandId.make("stop-parent"),
    });
    const receipt = yield* receipts.getByCommandId(CommandId.make(`stop-parent:stop:${child.id}`));
    expect(Option.isSome(receipt)).toBe(scenario.stopped);
    // A finished task there may have been given more work, which stopping this thread also stops.
    const { subagents } = yield* threads.getThreadRecords(parent.id, ["subagents"]);
    const remote = subagents.find((task) => task.remoteChild !== undefined)?.remoteChild;
    expect(remote?.stoppedThere).toBe(moved);
  }).pipe(Effect.provide(makeLayer())),
);

it.effect("stopDelegatedTasks reads no finished child on its own", () =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const sink = yield* EventSink.EventSinkV2;
    const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
    const now = yield* DateTime.now;
    const stopFamily = Effect.fnUntraced(function* (finished: number) {
      const parentId = ThreadId.make(`thread:stop-${finished}`);
      // Its own records look finished, but the parent's task is still running.
      const busyId = ThreadId.make(`${parentId}:busy`);
      const childIds = [
        ...Array.from({ length: finished }, (_, index) => ThreadId.make(`${parentId}:${index}`)),
        busyId,
      ];
      yield* sink.write({
        events: [
          threadCreatedEvent(parentId, makeThread(parentId, now)),
          ...childIds.flatMap((childId) => [
            threadCreatedEvent(`created:${childId}`, makeThread(childId, now)),
            runEvent(`run:${childId}`, "run.created", makeRun(childId, RunId.make(childId), now)),
            {
              id: EventId.make(`task:${childId}`),
              type: "subagent.updated" as const,
              threadId: parentId,
              occurredAt: now,
              payload: {
                id: NodeId.make(`task:${childId}`),
                threadId: parentId,
                runId: null,
                parentNodeId: NodeId.make("parent-node"),
                origin: "app_owned" as const,
                createdBy: "agent" as const,
                driver,
                providerInstanceId: codexInstanceId,
                providerThreadId: null,
                childThreadId: childId,
                nativeTaskRef: null,
                prompt: "Do child work",
                title: null,
                model: null,
                status: childId === busyId ? ("running" as const) : ("completed" as const),
                result: childId === busyId ? null : "Done",
                startedAt: now,
                completedAt: childId === busyId ? null : now,
                updatedAt: now,
              },
            },
          ]),
        ],
      });
      let queries = 0;
      const tracer = Tracer.make({
        span(options) {
          if (options.name === "sqlite") queries += 1;
          return new Tracer.NativeSpan(options);
        },
      });
      const commandId = CommandId.make(parentId);
      yield* threads
        .stopDelegatedTasks({ threadId: parentId, commandId })
        .pipe(Effect.withTracer(tracer));
      const stopped = yield* receipts.getByCommandId(CommandId.make(`${commandId}:stop:${busyId}`));
      expect(Option.isSome(stopped)).toBe(true);
      return queries;
    });
    const one = yield* stopFamily(1);
    expect(one).toBeGreaterThan(0);
    expect(yield* stopFamily(20)).toBe(one);
  }).pipe(Effect.provide(makeLayer())),
);

const stopHistoryId = ThreadId.make("thread:stop-remote-history");
const finishedRemoteChild = {
  environmentId: EnvironmentId.make("environment:box"),
  threadId: ThreadId.make("thread:there"),
  label: "Box",
  stoppedThere: true,
};
const delegatedTaskEvent = (
  id: string,
  now: DateTime.Utc,
  fields: Partial<OrchestrationV2Subagent>,
) => ({
  id: EventId.make(`task:${id}:${fields.status ?? "completed"}`),
  type: "subagent.updated" as const,
  threadId: stopHistoryId,
  occurredAt: now,
  payload: {
    id: NodeId.make(id),
    threadId: stopHistoryId,
    runId: null,
    parentNodeId: NodeId.make("parent-node"),
    origin: "app_owned" as const,
    createdBy: "agent" as const,
    driver,
    providerInstanceId: codexInstanceId,
    providerThreadId: null,
    childThreadId: null,
    nativeTaskRef: null,
    prompt: "Do child work",
    title: null,
    model: null,
    status: "completed" as const,
    result: "Done",
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    ...fields,
  },
});

it.effect("stopDelegatedTasks stops running work before finished remote tasks at any depth", () =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const childId = ThreadId.make(`${stopHistoryId}:child`);
    const nestedId = ThreadId.make(`${stopHistoryId}:nested`);
    const nestedTask = delegatedTaskEvent("nested-remote", now, {
      threadId: nestedId,
      remoteChild: finishedRemoteChild,
    });
    yield* sink.write({
      events: [
        threadCreatedEvent("parent", makeThread(stopHistoryId, now)),
        threadCreatedEvent("child", makeThread(childId, now)),
        runEvent("child-run", "run.created", makeRun(childId, RunId.make("child-run"), now)),
        delegatedTaskEvent("remote-old", now, { remoteChild: finishedRemoteChild }),
        delegatedTaskEvent("remote-new", now, {
          remoteChild: finishedRemoteChild,
          startedAt: DateTime.add(now, { seconds: 1 }),
        }),
        // Walked before the running tasks, with a finished remote task of its own.
        threadCreatedEvent("nested", makeThread(nestedId, now)),
        { ...nestedTask, threadId: nestedId },
        delegatedTaskEvent("nested", now, {
          childThreadId: nestedId,
          status: "running",
          result: null,
          startedAt: DateTime.add(now, { seconds: 1 }),
          completedAt: null,
        }),
        delegatedTaskEvent("running", now, {
          childThreadId: childId,
          status: "running",
          result: null,
          startedAt: DateTime.add(now, { seconds: 2 }),
          completedAt: null,
        }),
        delegatedTaskEvent("remote-running", now, {
          remoteChild: { ...finishedRemoteChild, stoppedThere: undefined },
          status: "running",
          result: null,
          startedAt: DateTime.add(now, { seconds: 3 }),
          completedAt: null,
        }),
      ],
    });
    const sent: Array<unknown> = [];
    yield* threads.stopDelegatedTasks({
      threadId: stopHistoryId,
      commandId: CommandId.make("stop"),
      remoteDispatch: (command) =>
        Effect.gen(function* () {
          const childStop = yield* receipts.getByCommandId(CommandId.make(`stop:stop:${childId}`));
          const nestedStop = yield* receipts.getByCommandId(
            CommandId.make(`stop:stop:nested-remote`),
          );
          sent.push({
            command,
            childStopped: Option.isSome(childStop),
            nestedRemoteStopped: Option.isSome(nestedStop),
          });
          return yield* orchestrator.dispatch(command);
        }).pipe(Effect.orDie),
    });
    expect(sent).toMatchObject([
      {
        command: { type: "delegated_task.remote.complete", taskId: "remote-running" },
        childStopped: true,
        nestedRemoteStopped: false,
      },
      {
        command: { type: "delegated_task.remote.stop", taskId: "remote-old" },
        childStopped: true,
      },
      {
        command: { type: "delegated_task.remote.stop", taskId: "remote-new" },
        childStopped: true,
      },
    ]);
    const nested = yield* threads.getThreadRecords(nestedId, ["subagents"]);
    expect(nested.subagents[0]?.remoteChild?.stoppedThere).toBe(false);
  }).pipe(Effect.provide(makeLayer())),
);

it.effect(
  "a stopDelegatedTasks retried after its events are pruned stops no remote task again",
  () =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sink = yield* EventSink.EventSinkV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const startedAt = DateTime.add(now, { seconds: 1 });
      yield* sink.write({
        events: [
          threadCreatedEvent("parent", makeThread(stopHistoryId, now)),
          delegatedTaskEvent("finished", now, { remoteChild: finishedRemoteChild }),
          delegatedTaskEvent("finishing", now, {
            remoteChild: { ...finishedRemoteChild, stoppedThere: undefined },
            status: "running",
            result: null,
            startedAt,
            completedAt: null,
          }),
        ],
      });
      const stop = { threadId: stopHistoryId, commandId: CommandId.make("stop") };
      yield* threads.stopDelegatedTasks({
        ...stop,
        remoteDispatch: (command) =>
          Effect.gen(function* () {
            // Its result lands after Stop read it as running.
            if (command.type === "delegated_task.remote.complete") {
              yield* sink
                .write({
                  events: [
                    delegatedTaskEvent("finishing", now, {
                      remoteChild: finishedRemoteChild,
                      startedAt,
                    }),
                  ],
                })
                .pipe(Effect.orDie);
            }
            return yield* orchestrator.dispatch(command);
          }),
      });
      yield* sql`DELETE FROM orchestration_events`;

      yield* threads.stopDelegatedTasks(stop);
      const { subagents } = yield* threads.getThreadRecords(stopHistoryId, ["subagents"]);
      expect(subagents.map((task) => [task.id, task.remoteChild?.stopCount])).toEqual([
        ["finished", 1],
        ["finishing", 1],
      ]);
    }).pipe(Effect.provide(makeLayer())),
);

it.effect.each(["active read", "dispatch"] as const)(
  "interruptThread reports a named run that finishes before %s",
  (phase) =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("thread:interrupt-race");
      const projectId = ProjectId.make("project:interrupt-race");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId,
        title: "Interrupt race",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      const { run, now } = yield* startRunningTurn(threadId);
      const turn = (yield* orchestrator.getThreadProjection(threadId)).providerTurns[0]!;
      const finish = sink.write({
        events: [
          {
            id: EventId.make("turn-completed"),
            type: "provider-turn.updated",
            threadId,
            runId: run.id,
            occurredAt: now,
            payload: { ...turn, status: "completed", completedAt: now },
          },
          runEvent("run-completed", "run.updated", {
            ...run,
            status: "completed",
            completedAt: now,
          }),
        ],
      });
      const dispatch = orchestrator.dispatch;
      const read = orchestrator.getThreadRecords;
      const finishFirst =
        phase === "active read"
          ? vi
              .spyOn(orchestrator, "getThreadRecords")
              .mockImplementationOnce((...args) =>
                read(...args).pipe(Effect.tap(() => finish.pipe(Effect.orDie))),
              )
          : vi
              .spyOn(orchestrator, "dispatch")
              .mockImplementation((command) =>
                finish.pipe(Effect.orDie, Effect.andThen(dispatch(command))),
              );
      yield* Effect.addFinalizer(() => Effect.sync(() => finishFirst.mockRestore()));

      const result = yield* threads.interruptThread({
        projectId,
        threadId,
        commandId: CommandId.make("interrupt"),
        runId: run.id,
      });

      expect(result).toMatchObject({
        type: "already_terminal",
        run: { id: run.id, status: "completed" },
      });
    }).pipe(Effect.provide(makeLayer())),
);

it.effect("a background wait does not read the provider threads of the thread's subagents", () => {
  const providerSessionId = ProviderSessionId.make("session:coordinator");
  return Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const sink = yield* EventSink.EventSinkV2;
    const sql = yield* SqlClient.SqlClient;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:coordinator");
    const providerThread = makeProviderThread(
      threadId,
      ProviderThreadId.make("provider-thread:coordinator"),
      now,
      { providerSessionId },
    );
    const childThreadId = ThreadId.make("thread:finished-child");
    const childProviderThread = makeProviderThread(
      childThreadId,
      ProviderThreadId.make("provider-thread:finished-child"),
      now,
    );
    yield* sink.write({
      events: [
        threadCreatedEvent(
          "coordinator",
          makeThread(threadId, now, { activeProviderThreadId: providerThread.id }),
        ),
        providerThreadUpdatedEvent("coordinator-provider-thread", providerThread),
        threadCreatedEvent("child", makeThread(childThreadId, now)),
        providerThreadUpdatedEvent("child-provider-thread", childProviderThread),
        {
          id: EventId.make("task"),
          type: "subagent.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: NodeId.make("task"),
            threadId,
            runId: null,
            parentNodeId: NodeId.make("parent-node"),
            origin: "app_owned",
            createdBy: "agent",
            driver,
            providerInstanceId: codexInstanceId,
            providerThreadId: childProviderThread.id,
            childThreadId,
            nativeTaskRef: null,
            prompt: "Do child work",
            title: null,
            model: null,
            status: "completed",
            result: "Done",
            startedAt: now,
            completedAt: now,
            updatedAt: now,
          },
        },
      ],
    });
    yield* sessions.open({
      threadId,
      providerSessionId,
      modelSelection,
      runtimePolicy: {
        cwd: process.cwd(),
        runtimeMode: "full-access",
        interactionMode: "default",
      },
    });

    // Reading this provider thread fails.
    yield* sql`UPDATE orchestration_v2_projection_provider_threads
      SET payload_json = '{"obsolete":true}' WHERE provider_thread_id = ${childProviderThread.id}`;

    const wait = (taskIds: ReadonlyArray<string>, awaited = true) =>
      threads.awaitBackgroundTasks({ threadId, taskIds, awaited });
    expect(yield* wait(["build"])).toEqual({ matched: ["build"], finished: [], unmatched: [] });
    expect(yield* wait(["done", "missing"])).toEqual({
      matched: [],
      finished: ["done"],
      unmatched: ["missing"],
    });
    expect(yield* wait(["build", "done", "missing"], false)).toEqual({
      matched: ["build"],
      finished: ["done"],
      unmatched: ["missing"],
    });
    expect((yield* wait(["missing"]).pipe(Effect.flip)).reason).toBe("unmatched");
    // The warning that the subagent must not end its turn outweighs a finished id.
    expect(yield* wait(["orphan", "done"]).pipe(Effect.flip)).toMatchObject({
      reason: "unmatched",
      unmatchedKind: "foreground_subagent",
    });
    // So does a running task that nothing holds: it is not unknown, and it will not wake anyone.
    expect(yield* wait(["stuck", "done"]).pipe(Effect.flip)).toMatchObject({
      reason: "unmatched",
      unmatchedKind: "not_held",
    });
  }).pipe(
    Effect.scoped,
    Effect.provide(
      makeLayer({
        adapters: [
          {
            ...makeStubAdapter(codexInstanceId),
            openSession: () =>
              Effect.map(
                DateTime.now,
                (now) =>
                  ({
                    instanceId: codexInstanceId,
                    driver,
                    providerSessionId,
                    providerSession: makeProviderSession(providerSessionId, now),
                    events: Stream.never,
                    awaitBackgroundTasks: ({
                      taskIds,
                    }: {
                      readonly taskIds: ReadonlyArray<string>;
                    }) =>
                      Effect.succeed({
                        matched: taskIds.filter((taskId) => taskId === "build"),
                        finished: taskIds.filter((taskId) => taskId === "done"),
                        ...(taskIds.includes("orphan")
                          ? { unmatchedKind: "foreground_subagent" as const }
                          : {}),
                        ...(taskIds.includes("stuck")
                          ? { unmatchedKind: "not_held" as const }
                          : {}),
                      }),
                  }) as unknown as ProviderAdapter.ProviderAdapterSessionRuntime,
              ),
          },
        ],
      }),
    ),
  );
});

it.effect("forceStopThread refuses once a newer run has started without killing anything", () => {
  const projectId = ProjectId.make("project:thread-management:force-stop");
  const threadId = ThreadId.make("thread:thread-management:force-stop");
  let killed = false;
  const layer = makeLayer({
    agentScope: Layer.succeed(AgentScope, {
      ...AgentScope.defaultValue(),
      kill: () => Effect.sync(() => (killed = true)),
    }),
  });

  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const now = yield* DateTime.now;

    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("force-stop:create"),
      threadId,
      projectId,
      title: "Force stop",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("force-stop:run1"),
      threadId,
      messageId: MessageId.make("force-stop:run1"),
      text: "First run",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const run1 = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("force-stop:run1-done"),
          type: "run.updated",
          threadId,
          runId: run1.id,
          occurredAt: now,
          payload: { ...run1, status: "completed", completedAt: now },
        },
      ],
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("force-stop:run2"),
      threadId,
      messageId: MessageId.make("force-stop:run2"),
      text: "Newer run",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });

    const error = yield* Effect.flip(threads.forceStopThread({ threadId, runId: run1.id }));
    expect(error.reason).toBe("superseded");
    expect(killed).toBe(false);
  }).pipe(Effect.provide(layer));
});

it.effect("forceStopThread holds the checkpoint only while it still has an agent to end", () => {
  const threadId = ThreadId.make("thread:force-stop-write-failure");
  const providerSessionId = ProviderSessionId.make("provider-session:force-stop-write-failure");
  const closing = Deferred.makeUnsafe<void>();
  const mayClose = Deferred.makeUnsafe<void>();
  let kills = 0;
  const layer = makeLayer({
    adapters: [
      {
        ...makeStubAdapter(codexInstanceId),
        openSession: Effect.fnUntraced(function* () {
          yield* Effect.addFinalizer(() =>
            Deferred.succeed(closing, undefined).pipe(Effect.andThen(Deferred.await(mayClose))),
          );
          return {
            instanceId: codexInstanceId,
            driver,
            providerSessionId,
            // Only an agent that serves this thread alone is ever killed.
            providerSession: makeProviderSession(providerSessionId, yield* DateTime.now, {
              capabilities: {
                ...CodexProviderCapabilities,
                sessions: {
                  ...CodexProviderCapabilities.sessions,
                  supportsMultipleProviderThreadsPerSession: false,
                },
              },
            }),
            events: Stream.never,
          } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime;
        }),
      },
    ],
    agentScope: Layer.succeed(AgentScope, {
      ...AgentScope.defaultValue(),
      // Once killed, the agent has no scope left to kill.
      kill: () => Effect.sync(() => ++kills === 1),
    }),
  });
  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const sql = yield* SqlClient.SqlClient;
    const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${threadId}:create`),
      threadId,
      projectId: ProjectId.make("project:force-stop-write-failure"),
      title: "Force stop",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    const { run, now } = yield* startRunningTurn(threadId);
    const { attempts, providerTurns } = yield* orchestrator.getThreadProjection(threadId);
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`${threadId}:attempt-running`),
          type: "run-attempt.updated",
          threadId,
          runId: run.id,
          occurredAt: now,
          payload: { ...attempts[0]!, status: "running", startedAt: now },
        },
        providerThreadUpdatedEvent(
          `${threadId}:provider-thread`,
          makeProviderThread(threadId, providerTurns[0]!.providerThreadId, now, {
            driver,
            providerInstanceId: codexInstanceId,
            providerSessionId,
          }),
        ),
      ],
    });
    yield* sessions
      .open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy: {
          cwd: process.cwd(),
          runtimeMode: "full-access",
          interactionMode: "default",
        },
      })
      .pipe(Effect.scoped);
    const status = orchestrator
      .getThreadProjection(threadId)
      .pipe(Effect.map(({ runs }) => runs.find((candidate) => candidate.id === run.id)?.status));

    yield* sql`CREATE TRIGGER refuse_events BEFORE INSERT ON orchestration_events
      BEGIN SELECT RAISE(ABORT, 'refused by the test'); END`;
    yield* Effect.flip(threads.forceStopThread({ threadId }));
    expect(kills).toBe(0);
    expect(yield* status).toBe("running");
    // The test clock stands still, so a checkpoint that still had to wait would never go on.
    yield* threadCommands.awaitAgentEnd(threadId);

    yield* sql`DROP TRIGGER refuse_events`;
    const request = yield* Effect.forkChild(threads.forceStopThread({ threadId }));
    yield* Deferred.await(closing);
    // The kill ended the agent, whatever its session still does.
    yield* threadCommands.awaitAgentEnd(threadId);
    expect(kills).toBe(1);

    // This one finds the session no longer live, and nothing to kill, while its release is under way.
    yield* TestClock.adjust("1 millis");
    expect((yield* threads.forceStopThread({ threadId })).outcome).toBe("released");
    const checkpoint = yield* Effect.forkChild(threadCommands.awaitAgentEnd(threadId));
    for (let turn = 0; turn < 200; turn += 1) yield* Effect.yieldNow;
    expect(checkpoint.pollUnsafe()).toBeUndefined();

    yield* Deferred.succeed(mayClose, undefined);
    yield* Fiber.join(checkpoint);
    expect((yield* Fiber.join(request)).outcome).toBe("killed");
    expect(yield* status).toBe("interrupted");
  }).pipe(Effect.provide(layer));
});

it.effect("forceStopThread is recorded as a Stop, and the settle after another Stop is not", () => {
  const threadId = ThreadId.make("thread:force-stop-recorded");
  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${threadId}:create`),
      threadId,
      projectId: ProjectId.make("project:force-stop-recorded"),
      title: "Force stop",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    const { run, now } = yield* startRunningTurn(threadId);
    const { providerTurns } = yield* orchestrator.getThreadProjection(threadId);
    const { id: providerTurnId, providerThreadId } = providerTurns[0]!;
    yield* eventSink.write({
      events: [
        runEvent(
          `${threadId}:run-done`,
          "run.updated",
          { ...run, status: "completed", completedAt: now },
          now,
        ),
      ],
    });
    // The run has ended, and a command that it started still works.
    const startCommand = (id: string) => {
      const item = makeTurnItem(threadId, TurnItemId.make(id), now, {
        type: "command_execution",
        runId: run.id,
        providerThreadId,
        providerTurnId,
        status: "running",
        input: "sleep 100",
      });
      return eventSink.write({ events: [turnItemUpdatedEvent(`${id}:running`, item, now)] });
    };
    const commandStatuses = orchestrator
      .getThreadProjection(threadId)
      .pipe(
        Effect.map(({ turnItems }) =>
          turnItems.flatMap((item) => (item.type === "command_execution" ? [item.status] : [])),
        ),
      );

    yield* startCommand("first-command");
    yield* threads.dispatch({
      type: "thread.background-work.settle",
      commandId: CommandId.make("settle-after-stop"),
      threadId,
      providerThreadId,
      providerTurnId,
    });
    expect(yield* commandStatuses).toEqual(["interrupted"]);
    expect((yield* orchestrator.getThreadShell(threadId))?.sendState).toBeUndefined();

    yield* startCommand("second-command");
    yield* threads.forceStopThread({ threadId });
    expect(yield* commandStatuses).toEqual(["interrupted", "interrupted"]);
    const stopCommandId = (yield* orchestrator.getThreadShell(threadId))?.sendState?.stopCommandId;
    expect(stopCommandId).toMatch(/^server:force-stop:/);
    // A subagent's row has to show it as well, although only the command changed.
    const stopped = yield* eventSink
      .readByCommandId({ commandId: stopCommandId! })
      .pipe(Stream.runCollect);
    expect(
      stopped.some((stored) => shouldPublishShellApplicationEvent(stored, new Set([threadId]))),
    ).toBe(true);

    const error = yield* Effect.flip(
      threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("written-before-force-stop"),
        threadId,
        messageId: MessageId.make("written-before-force-stop"),
        text: "Go on",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
        seen: {
          runtimeMode: "full-access",
          interactionMode: "default",
          latestRunId: run.id,
          holdCauses: [],
          ownCommandIds: [],
        },
      }),
    );
    expect(error).toMatchObject({ reason: "stopped-or-held" });
  }).pipe(Effect.provide(makeLayer()));
});

it.effect.each([
  { label: "when no other thread is working", disconnects: false },
  { label: "for a client that disconnects during the kill", disconnects: true },
])("forceStopThread ends the OpenCode server $label", ({ disconnects }) =>
  Effect.gen(function* () {
    const instanceId = ProviderInstanceId.make("opencode");
    const selection = { instanceId, model: "opencode/big-pickle" };
    const threadId = ThreadId.make("thread:force-stop-opencode");
    const providerSessionId = ProviderSessionId.make("provider-session:force-stop-opencode");
    let running = 0;
    const killing = yield* Deferred.make<void>();
    const disconnected = yield* Deferred.make<void>();
    const serverEnded = yield* Deferred.make<void>();
    const server = yield* OpenCode2Server.make({
      binaryPath: "opencode",
      serverUrl: "",
      serverPassword: "",
      directory: "/project",
      environment: {},
    }).pipe(
      Effect.provideService(OpenCodeRuntime.OpenCodeRuntime, {
        startOpenCodeServerProcess: ({
          verify,
        }: Parameters<
          OpenCodeRuntime.OpenCodeRuntime["Service"]["startOpenCodeServerProcess"]
        >[0]) =>
          Effect.gen(function* () {
            const url = "http://127.0.0.1:4096";
            yield* Effect.acquireRelease(
              Effect.sync(() => (running += 1)),
              () =>
                Effect.suspend(() => {
                  running -= 1;
                  return Deferred.succeed(serverEnded, undefined);
                }),
            );
            const version = yield* verify!(url);
            // A frozen process never exits by itself and still counts as running.
            return { url, version, isRunning: Effect.succeed(true), exitCode: Effect.never };
          }),
      } as unknown as OpenCodeRuntime.OpenCodeRuntime["Service"]),
      Effect.provide(
        OpenCode2Client.layer.pipe(
          Layer.provide(
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make((request, url) =>
                Effect.sync(() =>
                  HttpClientResponse.fromWeb(
                    request,
                    url.pathname === "/api/event"
                      ? new Response(new ReadableStream(), {
                          headers: { "content-type": "text/event-stream" },
                        })
                      : Response.json(
                          url.pathname === "/api/info"
                            ? { version: "2.0.18", pid: 1, urls: [], paths: { tmp: "/tmp" } }
                            : { location: { directory: "/project" }, data: [] },
                        ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
    const adapter = yield* OpenCode2Adapter.make(instanceId).pipe(
      Effect.provideService(OpenCode2Server.OpenCode2Server, server),
      Effect.provide(
        Layer.mergeAll(
          TestProviderHost.layer(),
          IdAllocator.layer,
          McpProviderSessions.layer,
          ProviderContinuationRequests.layer,
        ),
      ),
    );

    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const now = yield* DateTime.now;
      yield* sink.write({
        events: [
          threadCreatedEvent("force-stop-opencode:thread", {
            ...makeThread(threadId, now),
            modelSelection: selection,
            providerInstanceId: instanceId,
          }),
        ],
      });
      yield* sessions
        .open({
          threadId,
          providerSessionId,
          modelSelection: selection,
          runtimePolicy: {
            runtimeMode: "full-access",
            interactionMode: "default",
            cwd: process.cwd(),
          },
        })
        .pipe(Effect.scoped);
      yield* sink.write({
        events: [
          providerThreadUpdatedEvent(
            "force-stop-opencode:provider-thread",
            makeProviderThread(threadId, ProviderThreadId.make("pt:force-stop-opencode"), now, {
              driver: adapter.driver,
              providerInstanceId: instanceId,
              providerSessionId,
            }),
          ),
        ],
      });
      expect(running).toBe(1);

      const request = yield* Effect.forkChild(threads.forceStopThread({ threadId }));
      yield* Deferred.await(killing);
      if (disconnects) request.interruptUnsafe();
      yield* Deferred.succeed(disconnected, undefined);
      if (disconnects) {
        yield* Deferred.await(serverEnded);
      } else {
        expect(yield* Fiber.join(request)).toEqual({
          outcome: "released",
          sharedWithThreadIds: [],
        });
      }
      expect(running).toBe(0);
    }).pipe(
      Effect.provide(
        makeLayer({
          adapters: [adapter],
          agentScope: Layer.succeed(AgentScope, {
            ...AgentScope.defaultValue(),
            kill: () =>
              Deferred.succeed(killing, undefined).pipe(
                Effect.andThen(Deferred.await(disconnected)),
                Effect.as(false),
              ),
          }),
        }),
      ),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("item, timeline and transcript reads carry a running command's live output", () => {
  const projectId = ProjectId.make("project:thread-management:live-output");
  const threadId = ThreadId.make("thread:thread-management:live-output");
  const itemId = TurnItemId.make("item:thread-management:live-output");
  const layer = makeLayer();

  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const hub = yield* CommandOutputHub.CommandOutputHub;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const now = yield* DateTime.now;

    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${threadId}:create`),
      threadId,
      projectId,
      title: "Live output",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });

    const command: OrchestrationV2TurnItem = {
      id: itemId,
      threadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "running",
      title: null,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
      type: "command_execution",
      input: "serve",
      output: "starting\n",
    };
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`${threadId}:item`),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: command,
        },
      ],
    });
    yield* hub.append({ threadId, itemId, chunk: "starting\nready\n" });

    const outputOf = (item: OrchestrationV2TurnItem | null | undefined) =>
      item?.type === "command_execution" ? item.output : undefined;
    expect(outputOf((yield* threads.getTurnItem({ threadId, itemId })).item)).toBe(
      "starting\nready\n",
    );
    const page = yield* threads.getTimelinePage(threadId, { view: "activity", limit: 10 });
    expect(outputOf(page.items[0]?.item)).toBe("starting\nready\n");
    const transcript = yield* threads.getThreadTranscript(threadId);
    expect(outputOf(transcript.items[0]?.item)).toBe("starting\nready\n");
  }).pipe(
    Effect.provide(layer),
    Effect.provideService(ServerEnvironment.ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:live-output")),
    }),
  );
});

it.effect("a Stop repeated after it cancelled a queued continuation is accepted", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const thread = yield* seedRuns("repeated-stop", [
      { name: "cut", status: "cancelled" },
      { name: "continuation", status: "queued", restartContinuationOfRunId: RunId.make("cut") },
    ]);
    const command = {
      type: "run.interrupt",
      commandId: CommandId.make("stop"),
      threadId: thread.id,
      runId: RunId.make("cut"),
    } as const;
    const first = yield* orchestrator.interruptRunFollowingRestart(command);
    const repeat = yield* orchestrator.interruptRunFollowingRestart(command);
    expect(repeat.dispatch?.sequence).toBe(first.dispatch?.sequence);
    expect((yield* orchestrator.dispatch(command)).sequence).toBe(first.dispatch?.sequence);
    expect((yield* runsAndStops(thread.id)).runs).toEqual(["cancelled", "cancelled"]);
  }).pipe(Effect.provide(makeLayer())),
);

it.effect("a send that could not join the running turn records why it queued", () => {
  const projectId = ProjectId.make("project:queued-because");
  const threadId = ThreadId.make("thread:queued-because");
  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const send = (
      mode: "auto" | "steer" | "queue",
      key: string,
      ownTurn: Partial<
        Pick<ThreadManagementService.ThreadManagementSendInput, "freshContext" | "outputSchema">
      > = {},
    ) =>
      threads.sendToThread({
        projectId,
        threadId,
        commandId: CommandId.make(`${threadId}:${key}`),
        messageId: MessageId.make(`${threadId}:${key}`),
        text: key,
        attachments: [],
        mode,
        ...ownTurn,
        createdBy: "agent",
        creationSource: "mcp",
      });
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${threadId}:create`),
      threadId,
      projectId,
      title: "Queued because",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    const started = yield* send("auto", "first");
    expect(started.delivery).toBe("started");
    expect(started.run.queuedBecause).toBeUndefined();

    // The first turn has not reached its provider, so nothing can join it yet.
    const automatic = yield* send("auto", "automatic");
    expect(automatic.delivery).toBe("queued");
    expect(automatic.run.queuedBecause).toBe("turn_starting");
    expect((yield* send("steer", "steer")).run.queuedBecause).toBe("turn_starting");

    // It would not have joined the turn later either.
    const fresh = yield* send("auto", "fresh", { freshContext: true });
    expect(fresh.run.queuedBecause).toBe("needs_own_turn");
    const result = yield* send("auto", "result", { outputSchema: { type: "object" } });
    expect(result.run.queuedBecause).toBe("needs_own_turn");

    const chosen = yield* send("queue", "chosen");
    expect(chosen.delivery).toBe("queued");
    expect(chosen.run.queuedBecause).toBeUndefined();

    // A writer that read the run before it was recorded leaves it as it was, and so does a replay.
    const { queuedBecause: _dropped, ...stale } = automatic.run;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`${threadId}:stale-write`),
          type: "run.updated",
          threadId,
          runId: stale.id,
          occurredAt: yield* DateTime.now,
          payload: stale,
        },
      ],
    });
    expect(yield* send("auto", "automatic")).toMatchObject({
      delivery: "queued",
      dispatch: { replayed: true },
      run: { id: automatic.run.id, queuedBecause: "turn_starting" },
    });
  }).pipe(Effect.provide(makeLayer()));
});

it.effect("a steer its turn left unread records why it queued", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const thread = yield* seedRuns("unread-steer", [{ name: "ended", status: "completed" }]);
    const source = (yield* orchestrator.getThreadProjection(thread.id)).runs[0]!;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("unread-steer"),
      threadId: thread.id,
      messageId: source.userMessageId,
      steerFollowUpOfRunId: source.id,
      text: "Use the other branch",
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "mcp",
    });
    const { runs } = yield* orchestrator.getThreadProjection(thread.id);
    expect(runs.at(-1)).toMatchObject({
      userMessageId: source.userMessageId,
      queuedBecause: "steer_unread",
    });
  }).pipe(Effect.provide(makeLayer())),
);

const cannotSteer = (supportsSteeringByInterruptRestart: boolean) => ({
  ...CodexProviderCapabilities,
  turns: {
    ...CodexProviderCapabilities.turns,
    supportsActiveSteering: false,
    supportsSteeringByInterruptRestart,
  },
});

it.effect.each([
  // What fx and Antigravity report until a session negotiates steering.
  { send: "auto", turn: "starting", restarts: true, because: "turn_starting" },
  { send: "auto", turn: "starting", restarts: true, fixed: true, because: "provider_cannot_steer" },
  { send: "auto", turn: "ending", restarts: true, session: true, because: "provider_cannot_steer" },
  // A steer would have restarted the turn, had it been running.
  { send: "steer", turn: "starting", restarts: true, fixed: true, because: "turn_starting" },
  { send: "steer", turn: "ending", restarts: true, session: true, because: "turn_ending" },
  { send: "steer", turn: "starting", fixed: true, because: "provider_cannot_steer" },
  { send: "steer", turn: "ending", session: true, because: "provider_cannot_steer" },
  // The turn started after the sender looked, so the steer arrives as `auto`.
  {
    send: "start_immediately",
    turn: "running",
    restarts: true,
    session: true,
    because: "turn_starting",
  },
  { send: "auto", turn: "starting", stopped: true, because: "turn_stopping" },
  { send: "auto", turn: "ending", stopped: true, because: "turn_stopping" },
  // The sender still saw the turn running.
  { send: "steer_active", turn: "ending", because: "turn_ending" },
  { send: "steer_active", turn: "running", session: true, because: "provider_cannot_steer" },
  { send: "restart_active", turn: "ending", because: "turn_ending" },
  { send: "restart_active", turn: "ending", stopped: true, because: "turn_stopping" },
  { send: "restart_active", turn: "running", stopped: true, because: "turn_stopping" },
] satisfies ReadonlyArray<{
  send: "auto" | "steer" | "start_immediately" | "steer_active" | "restart_active";
  turn: "starting" | "running" | "ending";
  /** The provider can take a message by interrupting and restarting its turn. */
  restarts?: boolean;
  /** No session of the provider can add steering. */
  fixed?: boolean;
  /** A session has opened, so its capabilities are known. */
  session?: boolean;
  stopped?: boolean;
  because: QueuedSendReason;
}>)("records why a message queued: %j", (scenario) => {
  const { send, turn, because } = scenario;
  const capabilities = cannotSteer("restarts" in scenario);
  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const runId = RunId.make("active");
    const activeAttemptId = RunAttemptId.make("attempt");
    const thread = yield* seedRuns("queued-because", [
      { name: runId, status: turn === "starting" ? "starting" : "running", activeAttemptId },
    ]);
    const providerThreadId = ProviderThreadId.make("provider-thread:queued-because");
    const providerSessionId = ProviderSessionId.make("session");
    const base = { threadId: thread.id, occurredAt: now };
    yield* sink.write({
      events: [
        ...("session" in scenario
          ? [
              {
                ...base,
                id: EventId.make("session"),
                type: "provider-session.attached" as const,
                payload: makeProviderSession(providerSessionId, now, { capabilities }),
              },
              providerThreadUpdatedEvent(
                "attached",
                makeProviderThread(thread.id, providerThreadId, now, { providerSessionId }),
              ),
            ]
          : []),
        ...(turn === "starting"
          ? []
          : [
              {
                ...base,
                id: EventId.make("attempt"),
                type: "run-attempt.created" as const,
                runId,
                payload: {
                  id: activeAttemptId,
                  runId,
                  attemptOrdinal: 1,
                  rootNodeId: NodeId.make(`root:${runId}`),
                  providerInstanceId: codexInstanceId,
                  providerThreadId,
                  providerTurnId: ProviderTurnId.make("turn"),
                  reason: "initial" as const,
                  status: "running" as const,
                  startedAt: now,
                  completedAt: null,
                },
              },
              {
                ...base,
                id: EventId.make("turn"),
                type: "provider-turn.updated" as const,
                runId,
                payload: {
                  id: ProviderTurnId.make("turn"),
                  providerThreadId,
                  nodeId: NodeId.make(`root:${runId}`),
                  runAttemptId: activeAttemptId,
                  nativeTurnRef: null,
                  ordinal: 1,
                  status: turn === "ending" ? ("completed" as const) : ("running" as const),
                  startedAt: now,
                  completedAt: turn === "ending" ? now : null,
                },
              },
            ]),
        ...("stopped" in scenario
          ? [
              turnItemUpdatedEvent(
                "stop",
                makeTurnItem(thread.id, TurnItemId.make("stop"), now, {
                  type: "run_interrupt_request",
                  runId,
                  message: "Stop",
                }),
              ),
            ]
          : []),
      ],
    });
    const message = {
      threadId: thread.id,
      commandId: CommandId.make("send"),
      messageId: MessageId.make("message:send"),
      text: "Also check the docs",
      attachments: [],
      createdBy: "agent",
      creationSource: "mcp",
    } as const;
    yield* send === "auto" || send === "steer"
      ? threads.sendToThread({ ...message, projectId: thread.projectId, mode: send })
      : orchestrator.dispatch({
          ...message,
          type: "message.dispatch",
          ...(send === "start_immediately"
            ? { dispatchMode: { type: send }, deliveryIntent: "auto", steerRequested: true }
            : { dispatchMode: { type: send, targetRunId: runId } }),
        });
    const { runs } = yield* orchestrator.getThreadProjection(thread.id);
    expect(runs.at(-1)).toMatchObject({
      userMessageId: message.messageId,
      status: "queued",
      queuedBecause: because,
    });
  }).pipe(
    Effect.provide(
      makeLayer({
        adapters: [
          {
            ...makeStubAdapter(codexInstanceId),
            ...("restarts" in scenario || "fixed" in scenario
              ? { getCapabilities: () => Effect.succeed(capabilities) }
              : {}),
            ...("fixed" in scenario ? { steeringNeverNegotiated: true } : {}),
          },
        ],
      }),
    ),
  );
});

it.effect("an agent's interrupt of its queued message can be repeated under its id", () =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const thread = yield* seedRuns("repeated-queued", [{ name: "queued", status: "queued" }], {
      writtenBy: "agent",
    });
    const input = {
      projectId: thread.projectId,
      commandId: CommandId.make("interrupt"),
      threadId: thread.id,
      runId: RunId.make("queued"),
    };
    yield* threads.interruptThread(input);
    expect((yield* threads.interruptThread(input)).type).toBe("already_terminal");
  }).pipe(Effect.provide(makeLayer())),
);
