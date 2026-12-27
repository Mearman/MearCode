import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  NodeId,
  PlanId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  OrchestrationV2DomainEventJson,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2PlanArtifact,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import {
  makeProviderThread,
  makeRun,
  providerThreadUpdatedEvent,
  runEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";

const threadId = ThreadId.make("thread:ingest-plan");
const instanceId = ProviderInstanceId.make("acp");
const originRunId = RunId.make("run:ingest-plan:origin");
const laterRunId = RunId.make("run:ingest-plan:later");

const plan: OrchestrationV2PlanArtifact = {
  id: PlanId.make("plan:ingest-plan"),
  threadId,
  runId: originRunId,
  nodeId: NodeId.make("node:ingest-plan"),
  status: "active",
  kind: "todo_list",
  steps: [{ id: "1", text: "Count to three", status: "running" }],
};

const layer = (() => {
  const database = SqlitePersistence.layerMemory;
  const stores = Layer.merge(
    EventStore.layer,
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer)),
  ).pipe(Layer.provide(database));
  const git = GitVcsDriver.layer.pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "ingest-plan-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return ProviderEventIngestor.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        database,
        stores,
        EventSink.layer.pipe(Layer.provide(Layer.mergeAll(stores, database))),
        IdAllocator.layer,
        ThreadCommandExecutor.layer,
        ProviderInstanceRegistry.layerEmpty,
      ).pipe(Layer.provideMerge(git)),
    ),
  );
})();

const reportedBy = (runId: RunId) =>
  Effect.gen(function* () {
    const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
    const [event] = yield* ingestor.normalize({
      providerSessionId: ProviderSessionId.make("provider-session:ingest-plan"),
      providerInstanceId: instanceId,
      threadId,
      runId,
      event: { type: "plan.updated", driver: ProviderDriverKind.make("acp"), plan },
    });
    assert(event?.type === "plan.updated" && event.payload.kind === "todo_list");
    assert.equal(event.payload.runId, originRunId);
    return event.payload.reportedByRunId;
  });

const createThread = Effect.gen(function* () {
  const now = yield* DateTime.now;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  yield* eventSink.write({
    events: [
      {
        id: yield* idAllocator.allocate.event({ threadId }),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project:ingest-plan"),
          title: "Plan",
          providerInstanceId: instanceId,
          modelSelection: { instanceId, model: "test" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          branchPullRequest: null,
          activeOrderKey: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      },
    ],
  });
});

describe("ProviderEventIngestor plan updates", () => {
  it.effect("records the run that reported each todo list update", () =>
    Effect.gen(function* () {
      yield* createThread;
      assert.equal(yield* reportedBy(laterRunId), laterRunId);
      assert.equal(yield* reportedBy(originRunId), originRunId);
    }).pipe(Effect.provide(layer)),
  );
});

describe("ProviderEventIngestor native rewinds", () => {
  /** Four turns, the last one running, and what the agent reports once it went back. */
  const rewoundThread = Effect.gen(function* () {
    yield* createThread;
    const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const driver = ProviderDriverKind.make("codex");
    const providerThread = makeProviderThread(
      threadId,
      ProviderThreadId.make("provider-thread:rewound"),
      now,
    );
    const runIdOf = (ordinal: number) => RunId.make(`run:rewound:${ordinal}`);
    yield* eventSink.write({
      events: [providerThreadUpdatedEvent("event:rewound:conversation", providerThread)],
    });
    for (const ordinal of [1, 2, 3, 4]) {
      const attemptId = RunAttemptId.make(`attempt:rewound:${ordinal}`);
      const turnId = ProviderTurnId.make(`turn:rewound:${ordinal}`);
      const nodeId = NodeId.make(`node:rewound:${ordinal}`);
      const status = ordinal === 4 ? ("running" as const) : ("completed" as const);
      const completedAt = ordinal === 4 ? null : now;
      yield* eventSink.write({
        events: [
          runEvent(
            `event:rewound:run:${ordinal}`,
            "run.created",
            makeRun(threadId, runIdOf(ordinal), now, {
              ordinal,
              status,
              completedAt,
              activeAttemptId: attemptId,
              providerThreadId: providerThread.id,
            }),
          ),
          {
            id: EventId.make(`event:rewound:attempt:${ordinal}`),
            type: "run-attempt.created",
            threadId,
            occurredAt: now,
            payload: {
              id: attemptId,
              runId: runIdOf(ordinal),
              attemptOrdinal: 1,
              rootNodeId: nodeId,
              providerInstanceId: providerThread.providerInstanceId,
              providerThreadId: providerThread.id,
              providerTurnId: turnId,
              reason: "initial",
              status,
              startedAt: now,
              completedAt,
            },
          },
          {
            id: EventId.make(`event:rewound:turn:${ordinal}`),
            type: "provider-turn.updated",
            threadId,
            occurredAt: now,
            payload: {
              id: turnId,
              providerThreadId: providerThread.id,
              nodeId,
              runAttemptId: attemptId,
              nativeTurnRef: { driver, nativeId: `native:${ordinal}`, strength: "strong" },
              ordinal,
              status,
              startedAt: now,
              completedAt,
            },
          },
        ],
      });
    }
    const runStatuses = Effect.map(projections.getThreadRecords(threadId, ["runs"]), ({ runs }) =>
      runs.map((run) => [run.id, run.status]).toSorted(),
    );
    const goBackTo = (retainedNativeTurnIds: ReadonlyArray<string>) =>
      ingestor.ingestNormalized({
        providerSessionId: ProviderSessionId.make("provider-session:rewound"),
        providerInstanceId: providerThread.providerInstanceId,
        threadId,
        runId: runIdOf(4),
        event: { type: "provider_thread.updated", driver, providerThread, retainedNativeTurnIds },
      });
    return { runIdOf, runStatuses, goBackTo };
  });

  it.effect("a turn that was set aside does not come back once the agent went back past it", () =>
    Effect.gen(function* () {
      const { runIdOf, goBackTo } = yield* rewoundThread;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const asideIds = [2, 3].map((ordinal) => `attempt:rewound:${ordinal}`);
      const attempts = yield* sql<{ readonly attempt_id: string; readonly payload_json: string }>`
        SELECT attempt_id, payload_json FROM orchestration_v2_projection_run_attempts
        WHERE attempt_id IN ${sql.in(asideIds)}
      `;
      yield* sql`UPDATE orchestration_v2_projection_run_attempts SET payload_json = '{}'
        WHERE attempt_id IN ${sql.in(asideIds)}`;
      yield* projections.healThread(threadId, now);
      const runIds = Effect.map(projections.getThreadRecords(threadId, ["runs"]), ({ runs }) =>
        runs.map((run) => run.id).toSorted(),
      );
      assert.deepEqual(yield* runIds, [1, 4].map(runIdOf));

      yield* goBackTo(["native:1", "native:2"]);

      // As if a later build read what this one refused.
      for (const { attempt_id, payload_json } of attempts) {
        yield* sql`UPDATE fork_healed_records SET payload_json = ${payload_json}
          WHERE record_id = ${attempt_id}`;
      }
      yield* sql`UPDATE fork_healed_records SET tried_build = 'earlier'`;
      yield* projections.healThread(threadId, now);
      assert.deepEqual(yield* runIds, [1, 2, 4].map(runIdOf));
    }).pipe(Effect.provide(layer)),
  );

  it.effect("keeps a run whose set-aside agent turn the agent went back to", () =>
    Effect.gen(function* () {
      const { runIdOf, goBackTo, runStatuses } = yield* rewoundThread;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE orchestration_v2_projection_provider_turns
        SET payload_json = json_set(payload_json, '$.model', 0)
        WHERE provider_turn_id = 'turn:rewound:2'`;
      yield* projections.healThread(threadId, yield* DateTime.now);

      yield* goBackTo(["native:1", "native:2"]);

      assert.deepEqual(yield* runStatuses, [
        [runIdOf(1), "completed"],
        [runIdOf(2), "completed"],
        [runIdOf(3), "rolled_back"],
        [runIdOf(4), "running"],
      ]);
    }).pipe(Effect.provide(layer)),
  );
});

describe("ProviderEventIngestor progress writes", () => {
  it.effect(
    "stores tool nodes, command items and messages exactly as the JSON event codec encodes them",
    () =>
      Effect.gen(function* () {
        yield* createThread;
        const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
        const eventStore = yield* EventStore.EventStoreV2;
        const sql = yield* SqlClient.SqlClient;
        const driver = ProviderDriverKind.make("acp");
        const startedAt = DateTime.makeUnsafe("2026-03-01T10:00:00.123Z");
        const nativeItemRef = { driver, nativeId: "  call-1  ", strength: "strong" as const };
        const node: OrchestrationV2ExecutionNode = {
          id: NodeId.make("node:ingest-tool"),
          threadId,
          runId: null,
          parentNodeId: null,
          rootNodeId: NodeId.make("node:ingest-root"),
          kind: "tool_call",
          status: "running",
          countsForRun: true,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef,
          runtimeRequestId: null,
          checkpointScopeId: null,
          startedAt,
          completedAt: null,
        };
        const item: OrchestrationV2TurnItem = {
          type: "command_execution",
          id: TurnItemId.make("item:ingest-tool"),
          threadId,
          runId: null,
          nodeId: node.id,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef,
          parentItemId: null,
          ordinal: 4,
          status: "completed",
          title: null,
          toolSource: { key: " shell ", name: "Shell", kind: "integration" },
          input: "ls",
          output: "a\nb",
          exitCode: 0,
          startedAt,
          completedAt: DateTime.makeUnsafe("2026-03-01T10:00:01Z"),
          updatedAt: startedAt,
        };
        const message: OrchestrationV2ConversationMessage = {
          createdBy: "agent",
          creationSource: "provider",
          id: MessageId.make("message:ingest-tool"),
          threadId,
          runId: null,
          nodeId: node.id,
          role: "assistant",
          text: "  partial  ",
          attachments: [],
          streaming: true,
          createdAt: startedAt,
          updatedAt: startedAt,
        };
        // Its notification source encodes to a legacy shape, so it cannot be stringified as decoded.
        const notice: OrchestrationV2ConversationMessage = {
          ...message,
          id: MessageId.make("message:ingest-notice"),
          notification: { source: { kind: "subagent" }, outcome: "completed", summary: "Done" },
        };
        const extraNode = { ...node, extra: "dropped" };
        const ingest = (event: ProviderEventIngestor.ProviderEventIngestInput["event"]) =>
          ingestor.ingestNormalized({
            providerSessionId: ProviderSessionId.make("provider-session:ingest-tool"),
            providerInstanceId: instanceId,
            threadId,
            event,
          });
        const stored = [
          ...(yield* ingest({ type: "node.updated", driver, node: extraNode })),
          ...(yield* ingest({ type: "turn_item.updated", driver, turnItem: item })),
          ...(yield* ingest({ type: "message.updated", driver, message })),
          ...(yield* ingest({ type: "message.updated", driver, message: notice })),
        ];
        assert.deepEqual(yield* ingest({ type: "node.updated", driver, node: extraNode }), []);
        assert.equal(stored.length, 4);
        const encode = Schema.encodeEffect(OrchestrationV2DomainEventJson);
        for (const { event, sequence } of stored) {
          const [row] = yield* sql<{
            readonly event_type: string;
            readonly occurred_at: string;
            readonly payload_json: string;
          }>`SELECT event_type, occurred_at, payload_json FROM orchestration_events WHERE sequence = ${sequence}`;
          const encoded = yield* encode(event);
          assert.deepEqual(row, {
            event_type: encoded.type,
            occurred_at: encoded.occurredAt,
            payload_json: JSON.stringify(encoded.payload),
          });
        }
        const replayed = yield* eventStore
          .read({ threadId, afterSequence: stored[0]!.sequence - 1 })
          .pipe(Stream.runCollect);
        assert.deepEqual(replayed, stored);
      }).pipe(Effect.provide(layer)),
  );
});
