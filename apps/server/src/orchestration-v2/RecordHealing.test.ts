import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import {
  makeMessage,
  makeNode,
  makeProviderSession,
  makeProviderThread,
  makeRun,
  makeTurnItem,
  messageUpdatedEvent,
  nodeUpdatedEvent,
  providerThreadUpdatedEvent,
  runEvent,
  TEST_MODEL_SELECTION,
  TEST_PROVIDER_DRIVER,
  TEST_PROVIDER_INSTANCE_ID,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EventSink from "./EventSink.ts";
import { isHealNoteId } from "./healNote.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderRuntimeRecoveryService from "./ProviderRuntimeRecoveryService.ts";
import { HealingBuild } from "./RecordHealing.ts";
import {
  STORED_RECORD_NAMES,
  storedRecordSqlName,
  storedRecordTable,
  type StoredRecordName,
} from "./StoredRecords.ts";

const adapter = {
  instanceId: TEST_PROVIDER_INSTANCE_ID,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("The effect worker is off, so nothing opens a session"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerWithBuild = (build: string) =>
  Layer.mergeAll(
    layerDatabase,
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
    ProviderReplayHarness.layerWithRegistry(
      { name: "record-healing" },
      ProviderAdapterRegistry.layerFromAdapters([adapter]),
      { databaseLayer: layerDatabase, runEffectWorker: false },
    ),
  ).pipe(Layer.provide(Layer.succeed(HealingBuild, build)));

const REFUSED = "{}";
const BROKEN = "{broken";

const createThread = Effect.fnUntraced(function* (threadId: ThreadId) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${threadId}`),
    threadId,
    projectId: ProjectId.make("project:healing"),
    title: threadId,
    modelSelection: TEST_MODEL_SELECTION,
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
});

const turnIds = (threadId: ThreadId, ordinal: number) => {
  const of = (kind: string) => `${kind}:${threadId}:${ordinal}`;
  return {
    run: RunId.make(of("run")),
    attempt: RunAttemptId.make(of("attempt")),
    node: NodeId.make(of("node")),
    message: MessageId.make(of("message")),
    answer: MessageId.make(of("answer")),
    messageItem: TurnItemId.make(of("message-item")),
    answerItem: TurnItemId.make(of("answer-item")),
    session: ProviderSessionId.make(`session:${threadId}`),
    conversation: ProviderThreadId.make(`conversation:${threadId}`),
  };
};

/** A turn as its own events store it, finished unless `status` says that it is still at work. */
const storeTurn = Effect.fnUntraced(function* (
  threadId: ThreadId,
  ordinal = 1,
  status: "completed" | "running" = "completed",
) {
  const sink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  const ids = turnIds(threadId, ordinal);
  const completedAt = status === "completed" ? now : null;
  const event = (name: string) => `event:${ids.run}:${name}`;
  const events: ReadonlyArray<OrchestrationV2DomainEvent> = [
    {
      id: EventId.make(event("session")),
      type: "provider-session.attached",
      threadId,
      driver: TEST_PROVIDER_DRIVER,
      providerInstanceId: TEST_PROVIDER_INSTANCE_ID,
      occurredAt: now,
      payload: makeProviderSession(ids.session, now),
    },
    providerThreadUpdatedEvent(
      event("conversation"),
      makeProviderThread(threadId, ids.conversation, now, {
        providerSessionId: ids.session,
        lastRunOrdinal: ordinal,
        status: status === "completed" ? "idle" : "active",
      }),
    ),
    runEvent(
      event("run"),
      "run.created",
      makeRun(threadId, ids.run, now, {
        ordinal,
        status,
        completedAt,
        userMessageId: ids.message,
        rootNodeId: ids.node,
        activeAttemptId: ids.attempt,
        providerThreadId: ids.conversation,
      }),
    ),
    {
      id: EventId.make(event("attempt")),
      type: "run-attempt.created",
      threadId,
      runId: ids.run,
      nodeId: ids.node,
      providerInstanceId: TEST_PROVIDER_INSTANCE_ID,
      occurredAt: now,
      payload: {
        id: ids.attempt,
        runId: ids.run,
        attemptOrdinal: 1,
        rootNodeId: ids.node,
        providerInstanceId: TEST_PROVIDER_INSTANCE_ID,
        providerThreadId: ids.conversation,
        providerTurnId: null,
        reason: "initial",
        status,
        startedAt: now,
        completedAt,
      },
    },
    nodeUpdatedEvent(
      event("node"),
      makeNode(threadId, ids.node, now, {
        runId: ids.run,
        kind: "root_turn",
        status,
        countsForRun: true,
        providerThreadId: ids.conversation,
      }),
    ),
    messageUpdatedEvent(
      event("message"),
      makeMessage(threadId, ids.message, now, {
        role: "user",
        runId: ids.run,
        nodeId: ids.node,
        text: `Question ${ordinal}`,
      }),
    ),
    messageUpdatedEvent(
      event("answer"),
      makeMessage(threadId, ids.answer, now, {
        runId: ids.run,
        nodeId: ids.node,
        text: `Answer ${ordinal}`,
        streaming: status === "running",
      }),
    ),
    turnItemUpdatedEvent(
      event("message-item"),
      makeTurnItem(threadId, ids.messageItem, now, {
        type: "user_message",
        createdBy: "user",
        creationSource: "web",
        messageId: ids.message,
        inputIntent: "turn_start",
        text: `Question ${ordinal}`,
        attachments: [],
        runId: ids.run,
        nodeId: ids.node,
        ordinal: ordinal * 100,
      }),
    ),
    turnItemUpdatedEvent(
      event("answer-item"),
      makeTurnItem(threadId, ids.answerItem, now, {
        type: "assistant_message",
        messageId: ids.answer,
        text: `Answer ${ordinal}`,
        streaming: status === "running",
        runId: ids.run,
        nodeId: ids.node,
        status,
        ordinal: ordinal * 100 + 1,
      }),
    ),
  ];
  yield* sink.write({ events });
  return ids;
});

/** Damages the thread's row in the table, or stores a damaged one that a finished turn left. */
const damage = Effect.fnUntraced(function* (
  name: StoredRecordName,
  threadId: ThreadId,
  payload: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const table = storedRecordTable(name);
  const ids = turnIds(threadId, 1);
  const known: Partial<Record<StoredRecordName, string>> = {
    runs: ids.run,
    run_attempts: ids.attempt,
    nodes: ids.node,
    messages: ids.answer,
    turn_items: ids.answerItem,
    provider_sessions: ids.session,
    provider_threads: ids.conversation,
  };
  const id = known[name] ?? `${name}:${threadId}`;
  if (known[name] === undefined) {
    const columns = yield* sql<{ name: string; type: string; notnull: number; hidden: number }>`
      SELECT name, type, "notnull", hidden FROM pragma_table_xinfo(${storedRecordSqlName(name)})
    `;
    const values: Record<string, string> = {
      thread_id: threadId,
      source_thread_id: threadId,
      target_thread_id: threadId,
      run_id: ids.run,
      target_run_id: ids.run,
      node_id: ids.node,
      run_attempt_id: ids.attempt,
      provider_thread_id: ids.conversation,
      status: /'(\w+)'/.exec(table.finished)?.[1] ?? "",
      [table.id]: id,
      payload_json: payload,
    };
    const row = Object.fromEntries(
      columns.flatMap((column) => {
        if (column.hidden !== 0) return [];
        const value = values[column.name] ?? (column.type === "INTEGER" ? 1 : "");
        return column.notnull === 0 && values[column.name] === undefined
          ? []
          : [[column.name, value]];
      }),
    );
    yield* sql`INSERT INTO ${sql(storedRecordSqlName(name))} ${sql.insert(row)}`;
  } else {
    yield* sql`
      UPDATE ${sql(storedRecordSqlName(name))} SET payload_json = ${payload}
      WHERE ${sql(table.id)} = ${id}
    `;
  }
  return id;
});

const send = Effect.fnUntraced(function* (threadId: ThreadId, name = "send") {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  return yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`${name}:${threadId}`),
    threadId,
    messageId: MessageId.make(`message:${name}:${threadId}`),
    text: "Go on",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
});

const healNotes = (threadId: ThreadId) =>
  Orchestrator.OrchestratorV2.use((orchestrator) =>
    orchestrator.getThreadProjection(threadId),
  ).pipe(
    Effect.map((projection) =>
      projection.turnItems.flatMap((item) =>
        item.type === "system_notice" && isHealNoteId(item.id) ? [item] : [],
      ),
    ),
  );

const originals = Effect.fnUntraced(function* (threadId: ThreadId, name: StoredRecordName) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ readonly record_id: string; readonly payload_json: string }>`
    SELECT record_id, payload_json FROM fork_healed_records
    WHERE thread_id = ${threadId} AND record_kind = ${name}
  `;
});

const HEALED_NAMES = STORED_RECORD_NAMES.filter(
  (name) => storedRecordTable(name).setAside !== "read-in-part",
);
/** SQLite reads this table's JSON in an index of its own, so it refuses to store broken JSON. */
const REFUSES_BROKEN_JSON: ReadonlyArray<StoredRecordName> = ["provider_turns"];

it.effect("states what a heal does to every table that stores a record", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const tables = yield* sql<{ readonly name: string }>`
      SELECT tables.name FROM pragma_table_list AS tables
      WHERE tables.name LIKE 'orchestration_v2_projection_%'
        AND EXISTS (SELECT 1 FROM pragma_table_info(tables.name) WHERE name = 'payload_json')
      ORDER BY tables.name
    `;
    assert.deepEqual(
      tables.map((table) => table.name),
      STORED_RECORD_NAMES.map(storedRecordSqlName).toSorted(),
    );
  }).pipe(Effect.provide(layerDatabase)),
);

for (const [kind, payload] of [
  ["a value its contract refuses", REFUSED],
  ["broken JSON", BROKEN],
] as const) {
  it.effect(`one record with ${kind} does not close its thread`, () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sql = yield* SqlClient.SqlClient;
      for (const name of HEALED_NAMES) {
        const threadId = ThreadId.make(`thread:${name}`);
        yield* createThread(threadId);
        yield* storeTurn(threadId);
        const damaged = yield* Effect.exit(damage(name, threadId, payload));
        if (payload === BROKEN && REFUSES_BROKEN_JSON.includes(name)) {
          assert.isTrue(Exit.isFailure(damaged), name);
          continue;
        }
        assert.isTrue(Exit.isSuccess(damaged), name);
        const id = Exit.isSuccess(damaged) ? damaged.value : "";

        const sent = yield* Effect.exit(send(threadId));
        assert.isTrue(Exit.isSuccess(sent), `${name}: ${String(sent)}`);

        const projection = yield* orchestrator.getThreadProjection(threadId);
        assert.isTrue(
          projection.messages.some((message) => message.text === "Go on"),
          name,
        );
        assert.equal((yield* healNotes(threadId)).length, 1, name);
        assert.deepInclude(
          yield* originals(threadId, name),
          { record_id: id, payload_json: payload },
          name,
        );
        const events = yield* sql`SELECT count(*) AS count FROM orchestration_events`;
        yield* orchestrator.getThreadSnapshot(threadId);
        yield* orchestrator.getShellSnapshot();
        assert.deepEqual(yield* sql`SELECT count(*) AS count FROM orchestration_events`, events);
      }
    }).pipe(Effect.provide(layerWithBuild("a"))),
  );

  it.effect(`lists and starts with ${kind} in every table`, () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const recovery = yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService;
      const threadIds = HEALED_NAMES.map((name) => ThreadId.make(`thread:${name}`));
      for (const [index, name] of HEALED_NAMES.entries()) {
        const threadId = threadIds[index]!;
        yield* createThread(threadId);
        yield* storeTurn(threadId);
        yield* Effect.exit(damage(name, threadId, payload));
      }
      yield* recovery.recover;
      yield* orchestrator.recoverDelegatedTasks;
      const shells = yield* orchestrator.getShellSnapshot();
      assert.deepEqual(shells.threads.map((thread) => thread.id).toSorted(), threadIds.toSorted());
      for (const threadId of threadIds) {
        assert.equal((yield* orchestrator.getThreadProjection(threadId)).thread.id, threadId);
      }
    }).pipe(Effect.provide(layerWithBuild("a"))),
  );
}
