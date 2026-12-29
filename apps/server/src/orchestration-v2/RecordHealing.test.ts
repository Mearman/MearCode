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
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  blockingUnreadableFields,
  canSetUnreadableFields,
  linkOriginIsFenced,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadStreamItem,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { IssueTrackerKind } from "@t3tools/contracts/issue";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  type ProviderContinuationRequest,
  ProviderContinuationRequests,
} from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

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
import { markImportedHome } from "../homeImport/importedHome.ts";
import { listLinkedIssueThreads } from "../issue/linkedThreads.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { listLinkedPullRequestThreads } from "../pullRequest/linkedThreads.ts";
import { subscribeOrchestrationV2Thread } from "../ws.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import { isHealNoteId } from "./healNote.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderRuntimeRecoveryService from "./ProviderRuntimeRecoveryService.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import { ReadingBuild } from "../persistence/ReadingBuild.ts";
import { ServerActivation } from "../serverActivation.ts";
import { readUnreadableRecords } from "./RecordHealing.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import { THREAD_FIELD_COLUMNS, THREAD_FIELDS, UNREADABLE_WORKTREE_PATH } from "./ThreadRow.ts";
import {
  isUndecodableRecord,
  STORED_RECORD_NAMES,
  storedRecordSqlName,
  storedRecordTable,
  threadsNamedBy,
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
/** A server of the build on the database that the test holds, so that two can follow each other. */
const serverOf = (
  build: string,
  sessionAdapter = adapter,
  continuationRequests?: Layer.Layer<never>,
) =>
  Layer.unwrap(
    Effect.map(SqlClient.SqlClient, (sql) => {
      const layerSql = Layer.succeed(SqlClient.SqlClient, sql);
      return Layer.mergeAll(
        OrchestrationEventStore.layer.pipe(Layer.provide(layerSql)),
        ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerSql)),
        ProviderReplayHarness.layerWithRegistry(
          { name: "record-healing" },
          ProviderAdapterRegistry.layerFromAdapters([sessionAdapter]),
          {
            databaseLayer: layerSql,
            runEffectWorker: false,
            ...(continuationRequests && { continuationRequests }),
          },
        ),
      ).pipe(Layer.provide(Layer.succeed(ReadingBuild, build)));
    }),
  );
const layerTest = serverOf("a").pipe(Layer.provideMerge(layerDatabase));

const STARTED = ["preparing", "starting", "running"];

/** Ends the thread's turn, its first unless `ordinal` says otherwise, with the status. */
const turnEnded = (
  threadId: ThreadId,
  now: DateTime.Utc,
  status: "completed" | "failed" | "cancelled",
  ordinal = 1,
) => {
  const ids = turnIds(threadId, ordinal);
  return runEvent(
    `event:${ids.run}:${status}`,
    "run.updated",
    makeRun(threadId, ids.run, now, {
      ordinal,
      status,
      completedAt: now,
      userMessageId: ids.message,
      rootNodeId: ids.node,
      activeAttemptId: ids.attempt,
      providerThreadId: ids.conversation,
    }),
  );
};

const USAGE_LIMIT = {
  class: "usage_limit",
  message: "Limit reached.",
  resetAt: "2999-01-01T00:00:00.000Z",
  code: "usageLimitExceeded",
  retryable: null,
} as const;

/** Fails the thread's first turn, at a usage limit that has not reset yet unless told otherwise. */
const failTurn = Effect.fnUntraced(function* (
  threadId: ThreadId,
  failure: Extract<OrchestrationV2TurnItem, { type: "error" }>["failure"] = USAGE_LIMIT,
) {
  const sink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  const ids = yield* storeTurn(threadId);
  yield* sink.write({
    events: [
      turnEnded(threadId, now, "failed"),
      turnItemUpdatedEvent(
        `event:${ids.run}:failure`,
        makeTurnItem(threadId, TurnItemId.make(`failure:${threadId}`), now, {
          type: "error",
          runId: ids.run,
          nodeId: ids.node,
          ordinal: 102,
          status: "failed",
          title: failure.message,
          failure,
        }),
      ),
    ],
  });
});

const REFUSED = "{}";
const BROKEN = "{broken";

const createThread = Effect.fnUntraced(function* (
  threadId: ThreadId,
  options: Partial<Extract<OrchestrationV2Command, { type: "thread.create" }>> = {},
) {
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
    ...options,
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

const send = Effect.fnUntraced(function* (
  threadId: ThreadId,
  name = "send",
  dispatchMode: Extract<OrchestrationV2Command, { type: "message.dispatch" }>["dispatchMode"] = {
    type: "start_immediately",
  },
  createdBy: "agent" | "user" = "user",
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  return yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`${name}:${threadId}`),
    threadId,
    messageId: MessageId.make(`message:${name}:${threadId}`),
    text: "Go on",
    attachments: [],
    dispatchMode,
    createdBy,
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

const DAMAGED = [
  { kind: "a value its contract refuses", payload: REFUSED },
  { kind: "broken JSON", payload: BROKEN },
];

it.effect.each(DAMAGED)("one record with $kind does not close its thread", ({ payload }) =>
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
    const [hidden] = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM fork_healed_records WHERE replacement_json IS NULL
    `;
    const unreadable = yield* readUnreadableRecords(sql);
    assert.equal(
      unreadable?.records.reduce((sum, record) => sum + record.count, 0),
      hidden?.count,
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each(DAMAGED)("lists and starts with $kind in every table", ({ payload }) =>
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
    yield* orchestrator.recoverThreadWork;
    const shells = yield* orchestrator.getShellSnapshot();
    assert.deepEqual(shells.threads.map((thread) => thread.id).toSorted(), threadIds.toSorted());
    for (const threadId of threadIds) {
      assert.equal((yield* orchestrator.getThreadProjection(threadId)).thread.id, threadId);
    }
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  { kind: "its row", set: "updated_at = 'nonsense'" },
  { kind: "its record", set: "payload_json = json_set(payload_json, '$.updatedAt', 'nonsense')" },
])("lists every thread while the newest message of one has no time in $kind", ({ set }) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sql = yield* SqlClient.SqlClient;
    const threadIds = [ThreadId.make("thread:healthy"), ThreadId.make("thread:damaged")];
    for (const threadId of threadIds) {
      yield* createThread(threadId);
      yield* storeTurn(threadId);
    }
    yield* sql`UPDATE orchestration_v2_projection_turn_items SET ${sql.literal(set)}
      WHERE turn_item_id = ${turnIds(ThreadId.make("thread:damaged"), 1).answerItem}`;
    const shells = yield* orchestrator.getShellSnapshot();
    assert.sameMembers(
      shells.threads.map((thread) => thread.id),
      threadIds,
    );
  }).pipe(Effect.provide(layerTest)),
);

const setInPayload = (path: string, value: string) =>
  `payload_json = json_set(payload_json, '${path}', ${value})`;

// These callers read the projections themselves, so no heal puts a row right for them.
it.effect.each<{
  readonly kind: string;
  readonly table: "messages" | "turn_items" | "runs";
  readonly set: string;
}>([
  { kind: "newest message in broken JSON", table: "turn_items", set: `payload_json = '${BROKEN}'` },
  {
    kind: "newest message with no fields",
    table: "turn_items",
    set: `payload_json = '${REFUSED}'`,
  },
  { kind: "newest message with no id", table: "turn_items", set: setInPayload("$.messageId", "7") },
  {
    kind: "newest message with refused files",
    table: "turn_items",
    set: setInPayload("$.attachments", "7"),
  },
  {
    kind: "newest message with an unreadable time",
    table: "turn_items",
    set: setInPayload("$.updatedAt", "'nonsense'"),
  },
  { kind: "message in broken JSON", table: "messages", set: `payload_json = '${BROKEN}'` },
  { kind: "message with an unreadable time", table: "messages", set: "updated_at = 'nonsense'" },
  {
    kind: "run given up at an unreadable time",
    table: "runs",
    set: setInPayload("$.continuationGivenUpAt", "'nonsense'"),
  },
])("a read of the projections lists every thread past a $kind", ({ table, set }) =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const threadIds = [ThreadId.make("thread:healthy"), ThreadId.make("thread:damaged")];
    for (const threadId of threadIds) {
      yield* createThread(threadId, { worktreePath: "/folder" });
      yield* storeTurn(threadId);
    }
    yield* sql`UPDATE ${sql(storedRecordSqlName(table))} SET ${sql.literal(set)}
      WHERE thread_id = 'thread:damaged'`;
    const options = [{}, { worktreePath: "/folder" }, { threadIds }];
    for (const option of options) {
      const { threads } = yield* projections.getShellSnapshot(option);
      assert.sameMembers(
        threads.map((thread) => thread.id),
        threadIds,
      );
      const healthy = threads.find((thread) => thread.id === threadIds[0]);
      assert.equal(healthy?.latestVisibleMessage?.text, "Answer 1");
    }
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each(DAMAGED)("starts and reads usage limits past $kind", ({ payload }) =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const recovery = yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService;
    const sql = yield* SqlClient.SqlClient;
    const limited = Effect.fnUntraced(function* (name: string) {
      const threadId = ThreadId.make(`thread:${name}`);
      yield* createThread(threadId);
      yield* failTurn(threadId);
      return threadId;
    });
    const healthy = yield* limited("healthy");
    for (const name of ["runs", "turn_items", "provider_sessions"] as const) {
      yield* damage(name, yield* limited(name), payload);
    }
    const lostRow = yield* limited("threads");
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json = ${payload}
      WHERE thread_id = ${lostRow}`;

    const now = yield* DateTime.now;
    const limits = { now, autoResume: true, snooze: true };
    const read = Effect.gen(function* () {
      const all = yield* projections.getLimitRecoveryCandidates(limits);
      const active = yield* projections.getLimitRecoveryCandidates({
        ...limits,
        activeLimitsOnly: true,
      });
      return [all, active].map((threads) => threads.map((thread) => thread.id));
    });
    for (const found of yield* read) {
      assert.include(found, healthy);
      // Nothing tells whether a thread without its row may go on.
      assert.notInclude(found, lostRow);
    }
    // The start of a server reads the limits before it recovers any thread.
    yield* recovery.recover;
    for (const found of yield* read) assert.include(found, healthy);
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each(DAMAGED)("reads every thread past a session with $kind", ({ payload }) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const bad = ThreadId.make("thread:bad");
    const healthy = ThreadId.make("thread:healthy");
    for (const threadId of [bad, healthy]) {
      yield* createThread(threadId);
      yield* storeTurn(threadId);
    }
    yield* damage("provider_sessions", bad, payload);

    // The storage sweep reads this list without the orchestrator, so nothing heals for it.
    const listed = yield* projections.getShellSnapshot();
    assert.sameMembers(
      listed.threads.map((thread) => thread.id),
      [bad, healthy],
    );
    // The folder of the session is unknown, so a restore of files has to wait for the heal.
    const failure = yield* Effect.flip(projections.getLiveSessionCwds());
    assert.isTrue(isUndecodableRecord(failure));
    assert.deepEqual(threadsNamedBy(failure), [bad]);
    const healed = yield* orchestrator.withHealing(healthy, projections.getLiveSessionCwds());
    assert.isFalse(healed.has(bad));
  }).pipe(Effect.provide(layerTest)),
);

const damageRecord = Effect.fnUntraced(function* (
  name: StoredRecordName,
  id: string,
  payload = REFUSED,
) {
  const sql = yield* SqlClient.SqlClient;
  const changed = yield* sql`
    UPDATE ${sql(storedRecordSqlName(name))} SET payload_json = ${payload}
    WHERE ${sql(storedRecordTable(name).id)} = ${id} RETURNING 1
  `;
  assert.equal(changed.length, 1);
});

const fork = Effect.fnUntraced(function* (source: ThreadId, target: ThreadId, runId: RunId) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "thread.fork",
    commandId: CommandId.make(`fork:${target}`),
    sourceThreadId: source,
    targetThreadId: target,
    sourcePoint: { type: "run", runId },
    createdBy: "user",
    creationSource: "web",
  });
});

it.effect("stops the turn that needed the record, holds the queue and grants nothing", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const recovery = yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService;
    const threadId = ThreadId.make("thread:working");
    yield* createThread(threadId);
    const ids = yield* storeTurn(threadId, 1, "running");
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("queue"),
      threadId,
      messageId: MessageId.make("message:queued"),
      text: "Then this",
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "user",
      creationSource: "web",
    });
    yield* damageRecord("turn_items", ids.answerItem);

    const check = Effect.gen(function* () {
      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(
        projection.runs.map((run) => [run.status, run.queueHeld ?? false]),
        [
          ["interrupted", false],
          ["queued", true],
        ],
      );
      assert.equal(projection.thread.runtimeMode, "approval-required");
      assert.isFalse(projection.turnItems.some((item) => item.status === "running"));
      assert.equal((yield* healNotes(threadId)).length, 1);
    });
    yield* check;
    yield* recovery.recover;
    yield* orchestrator.resumeQueuedRuns;
    yield* check;
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each(["completed", "running"] as const)(
  "names the agent turn that it sets aside on the attempt of a %s run",
  (status) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("thread:named");
      yield* createThread(threadId);
      const ids = yield* storeTurn(threadId, 1, status);
      const turnId = yield* damage("provider_turns", threadId, REFUSED);

      const { attempts, providerTurns } = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(providerTurns, []);
      assert.deepEqual(
        attempts.map((attempt) => [attempt.id, attempt.status, attempt.providerTurnId]),
        [[ids.attempt, status === "running" ? "interrupted" : status, ProviderTurnId.make(turnId)]],
      );
      const [note] = yield* healNotes(threadId);
      assert.include(
        note?.message,
        "This version could not read 1 agent turn of this thread. It is hidden here and kept in the database.",
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  { name: "the turn that it started from", damaged: [2], shown: ["Question 1", "Question 3"] },
  { name: "every turn", damaged: [1, 2], shown: ["Question 3"] },
])("a fork opens and goes on after its deleted source lost $name", ({ damaged, shown }) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const source = ThreadId.make("thread:source");
    const target = ThreadId.make("thread:fork");
    yield* createThread(source);
    yield* storeTurn(source, 1);
    yield* storeTurn(source, 2);
    yield* fork(source, target, turnIds(source, 2).run);
    yield* storeTurn(target, 3);
    yield* orchestrator.dispatch({
      type: "thread.delete",
      commandId: CommandId.make("delete-source"),
      threadId: source,
    });
    for (const ordinal of damaged) {
      yield* damageRecord("run_attempts", turnIds(source, ordinal).attempt);
    }
    yield* damageRecord("nodes", turnIds(target, 3).node, BROKEN);

    const projection = yield* orchestrator.getThreadProjection(target);
    assert.deepEqual(
      projection.visibleTurnItems.flatMap(({ item }) =>
        item.type === "user_message" ? [item.text] : [],
      ),
      shown,
    );
    const hidden = `${damaged.length * 2} messages`;
    assert.isTrue((yield* healNotes(target)).some((note) => note.message.includes(hidden)));
    yield* send(target);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("sets aside in an imported home what it would rebuild elsewhere", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:imported");
    yield* createThread(threadId);
    const ids = yield* storeTurn(threadId);
    yield* markImportedHome();
    yield* damageRecord("messages", ids.answer);
    const projection = yield* orchestrator.getThreadProjection(threadId);
    assert.deepEqual(
      projection.messages.map((message) => message.id),
      [ids.message],
    );
    assert.equal((yield* originals(threadId, "messages")).length, 1);
    yield* damageThread(threadId);
    const { thread } = yield* orchestrator.getThreadProjection(threadId);
    assert.isTrue(thread.importedCopy);
    assert.deepEqual(blockingUnreadableFields(thread), []);
    assert.equal(yield* refusalOf(threadId), "Failure");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("starts a new conversation with the history once its session went", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:session");
    yield* createThread(threadId);
    const ids = yield* storeTurn(threadId);
    yield* damageRecord("provider_sessions", ids.session);
    yield* send(threadId);
    const projection = yield* orchestrator.getThreadProjection(threadId);
    const run = projection.runs.at(-1);
    assert.equal(run?.ordinal, 2);
    assert.notEqual(run?.providerThreadId, ids.conversation);
    assert.deepEqual(historyFor(projection, run), WHOLE_HISTORY);
    assert.isTrue((yield* healNotes(threadId))[0]?.message.includes("new agent session"));

    // The next session can take the id of the one that went, and a later heal must leave it alone.
    yield* storeTurn(threadId, 3);
    yield* damageRecord("nodes", ids.node);
    const later = yield* orchestrator.getThreadProjection(threadId);
    assert.isTrue(later.providerThreads.some((thread) => thread.id === ids.conversation));
  }).pipe(Effect.provide(layerTest)),
);

it.effect("gives no number of a turn that was set aside to a new one", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:numbers");
    yield* createThread(threadId);
    yield* storeTurn(threadId, 1);
    const newest = yield* storeTurn(threadId, 2);
    const positions = yield* sql<{ readonly ordinal: number }>`
      SELECT ordinal FROM orchestration_v2_turn_item_positions
      WHERE turn_item_id IN ${sql.in([newest.messageItem, newest.answerItem])}
    `;
    yield* damageRecord("run_attempts", newest.attempt);
    yield* send(threadId);
    const projection = yield* orchestrator.getThreadProjection(threadId);
    assert.deepEqual(
      projection.runs.map((run) => run.ordinal),
      [1, 3],
    );
    const taken = new Set(positions.map((position) => position.ordinal));
    assert.equal(taken.size, 2);
    assert.isFalse(projection.turnItems.some((item) => taken.has(item.ordinal)));
  }).pipe(Effect.provide(layerTest)),
);

it.effect("changes nothing when the original cannot be kept, and heals once it can", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:no-copy");
    yield* createThread(threadId);
    const ids = yield* storeTurn(threadId);
    yield* damageRecord("nodes", ids.node);
    yield* sql`
      CREATE TRIGGER refuse_copy BEFORE INSERT ON fork_healed_records
      BEGIN SELECT RAISE(ABORT, 'no room'); END
    `;
    const events = sql`SELECT count(*) AS count FROM orchestration_events`;
    const before = yield* events;
    assert.isTrue(Exit.isFailure(yield* Effect.exit(orchestrator.getThreadProjection(threadId))));
    assert.deepEqual(yield* events, before);
    assert.deepEqual(
      yield* sql`SELECT payload_json FROM orchestration_v2_projection_nodes WHERE node_id = ${ids.node}`,
      [{ payload_json: REFUSED }],
    );
    yield* sql`DROP TRIGGER refuse_copy`;
    yield* orchestrator.getThreadProjection(threadId);
    assert.equal((yield* healNotes(threadId)).length, 1);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a different build puts back the finished originals that it can read, once", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:put-back");
    // As if the first build had refused rows that were whole.
    const faulty = Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* createThread(threadId);
      const first = yield* storeTurn(threadId, 1);
      const second = yield* storeTurn(threadId, 2, "running");
      const rows = yield* sql<{ readonly id: string; readonly payload_json: string }>`
        SELECT attempt_id AS id, payload_json FROM orchestration_v2_projection_run_attempts
        WHERE run_id IN ${sql.in([first.run, second.run])}
      `;
      yield* damageRecord("run_attempts", first.attempt);
      yield* damageRecord("run_attempts", second.attempt);
      assert.deepEqual((yield* orchestrator.getThreadProjection(threadId)).runs, []);
      for (const row of rows) {
        yield* sql`
          UPDATE fork_healed_records SET payload_json = ${row.payload_json}
          WHERE record_id = ${row.id}
        `;
      }
      yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual((yield* orchestrator.getThreadProjection(threadId)).runs, []);
      return first;
    });
    const first = yield* faulty.pipe(Effect.provide(serverOf("a")));
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const store = yield* OrchestrationEventStore.OrchestrationEventStore;
      const afterSequence = yield* store.latestAgentSequence(threadId);
      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(
        projection.runs.map((run) => [run.id, run.status]),
        [[first.run, "completed"]],
      );
      const resumed = yield* subscribeOrchestrationV2Thread({
        threadId,
        afterSequence,
        requestCompletionMarker: true,
      }).pipe(
        Stream.unwrap,
        Stream.takeUntil((item) => item.kind === "synchronized"),
        Stream.runCollect,
      );
      assert.deepEqual(
        resumed.flatMap((item) =>
          item.kind === "snapshot" ? [item.projection.runs.map((run) => run.id)] : [],
        ),
        [[first.run]],
      );
      assert.deepEqual(
        projection.messages.map((message) => message.id),
        [first.message, first.answer],
      );
      assert.equal((yield* healNotes(threadId)).length, 2);
      assert.equal((yield* originals(threadId, "runs")).length, 1);
    }).pipe(Effect.provide(serverOf("b")));
    yield* Orchestrator.OrchestratorV2.use((orchestrator) =>
      orchestrator.getThreadProjection(threadId),
    ).pipe(Effect.andThen(healNotes(threadId)), Effect.provide(serverOf("c")), (read) =>
      Effect.map(read, (notes) => assert.equal(notes.length, 2)),
    );
  }).pipe(Effect.provide(layerDatabase)),
);

it.effect("a client at the newest event before a heal gets a snapshot, connected or not", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const store = yield* OrchestrationEventStore.OrchestrationEventStore;
    const source = ThreadId.make("thread:viewed");
    const target = ThreadId.make("thread:viewed-fork");
    yield* createThread(source);
    const ids = yield* storeTurn(source);
    yield* fork(source, target, ids.run);

    const healed = (items: ReadonlyArray<OrchestrationV2ThreadStreamItem>) =>
      items.flatMap((item) =>
        item.kind === "snapshot"
          ? [item.projection.turnItems.filter((turnItem) => isHealNoteId(turnItem.id)).length]
          : [],
      );
    const clients = yield* Effect.forEach([source, target], (threadId) =>
      Effect.gen(function* () {
        const afterSequence = yield* store.latestAgentSequence(threadId);
        const subscribe = subscribeOrchestrationV2Thread({
          threadId,
          afterSequence,
          requestCompletionMarker: true,
        });
        const synchronized = yield* Deferred.make<void>();
        const connected = yield* subscribe.pipe(
          Stream.unwrap,
          Stream.tap((item) =>
            item.kind === "synchronized" ? Deferred.succeed(synchronized, undefined) : Effect.void,
          ),
          Stream.takeUntil((item) => item.kind === "snapshot"),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* Deferred.await(synchronized);
        return { connected, subscribe };
      }),
    );

    yield* damageRecord("nodes", ids.node);
    yield* orchestrator.getThreadProjection(source);
    for (const { connected, subscribe } of clients) {
      assert.deepEqual(healed(yield* Fiber.join(connected)), [1]);
      const resumed = yield* subscribe.pipe(
        Stream.unwrap,
        Stream.takeUntil((item) => item.kind === "synchronized"),
        Stream.runCollect,
      );
      assert.deepEqual(healed(resumed), [1]);
    }
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("a client that resumes at another build gets how that build reads the thread", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:other-build");
    const resume = (eventLogId: string) =>
      Effect.gen(function* () {
        const store = yield* OrchestrationEventStore.OrchestrationEventStore;
        const items = yield* subscribeOrchestrationV2Thread({
          threadId,
          afterSequence: yield* store.latestAgentSequence(threadId),
          eventLogId,
          requestCompletionMarker: true,
        }).pipe(
          Stream.unwrap,
          Stream.takeUntil((item) => item.kind === "synchronized"),
          Stream.runCollect,
        );
        return items.flatMap((item) =>
          item.kind === "snapshot" ? [item.projection.thread.unreadableFields] : [],
        );
      });
    const { eventLogId } = yield* Effect.gen(function* () {
      yield* createThread(threadId);
      return yield* OrchestrationEventStore.OrchestrationEventStore;
    }).pipe(Effect.provide(serverOf("a")));
    // Stands for a value that only the first build knows. No event is stored.
    yield* damageThread(threadId, "toolOverrides");
    const other = yield* Effect.gen(function* () {
      const store = yield* OrchestrationEventStore.OrchestrationEventStore;
      assert.deepEqual(yield* resume(eventLogId), [["toolOverrides"]]);
      assert.deepEqual(yield* resume(store.eventLogId), []);
      return store.eventLogId;
    }).pipe(Effect.provide(serverOf("b")));
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      UPDATE orchestration_v2_projection_threads
      SET payload_json = json_remove(payload_json, '$.toolOverrides') WHERE thread_id = ${threadId}
    `;
    assert.deepEqual(yield* resume(other).pipe(Effect.provide(serverOf("a"))), [undefined]);
  }).pipe(Effect.provide(layerDatabase)),
);

it.effect("ends the work of a delegated task set aside by an effect that this cancels", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sql = yield* SqlClient.SqlClient;
    const parent = ThreadId.make("thread:parent");
    yield* createThread(parent);
    const ids = yield* storeTurn(parent, 1, "running");
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make("delegate"),
      parentThreadId: parent,
      parentRunId: ids.run,
      parentNodeId: ids.node,
      task: "Review",
      modelSelection: TEST_MODEL_SELECTION,
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "agent",
      creationSource: "mcp",
    });
    const [task] = yield* sql<{ readonly subagent_id: string; readonly child_thread_id: string }>`
      SELECT subagent_id, child_thread_id FROM orchestration_v2_projection_subagents
    `;
    assert.isDefined(task);
    const child = ThreadId.make(task.child_thread_id);
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    yield* (yield* EventSink.EventSinkV2).writeWithEffects({
      events: [],
      effects: [
        {
          id: "effect:healing",
          commandId: CommandId.make("title"),
          threadId: parent,
          request: { type: "provider-session.apply-thread-title", title: "New" },
        },
      ],
    });
    yield* damageRecord("subagents", task.subagent_id);
    // The worker ends an effect so, and a heal cancels the one that runs it.
    yield* Effect.raceFirst(
      orchestrator.getThreadProjection(parent),
      outbox.awaitCancellation("effect:healing"),
    );
    const { runs } = yield* orchestrator.getThreadProjection(child);
    assert.isFalse(runs.some((run) => ["starting", "running"].includes(run.status)));
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a delegated task that ends updates a parent with an unreadable record", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sql = yield* SqlClient.SqlClient;
    const parent = ThreadId.make("thread:waiting-parent");
    yield* createThread(parent);
    const ids = yield* storeTurn(parent, 1, "running");
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make("delegate-two"),
      parentThreadId: parent,
      parentRunId: ids.run,
      parentNodeId: ids.node,
      task: "Review",
      modelSelection: TEST_MODEL_SELECTION,
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "agent",
      creationSource: "mcp",
    });
    const [task] = yield* sql<{ readonly child_thread_id: string }>`
      SELECT child_thread_id FROM orchestration_v2_projection_subagents
    `;
    assert.isDefined(task);
    const child = ThreadId.make(task.child_thread_id);
    const run = (yield* orchestrator.getThreadProjection(child)).runs[0]!;
    const now = yield* DateTime.now;
    yield* damageRecord("runs", ids.run);
    yield* (yield* EventSink.EventSinkV2).write({
      events: [
        runEvent("event:child:ended", "run.updated", {
          ...run,
          status: "failed",
          completedAt: now,
        }),
      ],
    });
    yield* orchestrator.streamDomainEventsFrom(0).pipe(
      Stream.filter(
        (event) =>
          event.type === "subagent.updated" &&
          event.threadId === parent &&
          event.payload.status === "failed",
      ),
      Stream.take(1),
      Stream.runDrain,
    );
    assert.equal((yield* originals(parent, "runs")).length, 1);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a heal offers the result of a task whose offer was lost after its wake was stored", () =>
  Effect.gen(function* () {
    const offered: Array<ProviderContinuationRequest["delegatedCompletion"]> = [];
    const layerOffers = Layer.succeed(ProviderContinuationRequests, {
      offer: (request) => Effect.sync(() => void offered.push(request.delegatedCompletion)),
      take: Effect.never,
    });
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const parent = ThreadId.make("thread:owed-parent");
      yield* createThread(parent);
      const ids = yield* storeTurn(parent, 1, "running");
      yield* orchestrator.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("delegate-owed"),
        parentThreadId: parent,
        parentRunId: ids.run,
        parentNodeId: ids.node,
        task: "Review",
        modelSelection: TEST_MODEL_SELECTION,
        runtimeMode: "full-access",
        interactionMode: "default",
        createdBy: "agent",
        creationSource: "mcp",
      });
      const now = yield* DateTime.now;
      yield* (yield* EventSink.EventSinkV2).write({
        events: [turnEnded(parent, now, "completed")],
      });
      const { runs, subagents } = yield* orchestrator.getThreadProjection(parent);
      const run = runs[0]!;
      const task = subagents[0]!;
      const wake = MessageId.make("message:owed-wake");
      yield* (yield* EventSink.EventSinkV2).writeWithEffects({
        effects: [],
        updateDelegatedCompletionOnly: true,
        events: [
          {
            id: EventId.make("event:owed:task"),
            type: "subagent.updated",
            threadId: parent,
            occurredAt: now,
            payload: {
              ...task,
              status: "completed",
              result: "Done",
              completedAt: now,
              completionDelivery: { state: "claimed", observedByRunId: null },
            },
          },
          runEvent("event:owed:run", "run.updated", {
            ...run,
            delegatedCompletion: {
              disposition: "open",
              nextGeneration: 2,
              delivery: { generation: 1, messageId: wake, taskIds: [task.id] },
            },
          }),
        ],
      });
      yield* damageRecord("provider_threads", ids.conversation);
      yield* orchestrator.getThreadProjection(parent);
      assert.deepEqual(offered, [{ parentRunId: ids.run, generation: 1, messageId: wake }]);
    }).pipe(Effect.provide(serverOf("a", adapter, layerOffers)));
  }).pipe(Effect.provide(layerDatabase)),
);

it.effect("delivers once a message that is sent while its thread heals", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:concurrent");
    yield* createThread(threadId);
    const ids = yield* storeTurn(threadId);
    yield* damageRecord("nodes", ids.node);
    const [, first, second] = yield* Effect.all(
      [orchestrator.getThreadProjection(threadId), send(threadId), send(threadId)],
      { concurrency: "unbounded" },
    );
    assert.equal(first.sequence, second.sequence);
    const projection = yield* orchestrator.getThreadProjection(threadId);
    assert.equal(projection.messages.filter((message) => message.text === "Go on").length, 1);
    assert.equal(projection.runs.length, 2);
    assert.equal((yield* healNotes(threadId)).length, 1);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a command to a side chat heals while its parent is deleted", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const parent = ThreadId.make("thread:side-parent");
    const side = ThreadId.make("thread:side");
    yield* createThread(parent);
    const ids = yield* storeTurn(parent);
    yield* orchestrator.dispatch({
      type: "thread.fork",
      commandId: CommandId.make("side-chat"),
      sourceThreadId: parent,
      targetThreadId: side,
      sourcePoint: { type: "run", runId: ids.run },
      sideChat: true,
      createdBy: "user",
      creationSource: "web",
    });
    yield* storeTurn(side, 2);
    yield* damageRecord("nodes", ids.node);
    yield* damageRecord("nodes", turnIds(side, 2).node);
    const [, deleted] = yield* Effect.all(
      [
        Effect.exit(send(side)),
        Effect.exit(
          orchestrator.dispatch({
            type: "thread.delete",
            commandId: CommandId.make("delete-parent"),
            threadId: parent,
          }),
        ),
      ],
      { concurrency: "unbounded" },
    );
    assert.isTrue(Exit.isSuccess(deleted), String(deleted));
  }).pipe(Effect.provide(layerTest)),
);

const decodeText = Schema.decodeUnknownResult(Schema.String);
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

it("heals only for a stored value", () => {
  const read = (cause: unknown) =>
    new ProjectionStore.ProjectionStoreReadError({ threadId: ThreadId.make("thread"), cause });
  const refused = decodeText(1);
  assert.isTrue(Result.isFailure(refused));
  if (!Result.isFailure(refused)) return;
  assert.isTrue(isUndecodableRecord(read(refused.failure)));
  assert.isFalse(isUndecodableRecord(refused.failure));
  for (const message of ["database is locked", "database or disk is full", "disk I/O error"]) {
    const reason = new SqlError.UnknownError({ cause: new Error(message) });
    assert.isFalse(isUndecodableRecord(read(new SqlError.SqlError({ reason }))));
  }
  const reason = new SqlError.UnknownError({ cause: new Error("malformed JSON") });
  assert.isTrue(isUndecodableRecord(read(new SqlError.SqlError({ reason }))));
});

/** Stores a value that the field's contract refuses, or JSON that will not parse for no field. */
const damageThread = Effect.fnUntraced(function* (
  threadId: ThreadId,
  field?: string,
  value: number | string = 7,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* field === undefined
    ? sql`UPDATE orchestration_v2_projection_threads SET payload_json = ${BROKEN}
        WHERE thread_id = ${threadId}`
    : sql`UPDATE orchestration_v2_projection_threads
        SET payload_json = json_set(payload_json, ${`$.${field}`}, ${value})
        WHERE thread_id = ${threadId}`;
});

const threadPayload = Effect.fnUntraced(function* (threadId: ThreadId) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly payload_json: string }>`
    SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
  `;
  return row?.payload_json;
});

const refusalOf = (threadId: ThreadId) =>
  Effect.map(Effect.result(send(threadId)), (sent) => {
    if (
      sent._tag !== "Failure" ||
      sent.failure._tag !== "OrchestratorThreadFieldsUnreadableError"
    ) {
      return sent._tag;
    }
    // A person reads the message, so it holds no field name such as `toolOverrides`.
    assert.notMatch(sent.failure.message, /[a-z][A-Z]|: \./);
    return sent.failure.fields;
  });

type ProjectionReads = ProjectionStore.ProjectionStoreV2["Service"];
type ReadOfEveryThread = {
  [Name in keyof ProjectionReads]-?: ProjectionReads[Name] extends (
    ...args: infer Args
  ) => Effect.Effect<unknown, unknown>
    ? [] extends Args
      ? Name
      : never
    : ProjectionReads[Name] extends Effect.Effect<unknown, unknown>
      ? Name
      : never;
}[keyof ProjectionReads];
type AnyRead = Effect.Effect<unknown, ProjectionStore.ProjectionStoreV2Error>;

/** A read that takes no thread is over all of them, and has to be named here to compile. */
const readsOfEveryThread = (projections: ProjectionReads, healthy: ThreadId, now: DateTime.Utc) =>
  ({
    getAgentAwarenessSnapshot: projections.getAgentAwarenessSnapshot(),
    getShellSnapshot: projections.getShellSnapshot(),
    getPendingHandoffSnapshot: projections.getPendingHandoffSnapshot(),
    listActiveSubagentThreadIds: projections.listActiveSubagentThreadIds(),
    countThreads: projections.countThreads(),
    listActiveShellIndex: projections.listActiveShellIndex(),
    listActiveThreads: projections.listActiveThreads(),
    readShellSnapshot: Effect.flatten(projections.readShellSnapshot()),
    getSettlementCandidates: projections.getSettlementCandidates(),
    getThreadsToSettleWhenFinished: projections.getThreadsToSettleWhenFinished,
    getThreadsWithPullRequests: projections.getThreadsWithPullRequests(),
    getThreadWorktreePaths: projections.getThreadWorktreePaths(),
    getOpenRemoteDelegatedTasks: projections.getOpenRemoteDelegatedTasks,
    listOpenProviderSessions: projections.listOpenProviderSessions(),
    getLiveSessionCwds: projections.getLiveSessionCwds(),
    getCheckpointScopeCwds: projections.getCheckpointScopeCwds(),
    endDeletedThreadProviderWork: projections.endDeletedThreadProviderWork,
    getUnreadableThreadIds: projections.getUnreadableThreadIds(),
    getThreadsToRetry: projections.getThreadsToRetry(),
    // These take a value, but still read every thread.
    getPullRequestSnapshot: projections.getPullRequestSnapshot({}),
    getRestoreIsolationThreads: projections.getRestoreIsolationThreads(healthy, "/healthy"),
    getLimitRecoveryWakeAt: projections.getLimitRecoveryWakeAt(now),
    listOlderSettledThreads: projections.listOlderSettledThreads({
      before: { settledAt: DateTime.formatIso(now) },
      limit: 0,
    }),
  }) satisfies Record<ReadOfEveryThread, AnyRead> & Record<string, AnyRead>;

const DAMAGE_OF_OTHERS: ReadonlyArray<{
  readonly kind: string;
  readonly fields: ReadonlyArray<string | undefined>;
  readonly value?: string;
  readonly payload?: string;
}> = [
  { kind: "a number in each thread field", fields: THREAD_FIELDS },
  { kind: "a word in each thread field", fields: THREAD_FIELDS, value: "nonsense" },
  { kind: "a refused value in each table", fields: [], payload: REFUSED },
  { kind: "broken JSON in each table and thread row", fields: [undefined], payload: BROKEN },
];

it.effect.each(DAMAGE_OF_OTHERS)(
  "no read of every thread fails for the others on $kind",
  ({ fields, value, payload }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const healthy = ThreadId.make("thread:healthy");
      yield* createThread(healthy);
      for (const [index, field] of fields.entries()) {
        // A row without its id is no thread.
        if (field === "id") continue;
        const threadId = ThreadId.make(`thread:field-${index}`);
        yield* createThread(threadId);
        yield* damageThread(threadId, field, value);
      }
      for (const name of HEALED_NAMES) {
        if (payload === undefined) break;
        const threadId = ThreadId.make(`thread:table-${name}`);
        yield* createThread(threadId);
        yield* storeTurn(threadId);
        yield* Effect.exit(damage(name, threadId, payload));
      }
      // Start-up reads this through the orchestrator, which has to heal for itself.
      const settling = yield* Effect.exit(orchestrator.getThreadsToSettleWhenFinished);
      assert.isTrue(Exit.isSuccess(settling), String(settling));
      const reads = readsOfEveryThread(projections, healthy, yield* DateTime.now);
      const failures: Array<string> = [];
      for (const [name, read] of Object.entries<AnyRead>(reads)) {
        const exit = yield* Effect.exit(orchestrator.withHealing(healthy, read));
        if (Exit.isFailure(exit)) failures.push(`${name}: ${Cause.pretty(exit.cause)}`);
      }
      assert.deepEqual(failures, []);
    }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  { kind: "blank", value: "" },
  { kind: "a word", value: "nonsense" },
  { kind: "bytes", value: new Uint8Array([7]) },
])("lists every thread while a column of some holds $kind", ({ value }) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const healthy = ThreadId.make("thread:healthy");
    yield* createThread(healthy);
    const damaged: Array<ThreadId> = [];
    for (const [field, column] of Object.entries(THREAD_FIELD_COLUMNS)) {
      // Without its id a row is no thread, and these two decide which list the thread is in.
      if (["id", "archivedAt", "deletedAt"].includes(field)) continue;
      // A word is a value that these can hold, so nothing says that it is wrong.
      if (value === "nonsense" && ["projectId", "title"].includes(field)) continue;
      for (const isPayloadRead of [true, false]) {
        const threadId = ThreadId.make(`thread:${column}:${isPayloadRead}`);
        yield* createThread(threadId);
        yield* sql`UPDATE orchestration_v2_projection_threads SET ${sql.literal(column)} = ${value}
          WHERE thread_id = ${threadId}`;
        if (!isPayloadRead) yield* damageThread(threadId, field);
        damaged.push(threadId);
      }
    }

    const reads = readsOfEveryThread(projections, healthy, yield* DateTime.now);
    for (const [name, read] of Object.entries<AnyRead>(reads)) {
      const exit = yield* Effect.exit(orchestrator.withHealing(healthy, read));
      assert.isTrue(Exit.isSuccess(exit), `${name}: ${String(exit)}`);
    }
    const shells = new Map(
      (yield* orchestrator.getShellSnapshot()).threads.map((shell) => [shell.id, shell]),
    );
    const index = yield* projections.listActiveShellIndex();
    const listed = yield* projections.listActiveThreads();
    const links = yield* projections.getThreadLinkMetadata([healthy, ...damaged]);
    const titles = yield* projections.getThreadTitles([healthy, ...damaged]);
    const page = yield* projections.listActiveThreadPage({ projectId: null, cursor: 0, limit: 99 });
    assert.sameMembers(
      page.threads.map((thread) => thread.id),
      [healthy, ...damaged],
    );
    const issue = {
      tracker: IssueTrackerKind.make("github"),
      host: "github.com",
      scope: "acme/shop",
      key: "7",
    };
    const pullRequest = { host: "github.com", repository: "acme/shop", number: 7 } as const;
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json = json_set(payload_json,
      '$.issues', json(${JSON.stringify([issue])}),
      '$.pullRequests', json(${JSON.stringify([{ ...pullRequest, source: "manual", url: "https://github.com/acme/shop/pull/7" }])}))`;
    const linkedTo = {
      issue: yield* listLinkedIssueThreads(issue),
      pullRequest: yield* listLinkedPullRequestThreads(pullRequest),
    };
    for (const id of [healthy, ...damaged]) {
      const shell = shells.get(id);
      assert.isDefined(shell, id);
      if (shell === undefined) continue;
      const { projectId, title } = shell;
      assert.equal(index.find((entry) => entry.id === id)?.projectId, projectId, id);
      const entry = listed.find((thread) => thread.id === id);
      assert.deepEqual([entry?.projectId, entry?.title], [projectId, title], id);
      assert.deepEqual(links[id], { projectId, title }, id);
      assert.equal(titles[id], title, id);
      for (const [name, { threads }] of Object.entries(linkedTo)) {
        const linked = threads.find((thread) => thread.id === id);
        assert.deepEqual([linked?.projectId, linked?.title], [projectId, title], `${name} ${id}`);
      }
    }
  }).pipe(Effect.provide(layerTest)),
);

it.effect("names every thread whose folder cannot be read, and no other", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const stored = [
      ["null", "null"],
      ["path", '"/folder"'],
      ["number", "7"],
      ["flag", "false"],
      ["object", "{}"],
      ["empty", '""'],
      ["spaces", '"  "'],
      ["newline", '"\\n"'],
    ] as const;
    for (const [name, value] of stored) {
      const threadId = ThreadId.make(`thread:${name}`);
      yield* createThread(threadId);
      yield* sql`UPDATE orchestration_v2_projection_threads
        SET payload_json = json_set(payload_json, '$.worktreePath', json(${value}))
        WHERE thread_id = ${threadId}`;
    }
    const missing = ThreadId.make("thread:missing");
    yield* createThread(missing);
    yield* sql`UPDATE orchestration_v2_projection_threads
      SET payload_json = json_remove(payload_json, '$.worktreePath') WHERE thread_id = ${missing}`;

    const shells = (yield* projections.getShellSnapshot()).threads;
    const expected = shells.flatMap((shell) => {
      const isUnreadable = shell.unreadableFields?.includes("worktreePath") === true;
      if (!isUnreadable && shell.worktreePath === null) return [];
      return [[shell.id, isUnreadable ? null : shell.worktreePath]];
    });
    assert.lengthOf(shells, stored.length + 1);
    const byId = (rows: ReadonlyArray<ReadonlyArray<string | null>>) =>
      rows.toSorted((a, b) => String(a[0]).localeCompare(String(b[0])));
    const paths = () =>
      Effect.map(projections.getThreadWorktreePaths(), (rows) =>
        byId(rows.map((row) => [row.threadId, row.worktreePath])),
      );
    assert.deepEqual(yield* paths(), byId(expected));

    yield* damageThread(missing);
    assert.deepEqual(yield* paths(), byId(expected));
  }).pipe(Effect.provide(layerTest)),
);

it.effect("refuses the stand-in for an unreadable folder as a thread's folder", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:refused-folder");
    yield* createThread(threadId);
    const { thread } = yield* orchestrator.getThreadProjection(threadId);
    const create = yield* Effect.exit(
      orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-in-stand-in"),
        threadId: ThreadId.make("thread:in-stand-in"),
        projectId: thread.projectId,
        title: "In the stand-in",
        modelSelection: TEST_MODEL_SELECTION,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: UNREADABLE_WORKTREE_PATH,
        createdBy: "user",
        creationSource: "web",
      }),
    );
    assert.include(String(create), "folder cannot be read");
    const update = yield* Effect.exit(
      orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("set-stand-in"),
        threadId,
        worktreePath: UNREADABLE_WORKTREE_PATH,
      }),
    );
    assert.include(String(update), "folder cannot be read");
    assert.isNull((yield* orchestrator.getThreadProjection(threadId)).thread.worktreePath);
  }).pipe(Effect.provide(layerTest)),
);

const settings = (threadId: ThreadId, worktreePath: string | null) => {
  const base = (name: string) => ({ threadId, commandId: CommandId.make(`${name}:${threadId}`) });
  return [
    { ...base("folder"), type: "thread.metadata.update", branch: "main", worktreePath },
    { ...base("model"), type: "thread.model-selection.set", modelSelection: TEST_MODEL_SELECTION },
    { ...base("tools"), type: "thread.tool-overrides.set", toolOverrides: {} },
  ] satisfies ReadonlyArray<OrchestrationV2Command>;
};

it.effect("reads a thread without the field that its row holds a refused value of", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    for (const field of THREAD_FIELDS) {
      // A row without its id is no thread, so nothing of it is read.
      if (field === "id") continue;
      const threadId = ThreadId.make(`thread:${field}`);
      yield* createThread(threadId);
      yield* storeTurn(threadId);
      yield* damageThread(threadId, field);
      const damaged = yield* threadPayload(threadId);

      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(projection.thread.id, threadId, field);
      assert.isTrue(
        (yield* orchestrator.getShellSnapshot()).threads.some((shell) => shell.id === threadId),
        field,
      );
      assert.equal(yield* threadPayload(threadId), damaged, field);

      const blocking = blockingUnreadableFields(projection.thread);
      if (blocking.length === 0) {
        assert.equal(yield* refusalOf(threadId), "Success", field);
        continue;
      }
      assert.deepEqual(blocking, [field]);
      assert.deepEqual(yield* refusalOf(threadId), [field]);
      if (!canSetUnreadableFields(projection.thread)) continue;
      for (const command of settings(threadId, null)) yield* orchestrator.dispatch(command);
      assert.equal(yield* refusalOf(threadId), "Success", field);
    }
  }).pipe(Effect.provide(layerTest)),
);

/** Removes the thread's event after its newest own one, as pruning old history does. */
const pruneLaterEvent = Effect.fnUntraced(function* (threadId: ThreadId) {
  const sql = yield* SqlClient.SqlClient;
  const pruned = yield* sql`
    DELETE FROM orchestration_events WHERE sequence = (
      SELECT MIN(sequence) FROM orchestration_events
      WHERE stream_id = ${threadId} AND event_type NOT LIKE 'thread.%'
    ) RETURNING 1
  `;
  assert.equal(pruned.length, 1);
});

const TOOLS = { skills: { review: false } };

const LOST_ROWS = [
  { kind: "JSON that will not parse", field: undefined },
  { kind: "no id of its own", field: "id" },
];

it.effect.each(LOST_ROWS)("a thread row with $kind comes back from its events", ({ field }) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:recovered");
    yield* createThread(threadId);
    for (const command of settings(threadId, "/folder")) yield* orchestrator.dispatch(command);
    yield* storeTurn(threadId, 1, "running");
    const before = (yield* orchestrator.getThreadProjection(threadId)).thread;
    yield* damageThread(threadId, field);
    const damaged = yield* threadPayload(threadId);

    const { thread, runs } = yield* orchestrator.getThreadProjection(threadId);
    assert.deepInclude(thread, {
      title: before.title,
      runtimeMode: before.runtimeMode,
      modelSelection: before.modelSelection,
      branch: "main",
      worktreePath: "/folder",
    });
    assert.deepEqual(blockingUnreadableFields(thread), []);
    assert.deepEqual(
      runs.map((run) => run.status),
      ["interrupted"],
    );
    assert.deepEqual(
      (yield* originals(threadId, "threads")).map((original) => original.payload_json),
      [damaged],
    );
    assert.equal((yield* healNotes(threadId)).length, 1);
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  { kind: "never had tool settings", hasTools: false },
  { kind: "had tool settings", hasTools: true },
])("a lost thread row asks for what pruned events told, and $kind", ({ hasTools }) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:lost");
    yield* createThread(threadId);
    if (hasTools)
      yield* orchestrator.dispatch({
        type: "thread.tool-overrides.set",
        commandId: CommandId.make("had-tools"),
        threadId,
        toolOverrides: TOOLS,
      });
    yield* storeTurn(threadId);
    yield* pruneLaterEvent(threadId);
    yield* damageThread(threadId);

    const { thread } = yield* orchestrator.getThreadProjection(threadId);
    assert.equal(thread.title, threadId);
    assert.equal(thread.runtimeMode, "approval-required");
    assert.deepEqual(blockingUnreadableFields(thread), [
      "modelSelection",
      "branch",
      "worktreePath",
      ...(hasTools ? ["toolOverrides"] : []),
    ]);
    assert.deepEqual(yield* refusalOf(threadId), blockingUnreadableFields(thread));
    for (const command of settings(threadId, null)) yield* orchestrator.dispatch(command);
    assert.equal(yield* refusalOf(threadId), "Success");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("an event of a thread that was read in part does not turn a stand-in into a value", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:stand-in");
    yield* createThread(threadId);
    yield* damageThread(threadId, "worktreePath");
    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("rename"),
      threadId,
      title: "Renamed",
    });
    yield* damageThread(threadId);
    const { thread } = yield* orchestrator.getThreadProjection(threadId);
    assert.deepInclude(thread, { title: "Renamed", modelSelection: TEST_MODEL_SELECTION });
    assert.deepEqual(blockingUnreadableFields(thread), ["worktreePath"]);
  }).pipe(Effect.provide(layerTest)),
);

/** Damages the permission mode in the row and in its column, which otherwise stands in for it. */
const loseRuntimeMode = Effect.fnUntraced(function* (threadId: ThreadId) {
  const sql = yield* SqlClient.SqlClient;
  yield* damageThread(threadId, "runtimeMode");
  yield* sql`UPDATE orchestration_v2_projection_threads SET runtime_mode = 'unknown'
    WHERE thread_id = ${threadId}`;
});

it.effect.each([{ cause: undefined }, { cause: "restart" }])(
  "setting a mode that could not be read leaves the queue to the user (held before for $cause)",
  ({ cause }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("thread:queue");
      const queued = Effect.map(orchestrator.getThreadProjection(threadId), ({ runs }) =>
        runs.find((run) => run.userMessageId === `message:queued:${threadId}`),
      );
      yield* createThread(threadId, { runtimeMode: "full-access" });
      yield* storeTurn(threadId, 1, "running");
      yield* send(threadId, "queued", { type: "queue_after_active" });
      const sink = yield* EventSink.EventSinkV2;
      const waiting = yield* queued;
      if (waiting !== undefined && cause !== undefined) {
        yield* sink.write({
          events: [
            runEvent("event:held", "run.updated", {
              ...waiting,
              queueHeld: true,
              queueHoldCause: cause,
            }),
          ],
        });
      }
      yield* loseRuntimeMode(threadId);
      yield* sink.write({ events: [turnEnded(threadId, yield* DateTime.now, "completed")] });
      assert.equal((yield* queued)?.status, "queued");
      assert.deepEqual(
        blockingUnreadableFields((yield* orchestrator.getThreadProjection(threadId)).thread),
        ["runtimeMode"],
      );

      for (const runtimeMode of ["auto-accept-edits", "approval-required"] as const) {
        yield* orchestrator.dispatch({
          type: "thread.runtime-mode.set",
          commandId: CommandId.make(`mode:${runtimeMode}`),
          threadId,
          runtimeMode,
        });
        const { thread } = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(thread.runtimeMode, runtimeMode);
        const held = yield* queued;
        assert.deepInclude(held, { status: "queued", queueHeld: true });
        assert.equal(held?.queueHoldCause, cause);
      }
      yield* orchestrator.resumeQueuedRuns;
      assert.equal((yield* queued)?.status, "queued");
      yield* orchestrator.dispatch({
        type: "queue.resume",
        commandId: CommandId.make("resume"),
        threadId,
      });
      assert.include(STARTED, String((yield* queued)?.status));
    }).pipe(Effect.provide(layerTest)),
);

/** Damages the field in the row and in its column, so that nothing tells what it was. */
const loseField = Effect.fnUntraced(function* (threadId: ThreadId, field: string, column: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* damageThread(threadId, field);
  yield* sql`UPDATE orchestration_v2_projection_threads SET ${sql(column)} = ''
    WHERE thread_id = ${threadId}`;
});

const REPAIRS: ReadonlyArray<{
  readonly field: string;
  readonly set: (base: {
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
  }) => OrchestrationV2Command;
}> = [
  {
    field: "worktreePath",
    set: (base) => ({ ...base, type: "thread.metadata.update", worktreePath: null }),
  },
  { field: "branch", set: (base) => ({ ...base, type: "thread.metadata.update", branch: null }) },
  {
    field: "modelSelection",
    set: (base) => ({
      ...base,
      type: "thread.model-selection.set",
      modelSelection: TEST_MODEL_SELECTION,
    }),
  },
  {
    field: "interactionMode",
    set: (base) => ({ ...base, type: "thread.interaction-mode.set", interactionMode: "default" }),
  },
  {
    field: "toolOverrides",
    set: (base) => ({ ...base, type: "thread.tool-overrides.set", toolOverrides: {} }),
  },
  {
    field: "toolOverrides",
    set: (base) => ({ ...base, type: "thread.tool-overrides.set", toolOverrides: TOOLS }),
  },
];

it.effect.each(REPAIRS)(
  "a queued message does not block setting $field, and waits after it",
  ({ field, set }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sink = yield* EventSink.EventSinkV2;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("thread:repair");
      const state = Effect.map(orchestrator.getThreadProjection(threadId), (projection) => ({
        blocking: blockingUnreadableFields(projection.thread),
        queued: projection.runs.find((run) => run.userMessageId === `message:queued:${threadId}`),
      }));
      yield* createThread(threadId);
      yield* storeTurn(threadId, 1, "running");
      yield* send(threadId, "queued", { type: "queue_after_active" });
      yield* damageThread(threadId, field);
      // The column otherwise stands in for the mode.
      yield* sql`UPDATE orchestration_v2_projection_threads SET interaction_mode = 'unknown'
      WHERE thread_id = ${threadId} AND ${field} = 'interactionMode'`;
      yield* sink.write({ events: [turnEnded(threadId, yield* DateTime.now, "completed")] });
      assert.deepEqual((yield* state).blocking, [field]);

      yield* orchestrator.dispatch(set({ commandId: CommandId.make("repair"), threadId }));
      const repaired = yield* state;
      assert.deepEqual(repaired.blocking, []);
      assert.deepInclude(repaired.queued, { status: "queued", queueHeld: true });
      yield* orchestrator.dispatch({
        type: "queue.resume",
        commandId: CommandId.make("resume"),
        threadId,
      });
      assert.include(STARTED, String((yield* state).queued?.status));
    }).pipe(Effect.provide(layerTest)),
);

it.effect("a write to a thread leaves the column of a field that it cannot read as it is", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const now = yield* DateTime.now;
    for (const [field, column] of Object.entries(THREAD_FIELD_COLUMNS)) {
      // A row without its id is no thread, so nothing of it is read.
      if (field === "id") continue;
      const threadId = ThreadId.make(`thread:column:${field}`);
      yield* createThread(threadId);
      yield* loseField(threadId, field, column);
      const before = yield* projections.getThread(threadId);
      assert.deepEqual(before.unreadableFields, [field]);
      yield* sink.write({
        events: [
          {
            id: EventId.make(`event:pin:${field}`),
            type: "thread.pinned",
            threadId,
            occurredAt: now,
            payload: { ...before, pinnedAt: now },
          },
        ],
      });
      const after = yield* projections.getThread(threadId);
      assert.deepEqual(after.unreadableFields, [field]);
      assert.isNotNull(after.pinnedAt);
      assert.deepEqual(
        yield* sql`SELECT ${sql(column)} AS value, default_provider = provider_instance_id AS same
          FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}`,
        [{ value: "", same: field === "providerInstanceId" ? 0 : 1 }],
      );
    }
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  { field: "runtimeMode", other: "interactionMode" },
  { field: "interactionMode", other: "runtimeMode" },
] as const)("setting $field does not set an unreadable $other", ({ field, other }) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    const threadId = ThreadId.make("thread:two-modes");
    yield* createThread(threadId, { interactionMode: "plan" });
    yield* storeTurn(threadId, 1, "running");
    yield* send(threadId, "queued", { type: "queue_after_active" });
    yield* loseField(threadId, "runtimeMode", "runtime_mode");
    yield* loseField(threadId, "interactionMode", "interaction_mode");
    yield* sink.write({ events: [turnEnded(threadId, yield* DateTime.now, "completed")] });
    const blocking = Effect.map(orchestrator.getThreadProjection(threadId), ({ thread }) =>
      blockingUnreadableFields(thread),
    );
    const queuedStatus = Effect.gen(function* () {
      yield* orchestrator.resumeQueuedRuns;
      const { runs } = yield* orchestrator.getThreadProjection(threadId);
      return runs.find((run) => run.userMessageId === `message:queued:${threadId}`)?.status;
    });
    const base = (name: string) => ({ commandId: CommandId.make(name), threadId });
    for (const command of [
      {
        ...base("visit"),
        type: "thread.visit",
        visitedAt: DateTime.formatIso(yield* DateTime.now),
      },
      { ...base("pin"), type: "thread.pin" },
    ] satisfies ReadonlyArray<OrchestrationV2Command>) {
      yield* orchestrator.dispatch(command);
      assert.sameMembers([...(yield* blocking)], [field, other], command.type);
      assert.equal(yield* queuedStatus, "queued", command.type);
    }
    yield* orchestrator.dispatch(
      field === "runtimeMode"
        ? { ...base("set"), type: "thread.runtime-mode.set", runtimeMode: "auto-accept-edits" }
        : { ...base("set"), type: "thread.interaction-mode.set", interactionMode: "plan" },
    );
    assert.deepEqual(yield* blocking, [other]);
    assert.deepEqual(yield* refusalOf(threadId), [other]);
    assert.equal(yield* queuedStatus, "queued");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("an unreadable limit of a thread stays until the event that made it is read", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:limited");
    const linkOrigin = { sessionId: "session", label: "Laptop", access: "read-only" } as const;
    yield* createThread(threadId, { linkOrigin });
    yield* damageThread(threadId, "linkOrigin");
    const known = yield* orchestrator.getThreadProjection(threadId);
    assert.deepEqual(known.thread.linkOrigin, linkOrigin);
    assert.deepEqual(known.thread.unreadableFields, []);

    yield* sql`UPDATE orchestration_events SET payload_json = ${BROKEN}
      WHERE event_type = 'thread.created'`;
    const { thread } = yield* orchestrator.getThreadProjection(threadId);
    assert.deepEqual(blockingUnreadableFields(thread), ["linkOrigin"]);
    assert.isFalse(canSetUnreadableFields(thread));
    assert.isTrue(thread.linkOrigin !== undefined && linkOriginIsFenced(thread.linkOrigin));
    for (const type of ["thread.settle", "queue.resume", "thread.link-origin.adopt"] as const) {
      const refused = yield* Effect.result(
        orchestrator.dispatch({ type, commandId: CommandId.make(type), threadId }),
      );
      assert.isTrue(
        refused._tag === "Failure" &&
          refused.failure._tag === "OrchestratorThreadFieldsUnreadableError",
        type,
      );
    }
  }).pipe(Effect.provide(layerTest)),
);

it.effect("keeps a refused value through other changes, for a build that can read it", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:kept");
    yield* createThread(threadId);
    yield* damageThread(threadId, "worktreePath");
    yield* damageThread(threadId, "pinnedAt");
    const damaged = yield* threadPayload(threadId);
    const stored = Effect.map(threadPayload(threadId), (payload) => decodeJson(payload));
    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("rename"),
      threadId,
      title: "Renamed",
    });
    assert.deepInclude(yield* stored, { title: "Renamed", worktreePath: 7, pinnedAt: 7 });
    assert.notProperty(yield* stored, "unreadableFields");
    yield* orchestrator.dispatch({
      type: "thread.pin",
      commandId: CommandId.make("pin"),
      threadId,
    });
    const pinned = yield* orchestrator.getThreadProjection(threadId);
    assert.deepEqual(pinned.thread.unreadableFields, ["worktreePath"]);
    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("folder"),
      threadId,
      worktreePath: "/folder",
    });
    assert.deepInclude(yield* stored, { worktreePath: "/folder" });
    assert.equal(
      (yield* orchestrator.getThreadProjection(threadId)).thread.unreadableFields,
      undefined,
    );
    assert.deepEqual(
      (yield* originals(threadId, "threads")).map((original) => original.payload_json),
      [damaged],
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("keeps a copy of every refused value of a thread that a change replaces", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:kept-again");
    const setFolder = (name: string) =>
      orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make(name),
        threadId,
        branch: null,
        worktreePath: null,
      });
    yield* createThread(threadId);
    const damaged: Array<string | undefined> = [];
    for (const field of ["worktreePath", "branch"]) {
      yield* damageThread(threadId, field);
      damaged.push(yield* threadPayload(threadId));
      yield* setFolder(`set:${field}`);
    }
    // A value that a copy already holds needs no other one.
    yield* damageThread(threadId, "branch");
    yield* setFolder("set:again");
    assert.deepEqual(
      (yield* originals(threadId, "threads")).map((original) => original.payload_json),
      damaged,
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("scans every record only for one that no thread is named for", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    let scans = 0;
    const countScans = Effect.withTracer(
      Tracer.make({
        span: (options) => {
          if (options.name === "ProjectionStore.getUnreadableThreadIds") scans += 1;
          return new Tracer.NativeSpan(options);
        },
      }),
    );
    const known = ThreadId.make("thread:known");
    const unnamed = ThreadId.make("thread:unnamed");
    for (const threadId of [known, unnamed]) {
      yield* createThread(threadId);
      yield* storeTurn(threadId);
      yield* damage("nodes", threadId, REFUSED);
    }

    let reads = 0;
    yield* orchestrator
      .withHealing(
        known,
        Effect.gen(function* () {
          reads += 1;
          if (reads > 1) return yield* projections.getThreadProjection(known);
          const failure = yield* Effect.flip(projections.getThreadProjection(known));
          // Another caller heals the thread between this read's failure and its own heal.
          yield* orchestrator.getThreadProjection(known);
          return yield* failure;
        }),
      )
      .pipe(countScans);
    assert.deepEqual([reads, scans], [2, 0]);

    const cause = yield* Effect.flip(Effect.fromResult(decodeText(1)));
    yield* orchestrator
      .withHealing(
        known,
        projections
          .getThreadProjection(unnamed)
          .pipe(Effect.mapError(() => new ProjectionStore.ProjectionStoreSetupError({ cause }))),
      )
      .pipe(countScans);
    assert.equal(scans, 1);
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "a live fork gets back the turns of its deleted source that a different build reads",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const source = ThreadId.make("thread:deleted-source");
      const target = ThreadId.make("thread:live-fork");
      const messagesOf = Effect.map(
        Orchestrator.OrchestratorV2.use((orchestrator) => orchestrator.getThreadProjection(target)),
        (projection) =>
          projection.visibleTurnItems.flatMap((row) =>
            row.item.type === "assistant_message" ? [row.item.text] : [],
          ),
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* createThread(source);
        const first = yield* storeTurn(source, 1);
        const second = yield* storeTurn(source, 2);
        yield* fork(source, target, second.run);
        assert.deepEqual(yield* messagesOf, ["Answer 1", "Answer 2"]);
        const [whole] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_run_attempts
        WHERE attempt_id = ${first.attempt}
      `;
        yield* damageRecord("run_attempts", first.attempt);
        assert.deepEqual(yield* messagesOf, ["Answer 2"]);
        // As if the first build had refused a row that was whole.
        yield* sql`UPDATE fork_healed_records SET payload_json = ${whole?.payload_json}
        WHERE record_id = ${first.attempt}`;
        yield* orchestrator.dispatch({
          type: "thread.delete",
          commandId: CommandId.make("delete-source"),
          threadId: source,
        });
      }).pipe(Effect.provide(serverOf("a")));
      assert.deepEqual(yield* messagesOf.pipe(Effect.provide(serverOf("b"))), [
        "Answer 1",
        "Answer 2",
      ]);
    }).pipe(Effect.provide(layerDatabase)),
);

/** An adapter whose session is sent nothing, and that runs `atEnd` as its last step of a close. */
const adapterEndingWith = (atEnd: Effect.Effect<void>) =>
  ({
    ...adapter,
    openSession: (input) =>
      Effect.gen(function* () {
        const providerSession = makeProviderSession(input.providerSessionId, yield* DateTime.now);
        yield* Effect.addFinalizer(() => atEnd);
        const unused = () => Effect.die("Nothing is sent to the session");
        return {
          instanceId: TEST_PROVIDER_INSTANCE_ID,
          driver: adapter.driver,
          providerSessionId: input.providerSessionId,
          providerSession,
          events: Stream.never,
          ensureThread: unused,
          resumeThread: unused,
          startTurn: unused,
          steerTurn: unused,
          interruptTurn: unused,
          respondToRuntimeRequest: unused,
          readThreadSnapshot: unused,
          rollbackThread: unused,
          forkThread: unused,
        };
      }),
  }) satisfies ProviderAdapter.ProviderAdapter["Service"];

const openSession = Effect.fnUntraced(function* (threadId: ThreadId) {
  yield* (yield* ProviderSessionManager.ProviderSessionManagerV2).open({
    threadId,
    providerSessionId: turnIds(threadId, 1).session,
    modelSelection: TEST_MODEL_SELECTION,
    runtimePolicy: {
      runtimeMode: "approval-required",
      interactionMode: "default",
      cwd: null,
    },
  });
});

it.effect("closes the live agent session before it moves the records of its turn", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:live-session");
    const ids = turnIds(threadId, 1);
    const stored = sql`
      SELECT payload_json FROM orchestration_v2_projection_nodes WHERE node_id = ${ids.node}
    `;
    const storedAtClose: Array<unknown> = [];
    let lockedThreads: Effect.Effect<ReadonlyArray<ThreadId>> = Effect.succeed([]);
    const lockedAtClose: Array<ThreadId> = [];
    const withSession = adapterEndingWith(
      stored.pipe(
        Effect.orDie,
        Effect.map((rows) => storedAtClose.push(...rows)),
        Effect.andThen(Effect.suspend(() => lockedThreads)),
        Effect.map((threadIds) => void lockedAtClose.push(...threadIds)),
      ),
    );
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      lockedThreads = (yield* ThreadCommandExecutor.ThreadCommandExecutor).activeKeys;
      yield* createThread(threadId);
      yield* storeTurn(threadId, 1, "running");
      yield* openSession(threadId);
      yield* damageRecord("nodes", ids.node);
      assert.deepEqual(storedAtClose, []);

      yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(storedAtClose, [{ payload_json: REFUSED }]);
      // Its events take the lock while the session holds what its close waits for.
      assert.deepEqual(lockedAtClose, []);
      assert.deepEqual(yield* stored, []);
    }).pipe(Effect.scoped, Effect.provide(serverOf("a", withSession)));
  }).pipe(Effect.provide(layerDatabase)),
);

it.effect.each(["running", "ended"] as const)(
  "a second heal waits until the session that the first one closes has ended, its turn %s",
  (turn) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("thread:closing-session");
      const ids = turnIds(threadId, 1);
      const closing = yield* Deferred.make<void>();
      const mayEnd = yield* Deferred.make<void>();
      const waited = yield* Deferred.make<void>();
      const stored = sql`
        SELECT payload_json FROM orchestration_v2_projection_provider_threads
        WHERE provider_thread_id = ${ids.conversation}
      `;
      let storedAtEnd: ReadonlyArray<unknown> = [];
      const withSession = adapterEndingWith(
        Deferred.succeed(closing, undefined).pipe(
          Effect.andThen(Deferred.await(mayEnd)),
          Effect.andThen(stored),
          Effect.orDie,
          Effect.map((rows) => {
            storedAtEnd = rows;
          }),
        ),
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* createThread(threadId);
        yield* storeTurn(threadId, 1, "running");
        yield* openSession(threadId);
        yield* damageRecord("provider_threads", ids.conversation);
        const first = yield* Effect.forkChild(orchestrator.getThreadProjection(threadId));
        yield* Deferred.await(closing);
        if (turn === "ended") {
          yield* (yield* EventSink.EventSinkV2).write({
            events: [turnEnded(threadId, yield* DateTime.now, "failed")],
          });
        }
        const second = yield* orchestrator.getThreadProjection(threadId).pipe(
          Effect.withTracer(
            Tracer.make({
              span: (options) => {
                if (options.name === "KeyedHolds.awaitReleased")
                  Deferred.doneUnsafe(waited, Exit.void);
                return new Tracer.NativeSpan(options);
              },
            }),
          ),
          Effect.forkChild,
        );
        yield* Effect.raceFirst(Deferred.await(waited), Fiber.await(second));
        yield* Deferred.succeed(mayEnd, undefined);
        yield* Fiber.join(first);
        yield* Fiber.join(second);
        assert.deepEqual(storedAtEnd, [{ payload_json: REFUSED }]);
        assert.deepEqual(yield* stored, []);
      }).pipe(Effect.scoped, Effect.provide(serverOf("a", withSession)));
    }).pipe(Effect.provide(layerDatabase)),
);

const QUEUE_START_RECORDS: ReadonlyArray<StoredRecordName> = [
  "subagents",
  "provider_sessions",
  "provider_threads",
  "provider_turns",
  "runtime_requests",
  "checkpoint_scopes",
  "context_transfers",
];

/** What the new conversation of the run is told of the turns before it. */
const historyFor = (
  { contextHandoffs }: Pick<OrchestrationV2ThreadProjection, "contextHandoffs">,
  run: OrchestrationV2Run | undefined,
) =>
  contextHandoffs.flatMap((handoff) =>
    handoff.targetRunId === run?.id && handoff.toProviderThreadId === run.providerThreadId
      ? [
          {
            strategy: handoff.strategy,
            told: ["Question 1", "Answer 1"].filter((text) =>
              JSON.stringify(handoff).includes(text),
            ),
          },
        ]
      : [],
  );
const WHOLE_HISTORY = [{ strategy: "full_thread_summary", told: ["Question 1", "Answer 1"] }];

/** The run of the message that `send` queued behind the thread's first turn. */
const readQueued = (threadId: ThreadId) =>
  Orchestrator.OrchestratorV2.use((orchestrator) =>
    orchestrator.getThreadProjection(threadId),
  ).pipe(
    Effect.map(({ runs }) => runs.find((run) => run.userMessageId === `message:send:${threadId}`)),
  );

const continuationId = (threadId: ThreadId, ordinal = 1) =>
  `effect:restart-continuation:${turnIds(threadId, ordinal).run}`;

/** A server that has not started its reactions yet, so that only what a test calls starts a queue. */
const layerStarting = serverOf("a").pipe(
  Layer.provide(Layer.succeed(ServerActivation, Effect.never)),
  Layer.provideMerge(layerDatabase),
);

/** A message queued behind a turn that a restart cut, whose continuation has its result stored. */
const seedCutTurn = Effect.fnUntraced(function* (
  threadId: ThreadId,
  createdBy: "agent" | "user" = "user",
  ordinal = 1,
) {
  const outbox = yield* EffectOutbox.EffectOutboxV2;
  if (ordinal === 1) yield* createThread(threadId);
  const ids = yield* storeTurn(threadId, ordinal, "running");
  yield* send(threadId, "send", { type: "queue_after_active" }, createdBy);
  yield* (yield* EventSink.EventSinkV2).writeWithEffects({
    events: [turnEnded(threadId, yield* DateTime.now, "cancelled", ordinal)],
    effects: [
      {
        id: continuationId(threadId, ordinal),
        commandId: CommandId.make(`continue:${threadId}`),
        threadId,
        request: { type: "provider-runtime.continue", sourceRunId: ids.run },
      },
    ],
  });
  const workerId = "died";
  while (Option.isSome(yield* outbox.claimNext({ workerId }))) {
    // Claims what was stored before it too.
  }
  assert.isTrue(yield* outbox.succeed({ effectId: continuationId(threadId, ordinal), workerId }));
  return ids;
});

it.effect.each([
  { path: "the continuation it waited for settles" },
  { path: "a start of the server settles that continuation" },
  { path: "a start of the server resumes the queue" },
  { path: "a person resumes it" },
  { path: "a stored command starts the queue" },
  { path: "the turn before it ends" },
] as const)("a queued message starts past an unreadable record when $path", ({ path }) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sql = yield* SqlClient.SqlClient;
    for (const name of QUEUE_START_RECORDS) {
      const threadId = ThreadId.make(`thread:${name}`);
      if (path === "the turn before it ends") {
        yield* createThread(threadId);
        yield* storeTurn(threadId, 1, "running");
        yield* send(threadId, "send", { type: "queue_after_active" });
      } else yield* seedCutTurn(threadId);
      const { id: queuedId } = (yield* readQueued(threadId))!;
      if (name === "checkpoint_scopes") {
        // The queued run's own, which its start would reuse.
        const scopes = yield* sql`
          UPDATE orchestration_v2_projection_checkpoint_scopes SET payload_json = ${REFUSED}
          WHERE run_id = ${queuedId} RETURNING 1
        `;
        assert.equal(scopes.length, 1);
      } else yield* damage(name, threadId, REFUSED);
      switch (path) {
        case "the continuation it waited for settles":
          yield* orchestrator.settleRestartContinuation({
            threadId,
            sourceRunId: turnIds(threadId, 1).run,
          });
          break;
        case "a start of the server settles that continuation":
          yield* orchestrator.recoverThreadWork;
          break;
        case "a start of the server resumes the queue":
          yield* orchestrator.resumeQueuedRuns;
          break;
        case "a person resumes it":
          yield* orchestrator.dispatch({
            type: "queue.resume",
            commandId: CommandId.make(`resume:${threadId}`),
            threadId,
          });
          break;
        case "a stored command starts the queue":
          yield* orchestrator.dispatch({
            type: "thread.pull-request.watch",
            commandId: CommandId.make(`watch:${threadId}`),
            threadId,
            host: "example.com",
            repository: "owner/repository",
            number: 1,
            watching: true,
            link: { url: "https://example.com/owner/repository/pull/1", source: "agent" },
          });
          break;
        case "the turn before it ends":
          yield* (yield* EventSink.EventSinkV2).write({
            events: [turnEnded(threadId, yield* DateTime.now, "completed")],
          });
      }
      yield* orchestrator.streamDomainEventsFrom(0).pipe(
        Stream.filter(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === queuedId &&
            event.payload.status !== "queued",
        ),
        Stream.take(1),
        Stream.runDrain,
      );
      const projection = yield* orchestrator.getThreadProjection(threadId);
      const { runs, attempts, providerThreads } = projection;
      const started = runs.find((run) => run.id === queuedId);
      assert.equal(started?.status, "starting", name);
      assert.isTrue(
        providerThreads.some((thread) => thread.id === started?.providerThreadId),
        name,
      );
      assert.equal(
        attempts.find((attempt) => attempt.id === started?.activeAttemptId)?.providerThreadId,
        started?.providerThreadId,
        name,
      );
      assert.equal((yield* originals(threadId, name)).length, 1, name);
      assert.deepEqual(
        historyFor(projection, started),
        storedRecordTable(name).setAside === "conversation" ? WHOLE_HISTORY : [],
        name,
      );
    }
  }).pipe(Effect.provide(path === "the turn before it ends" ? layerTest : layerStarting)),
);

it.effect.each([
  { name: "starts", settled: "at once", stopped: false },
  { name: "starts", settled: "by the next start of the server", stopped: false },
  { name: "waits, after a Stop,", settled: "by the next start of the server", stopped: true },
] as const)(
  "a held message $name once the continuation of a cut turn that was set aside is settled $settled",
  ({ settled, stopped }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("thread:cut");
      const ids = yield* seedCutTurn(threadId, "agent");
      if (stopped) {
        yield* (yield* EventSink.EventSinkV2).write({
          events: [
            turnItemUpdatedEvent(
              "event:cut:stop",
              makeTurnItem(threadId, TurnItemId.make("item:cut:stop"), yield* DateTime.now, {
                type: "run_interrupt_request",
                message: "Stopped by user",
                runId: ids.run,
                nodeId: ids.node,
                ordinal: 103,
              }),
            ),
          ],
        });
      }
      yield* (yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService).recover;
      assert.isTrue((yield* readQueued(threadId))?.queueHeld);
      yield* damage("runs", threadId, REFUSED);
      yield* sql`
        UPDATE orchestration_events SET payload_json = '{}'
        WHERE json_extract(payload_json, '$.id') = ${ids.run}
      `;
      if (settled === "at once") {
        yield* orchestrator.settleRestartContinuation({ threadId, sourceRunId: ids.run });
      } else {
        // The list heals the thread, so that recovery finds no row of the cut turn.
        yield* orchestrator.getThreadProjection(threadId);
        assert.equal((yield* originals(threadId, "runs")).length, 1);
        yield* orchestrator.recoverThreadWork;
      }
      assert.equal((yield* readQueued(threadId))?.status, stopped ? "queued" : "starting");
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      assert.deepEqual(yield* projections.getRecoveryThreadIds("unsettled-continuations"), []);
    }).pipe(Effect.provide(layerStarting)),
);

it.effect("an earlier failed turn does not hold the queue of a cut turn that was set aside", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:failed-before");
    yield* createThread(threadId);
    yield* failTurn(threadId, {
      class: "provider_error",
      message: "The provider failed.",
      code: null,
      retryable: null,
    });
    const ids = yield* seedCutTurn(threadId, "agent", 2);
    yield* (yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService).recover;
    assert.isTrue((yield* readQueued(threadId))?.queueHeld);
    yield* damageRecord("runs", ids.run);
    yield* sql`
      UPDATE orchestration_events SET payload_json = '{}'
      WHERE json_extract(payload_json, '$.id') = ${ids.run}
    `;
    yield* orchestrator.settleRestartContinuation({ threadId, sourceRunId: ids.run });
    assert.equal((yield* originals(threadId, "runs")).length, 1);
    assert.equal((yield* readQueued(threadId))?.status, "starting");
  }).pipe(Effect.provide(layerStarting)),
);

it.effect("a cut turn with an unreadable row still says why it was not continued", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:refused");
    const ids = yield* seedCutTurn(threadId);
    yield* damage("runs", threadId, REFUSED);
    yield* orchestrator.noteContinuationRefused({
      threadId,
      sourceRunId: ids.run,
      message: "Not continued.",
      givenUp: true,
    });
    const { runs, turnItems } = yield* orchestrator.getThreadProjection(threadId);
    assert.isDefined(runs.find((run) => run.id === ids.run)?.continuationGivenUpAt);
    assert.include(JSON.stringify(turnItems), "Not continued.");
  }).pipe(Effect.provide(layerStarting)),
);
