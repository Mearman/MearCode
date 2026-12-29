import {
  EventId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
  ProviderSessionId,
} from "@t3tools/contracts/baseSchemas";
import {
  OrchestrationV2ProviderTurnJson,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerUnreadableRecords } from "@t3tools/contracts/server";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { joinQueueHold } from "@t3tools/shared/queueWait";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import type * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

import { isImportedHome } from "../homeImport/importedHome.ts";
import { HEAL_NOTE_PREFIX } from "./healNote.ts";
import { countProjectsWithoutId } from "./ProjectStore.ts";
import {
  ENDED,
  STORED_RECORD_NAMES,
  STORED_RECORD_TABLES,
  storedRecordSqlName,
  storedRecordTable,
  type StoredRecordName,
} from "./StoredRecords.ts";
import { isLostThreadRow, readUnreadableValues, replaceLostThreadRow } from "./ThreadRow.ts";

export interface ThreadHeal {
  /** The note, and the end of work that a changed record belonged to. Empty when nothing changed. */
  readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  /** Work was under way, so the thread is stopped the way a person's Stop does it. */
  readonly stopped: boolean;
  /** Threads that worked on a delegated task whose record was set aside, so nothing awaits them. */
  readonly abandoned: ReadonlyArray<ThreadId>;
  readonly changed: Readonly<Partial<Record<StoredRecordName, number>>>;
}

interface UnreadableRecord {
  readonly name: StoredRecordName;
  readonly id: string;
  readonly runId: string | null;
  readonly finished: boolean;
  readonly reason: string;
}

// Both statements bind one variable per id, and a run can hold any number of records.
const ID_BATCH = 500;

const chunksOf = <A>(values: ReadonlyArray<A>): ReadonlyArray<ReadonlyArray<A>> =>
  Array.from({ length: Math.ceil(values.length / ID_BATCH) }, (_, index) =>
    values.slice(index * ID_BATCH, (index + 1) * ID_BATCH),
  );

const parseObject = (payload: string): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(payload);
    return Predicate.isObject(value) ? { ...value } : undefined;
  } catch {
    return undefined;
  }
};

const encodeObject = Schema.encodeSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

const reasonOf = (error: Schema.SchemaError) => error.message.slice(0, 500);

/** The rows of a table that a read of the thread decodes. */
const belongsToThread = (sql: SqlClient.SqlClient, name: StoredRecordName, threadId: ThreadId) => {
  switch (name) {
    case "provider_sessions":
      return sql`provider_session_id IN (
        SELECT provider_session_id FROM orchestration_v2_projection_provider_session_bindings
        WHERE thread_id = ${threadId}
        UNION SELECT provider_session_id FROM orchestration_v2_projection_provider_threads
        WHERE thread_id = ${threadId}
      )`;
    case "provider_threads":
      return sql`provider_thread_id IN (
        SELECT provider_thread_id FROM orchestration_v2_projection_provider_threads
        WHERE thread_id = ${threadId} OR owner_node_id IN (
          SELECT node_id FROM orchestration_v2_projection_nodes WHERE thread_id = ${threadId}
        )
        UNION SELECT provider_thread_id FROM orchestration_v2_projection_subagents
        WHERE thread_id = ${threadId}
      )`;
    case "context_transfers":
      return sql`(source_thread_id = ${threadId} OR target_thread_id = ${threadId})`;
    default:
      return sql`thread_id = ${threadId}`;
  }
};

const readUnreadable = Effect.fn("RecordHealing.readUnreadable")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  const unreadable: Array<UnreadableRecord> = [];
  for (const name of STORED_RECORD_NAMES) {
    const table = storedRecordTable(name);
    const rows = yield* sql<{
      readonly id: string;
      readonly run_id: string | null;
      readonly finished: number;
      readonly payload_json: string;
    }>`
      SELECT ${sql(table.id)} AS id, ${sql.literal(table.run ?? "NULL")} AS run_id,
        ${sql.literal(table.finished)} AS finished, payload_json
      FROM ${sql(storedRecordSqlName(name))}
      WHERE ${belongsToThread(sql, name, threadId)}
      ORDER BY rowid
    `;
    for (const row of rows) {
      const decoded = yield* Effect.result(table.decode(row.payload_json));
      if (decoded._tag === "Success") continue;
      if (
        table.setAside === "read-in-part" &&
        !(yield* isLostThreadRow(threadId, row.payload_json))
      )
        continue;
      unreadable.push({
        name,
        id: row.id,
        runId: row.run_id,
        finished: row.finished === 1,
        reason: reasonOf(decoded.failure),
      });
    }
  }
  // The session went with another of its threads, and a conversation cannot go on without it.
  const orphaned = yield* sql<{ readonly id: string }>`
    SELECT provider_thread_id AS id FROM orchestration_v2_projection_provider_threads
    WHERE thread_id = ${threadId} AND provider_session_id IN (
      SELECT record_id FROM fork_healed_records WHERE record_kind = 'provider_sessions'
      -- A session that starts later can take the same id.
      EXCEPT SELECT provider_session_id FROM orchestration_v2_projection_provider_sessions
    )
  `;
  for (const { id } of orphaned) {
    if (unreadable.some((record) => record.name === "provider_threads" && record.id === id))
      continue;
    unreadable.push({
      name: "provider_threads",
      id,
      runId: null,
      finished: false,
      reason: "Its agent session could not be read.",
    });
  }
  return unreadable;
});

/**
 * The live and deleted threads whose records a read of `threadId` can meet, sources first: the
 * sources of a run fork, and the threads that share an agent session with one of them.
 */
export const readConnectedThreads = Effect.fn("RecordHealing.readConnectedThreads")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  const rows = yield* sql<{ readonly thread_id: string }>`
    WITH RECURSIVE sources(thread_id, depth) AS (
      SELECT ${threadId}, 0
      UNION
      SELECT CASE WHEN json_valid(thread.payload_json)
          THEN json_extract(thread.payload_json, '$.forkedFrom.threadId') END,
        sources.depth + 1
      FROM sources JOIN orchestration_v2_projection_threads AS thread USING (thread_id)
      WHERE CASE WHEN json_valid(thread.payload_json)
        THEN json_extract(thread.payload_json, '$.forkedFrom.threadId') END IS NOT NULL
    ),
    sharing(thread_id, depth) AS (
      SELECT other.thread_id, -1
      FROM sources
      JOIN orchestration_v2_projection_provider_session_bindings AS own USING (thread_id)
      JOIN orchestration_v2_projection_provider_session_bindings AS other
        USING (provider_session_id)
    )
    SELECT thread_id, MAX(depth) AS depth
    FROM (SELECT * FROM sources UNION ALL SELECT * FROM sharing)
    WHERE thread_id IN (SELECT thread_id FROM orchestration_v2_projection_threads)
    GROUP BY thread_id ORDER BY depth DESC, thread_id
  `;
  return rows.map((row) => ThreadId.make(row.thread_id));
});

const newestEvent = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  record: UnreadableRecord,
  runningOnly = false,
) => sql<{ readonly payload_json: string }>`
  SELECT payload_json FROM orchestration_events
  WHERE aggregate_kind = 'thread' AND stream_id = ${threadId}
    AND event_type IN ${sql.in(storedRecordTable(record.name).rebuiltFrom ?? [])}
    AND CASE WHEN json_valid(payload_json)
      THEN json_extract(payload_json, '$.id') = ${record.id}
        AND (${runningOnly ? 0 : 1} = 1 OR json_extract(payload_json, '$.status') = 'running')
      ELSE ${runningOnly ? 0 : 1} = 1 END
  ORDER BY sequence DESC LIMIT 1
`;

const RUN_COLUMNS = {
  ordinal: "ordinal",
  provider_instance_id: "providerInstanceId",
  provider_thread_id: "providerThreadId",
  status: "status",
  requested_at: "requestedAt",
  completed_at: "completedAt",
} as const;

/** The run as its row, then its columns, then its event tell it, or undefined when none does. */
const rebuildRun = Effect.fn("RecordHealing.rebuildRun")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  record: UnreadableRecord,
) {
  const decode = STORED_RECORD_TABLES.runs.decode;
  const decodes = (value: Record<string, unknown>) =>
    Effect.map(Effect.exit(decode(encodeObject(value))), Exit.isSuccess);
  const [newest] = yield* newestEvent(sql, threadId, record);
  if (newest === undefined || parseObject(newest.payload_json) === undefined) return undefined;
  const newestRun = yield* Effect.option(decode(newest.payload_json));
  const isFinished =
    newestRun._tag === "Some" &&
    ["completed", "interrupted", "failed", "cancelled", "rolled_back"].includes(
      newestRun.value.status,
    );
  const [running] = isFinished ? [] : yield* newestEvent(sql, threadId, record, true);
  const base = isFinished ? newest : running;
  if (base === undefined) return undefined;
  let run = parseObject(base.payload_json);
  if (run === undefined || !(yield* decodes(run))) return undefined;
  const [row] = yield* sql<Record<string, unknown> & { readonly payload_json: string }>`
    SELECT payload_json, ${sql.literal(Object.keys(RUN_COLUMNS).join(", "))}
    FROM orchestration_v2_projection_runs WHERE run_id = ${record.id}
  `;
  if (row === undefined) return undefined;
  const columns = Object.entries(RUN_COLUMNS).map(([column, field]) => [field, row[column]]);
  for (const [field, value] of [
    ...columns,
    ...Object.entries(parseObject(row.payload_json) ?? {}),
  ]) {
    if (typeof field !== "string") continue;
    const next: Record<string, unknown> = { ...run, [field]: value };
    if (yield* decodes(next)) run = next;
  }
  return encodeObject(run);
});

/** The replacement for a record whose newest event is whole and says it is over. */
const rebuild = Effect.fn("RecordHealing.rebuild")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  record: UnreadableRecord,
) {
  const table = storedRecordTable(record.name);
  if (table.rebuiltFrom === undefined) return undefined;
  if (record.name === "runs") return yield* rebuildRun(sql, threadId, record);
  if (!record.finished) return undefined;
  const [newest] = yield* newestEvent(sql, threadId, record);
  if (newest === undefined) return undefined;
  if (Exit.isFailure(yield* Effect.exit(table.decode(newest.payload_json)))) return undefined;
  const value = parseObject(newest.payload_json);
  const [row] = yield* sql<{ readonly finished: number }>`
    SELECT ${sql.literal(table.finished)} AS finished
    FROM (SELECT ${typeof value?.status === "string" ? value.status : null} AS status,
      ${value?.streaming === false ? 0 : 1} AS streaming)
  `;
  return row?.finished === 1 ? newest.payload_json : undefined;
});

interface Kept {
  readonly threadId: ThreadId;
  readonly unit: number;
  readonly build: string;
  readonly healedAt: string;
}

/** Rows that go together share a unit, which no earlier heal used. */
const nextUnit = (sql: SqlClient.SqlClient) =>
  Effect.map(
    sql<{ readonly id: number }>`
      SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'fork_healed_records'), 0) AS id
    `,
    ([last]) => (last?.id ?? 0) + 1,
  );

const keepOriginals = Effect.fn("RecordHealing.keepOriginals")(function* (
  sql: SqlClient.SqlClient,
  kept: Kept,
  name: StoredRecordName,
  ids: ReadonlyArray<string>,
  reason: string,
  restorable: boolean,
  replacement?: string,
) {
  const table = storedRecordSqlName(name);
  const columns = yield* sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info(${table}) WHERE name <> 'payload_json'
  `;
  const columnsJson = columns.map((column) => `'${column.name}', "${column.name}"`).join(", ");
  for (const batch of chunksOf(ids)) {
    yield* sql`
      INSERT INTO fork_healed_records (
        thread_id, unit, record_kind, record_id, columns_json, payload_json, replacement_json,
        reason, restorable, build, tried_build, healed_at
      )
      SELECT ${kept.threadId}, ${kept.unit}, ${name}, ${sql(storedRecordTable(name).id)},
        json_object(${sql.literal(columnsJson)}), payload_json, ${replacement ?? null},
        ${reason}, ${restorable ? 1 : 0}, ${kept.build}, ${kept.build}, ${kept.healedAt}
      FROM ${sql(table)} WHERE ${sql(storedRecordTable(name).id)} IN ${sql.in(batch)}
    `;
  }
});

/** Keeps a thread's row as it is, before a change, when no copy holds one of its unreadable values. */
export const keepThreadRow = Effect.fn("RecordHealing.keepThreadRow")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  build: string,
) {
  const [row] = yield* sql<{ readonly payload_json: string }>`
    SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
  `;
  const copies = yield* sql<{ readonly payload_json: string }>`
    SELECT payload_json FROM fork_healed_records
    WHERE record_kind = 'threads' AND record_id = ${threadId}
  `;
  const kept = yield* Effect.forEach(copies, (copy) => readUnreadableValues(copy.payload_json));
  const values = row === undefined ? {} : yield* readUnreadableValues(row.payload_json);
  const isKept = Object.entries(values).every(([field, value]) =>
    kept.some((copy) => Equal.equals(copy[field], value)),
  );
  if (isKept) return;
  yield* keepOriginals(
    sql,
    {
      threadId,
      unit: yield* nextUnit(sql),
      build,
      healedAt: DateTime.formatIso(yield* DateTime.now),
    },
    "threads",
    [threadId],
    "Some of its fields could not be read.",
    false,
  );
});

/**
 * Keeps a thread's row with nothing to read in it, stores what is known of the thread instead, and
 * returns whether that is all of it.
 */
const replaceThreadRow = Effect.fn("RecordHealing.replaceThreadRow")(function* (
  sql: SqlClient.SqlClient,
  kept: Kept,
  reason: string,
  isCopy: boolean,
) {
  const { payloadJson, isWhole } = yield* replaceLostThreadRow(sql, kept.threadId, isCopy);
  yield* keepOriginals(sql, kept, "threads", [kept.threadId], reason, false, payloadJson);
  yield* sql`
    UPDATE orchestration_v2_projection_threads SET payload_json = ${payloadJson}
    WHERE thread_id = ${kept.threadId}
  `;
  return isWhole;
});

/** Replaces the rows of deleted threads that will not parse, which nothing opens and so heals. */
export const healDeletedThreadRows = Effect.fn("RecordHealing.healDeletedThreadRows")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId | undefined,
  build: string,
) {
  const readLost = (id: ThreadId | undefined) => sql<{ readonly thread_id: string }>`
    SELECT thread_id FROM orchestration_v2_projection_threads
    WHERE deleted_at IS NOT NULL AND NOT json_valid(payload_json)
      ${id === undefined ? sql`` : sql`AND thread_id = ${id}`}
  `;
  for (const row of yield* readLost(threadId).pipe(NodeSqliteClient.readOnly)) {
    const lostId = ThreadId.make(row.thread_id);
    yield* sql.withTransaction(
      Effect.gen(function* () {
        // A re-import can have restored the thread since.
        if ((yield* readLost(lostId)).length === 0) return;
        const kept = {
          threadId: lostId,
          unit: yield* nextUnit(sql),
          build,
          healedAt: DateTime.formatIso(yield* DateTime.now),
        };
        yield* replaceThreadRow(sql, kept, "It is not valid JSON.", yield* isImportedHome(sql));
      }),
    );
  }
});

const deleteRecords = (
  sql: SqlClient.SqlClient,
  name: StoredRecordName,
  ids: ReadonlyArray<string>,
) =>
  Effect.forEach(
    chunksOf(ids),
    (batch) =>
      sql`DELETE FROM ${sql(storedRecordSqlName(name))} WHERE ${sql(storedRecordTable(name).id)} IN ${sql.in(batch)}`,
    { discard: true },
  );

const RUN_OWNED = STORED_RECORD_NAMES.filter(
  (name) => storedRecordTable(name).run !== undefined && name !== "runs",
);

/** Moves the run and all that belongs to it, and returns what it moved. */
const setRunAside = Effect.fn("RecordHealing.setRunAside")(function* (
  sql: SqlClient.SqlClient,
  kept: Kept,
  runId: string,
  reason: string,
) {
  // Some tables find their run through another, so every id is read before any row goes.
  const owned = new Map<StoredRecordName, ReadonlyArray<string>>();
  let finished = true;
  for (const name of [...RUN_OWNED, "runs"] as const) {
    const table = storedRecordTable(name);
    const rows = yield* sql<{ readonly id: string; readonly finished: number }>`
      SELECT ${sql(table.id)} AS id, ${sql.literal(table.finished)} AS finished
      FROM ${sql(storedRecordSqlName(name))} WHERE ${sql.literal(table.run ?? "NULL")} = ${runId}
    `;
    owned.set(
      name,
      rows.map((row) => row.id),
    );
    finished &&= rows.every((row) => row.finished === 1);
  }
  for (const [name, ids] of owned) yield* keepOriginals(sql, kept, name, ids, reason, finished);
  for (const [name, ids] of owned) yield* deleteRecords(sql, name, ids);
  return owned;
});

/** Unties the threads of a conversation from it, so that none of them resumes it. */
const forgetConversations = (sql: SqlClient.SqlClient, ids: ReadonlyArray<string>) =>
  Effect.forEach(
    chunksOf(ids),
    (batch) => sql`
      UPDATE orchestration_v2_projection_threads
      SET active_provider_thread_id = NULL,
        payload_json = CASE WHEN json_valid(payload_json)
          THEN json_set(payload_json, '$.activeProviderThreadId', NULL) ELSE payload_json END
      WHERE active_provider_thread_id IN ${sql.in(batch)}
    `,
    { discard: true },
  );

/**
 * Moves each fork of the thread to the newest run that is left up to the one it started from, which
 * `thread.created` keeps, so that a fork loses only the turns that were set aside. What a fork or a
 * merge still had to carry over from a run that is gone moves too, or ends.
 */
const followForkPoints = Effect.fn("RecordHealing.followForkPoints")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  now: DateTime.Utc,
  eventId: () => EventId,
) {
  const nearestRun = Effect.fnUntraced(function* (runId: string | null) {
    const [run] = yield* sql<{ readonly run_id: string }>`
      SELECT run_id FROM orchestration_v2_projection_runs
      WHERE thread_id = ${threadId} AND (run_id = ${runId} OR ordinal < (
        SELECT json_extract(columns_json, '$.ordinal') FROM fork_healed_records
        WHERE thread_id = ${threadId} AND record_kind = 'runs' AND record_id = ${runId}
          AND replacement_json IS NULL
      ) AND ${sql.literal(ENDED)})
      ORDER BY ordinal DESC LIMIT 1
    `;
    return run?.run_id;
  });
  const forks = yield* sql<{
    readonly thread_id: string;
    readonly current: string;
    readonly created: string | null;
  }>`
    SELECT thread_id, json_extract(payload_json, '$.forkedFrom.runId') AS current, (
      SELECT json_extract(event.payload_json, '$.forkedFrom.runId')
      FROM orchestration_events AS event
      WHERE event.aggregate_kind = 'thread' AND event.stream_id = fork.thread_id
        AND event.event_type = 'thread.created' AND json_valid(event.payload_json)
      ORDER BY event.sequence DESC LIMIT 1
    ) AS created
    FROM orchestration_v2_projection_threads AS fork
    WHERE CASE WHEN json_valid(payload_json)
      THEN json_extract(payload_json, '$.forkedFrom.type') = 'run'
        AND json_extract(payload_json, '$.forkedFrom.threadId') = ${threadId} END
  `;
  for (const fork of forks) {
    const runId = yield* nearestRun(fork.created ?? fork.current);
    if (runId === undefined || runId === fork.current) continue;
    yield* sql`
      UPDATE orchestration_v2_projection_threads
      SET payload_json = json_set(payload_json, '$.forkedFrom.runId', ${runId})
      WHERE thread_id = ${fork.thread_id}
    `;
  }
  const transfers = yield* sql<{
    readonly context_transfer_id: string;
    readonly payload_json: string;
  }>`
    SELECT context_transfer_id, payload_json FROM orchestration_v2_projection_context_transfers
    WHERE source_thread_id = ${threadId} AND status = 'pending'
      AND CASE WHEN json_valid(payload_json)
        THEN json_extract(payload_json, '$.sourcePoint.runId') END IN (
          SELECT record_id FROM fork_healed_records
          WHERE thread_id = ${threadId} AND record_kind = 'runs' AND replacement_json IS NULL
        )
  `;
  const events: Array<OrchestrationV2DomainEvent> = [];
  for (const row of transfers) {
    const transfer = yield* STORED_RECORD_TABLES.context_transfers.decode(row.payload_json);
    const runId =
      transfer.type === "fork" ? yield* nearestRun(transfer.sourcePoint.runId ?? null) : undefined;
    events.push({
      id: eventId(),
      type: "context-transfer.updated",
      threadId: transfer.targetThreadId,
      occurredAt: now,
      payload: {
        ...transfer,
        ...(runId === undefined
          ? { status: "failed" as const, error: "The turn it started from could not be read." }
          : { sourcePoint: { ...transfer.sourcePoint, runId: RunId.make(runId) } }),
        updatedAt: now,
      },
    });
  }
  return events;
});

const ACTIVE_RUN = ["preparing", "starting", "running", "waiting"] as const;
const OPEN = ["pending", "running", "waiting"] as const;

/** Ends the thread's work as Stop does: active turns interrupted, requests closed, queue held. */
const endWork = Effect.fn("RecordHealing.endWork")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  now: DateTime.Utc,
  eventId: () => EventId,
) {
  const events: Array<OrchestrationV2DomainEvent> = [];
  const read = (name: StoredRecordName, statuses: ReadonlyArray<string>) => sql<{
    readonly payload_json: string;
  }>`
    SELECT payload_json FROM ${sql(storedRecordSqlName(name))}
    WHERE thread_id = ${threadId} AND status IN ${sql.in(statuses)} ORDER BY rowid
  `;
  const base = { threadId, occurredAt: now };
  const waiting = new Set<string>();
  for (const row of yield* read("runs", [...ACTIVE_RUN, "queued"])) {
    const run = yield* STORED_RECORD_TABLES.runs.decode(row.payload_json);
    if (run.status === "queued") waiting.add(run.userMessageId);
    const payload: OrchestrationV2Run =
      run.status === "queued"
        ? joinQueueHold(run, "stopped")
        : { ...run, status: "interrupted", queuePosition: null, completedAt: now };
    events.push({
      ...base,
      id: eventId(),
      type: "run.updated",
      runId: run.id,
      providerInstanceId: run.providerInstanceId,
      payload,
    });
  }
  for (const row of yield* read("run_attempts", OPEN)) {
    const attempt = yield* STORED_RECORD_TABLES.run_attempts.decode(row.payload_json);
    events.push({
      ...base,
      id: eventId(),
      type: "run-attempt.updated",
      runId: attempt.runId,
      nodeId: attempt.rootNodeId,
      providerInstanceId: attempt.providerInstanceId,
      payload: { ...attempt, status: "interrupted", completedAt: now },
    });
  }
  for (const row of yield* read("nodes", OPEN)) {
    const node = yield* STORED_RECORD_TABLES.nodes.decode(row.payload_json);
    events.push({
      ...base,
      id: eventId(),
      type: "node.updated",
      ...(node.runId === null ? {} : { runId: node.runId }),
      nodeId: node.id,
      payload: { ...node, status: "interrupted", completedAt: now },
    });
  }
  for (const row of yield* read("provider_turns", OPEN)) {
    const turn = yield* STORED_RECORD_TABLES.provider_turns.decode(row.payload_json);
    events.push({
      ...base,
      id: eventId(),
      type: "provider-turn.updated",
      nodeId: turn.nodeId,
      payload: { ...turn, status: "interrupted", completedAt: now },
    });
  }
  for (const row of yield* read("runtime_requests", ["pending"])) {
    const request = yield* STORED_RECORD_TABLES.runtime_requests.decode(row.payload_json);
    events.push({
      ...base,
      id: eventId(),
      type: "runtime-request.updated",
      nodeId: request.nodeId,
      payload: {
        ...request,
        status: "cancelled",
        responseCapability: { type: "not_resumable", reason: "The turn that asked was stopped." },
        resolvedAt: now,
      },
    });
  }
  for (const row of yield* sql<{ readonly payload_json: string }>`
    SELECT payload_json FROM orchestration_v2_projection_messages
    WHERE thread_id = ${threadId} AND streaming = 1 ORDER BY rowid
  `) {
    const message = yield* STORED_RECORD_TABLES.messages.decode(row.payload_json);
    events.push({
      ...base,
      id: eventId(),
      type: "message.updated",
      ...(message.runId === null ? {} : { runId: message.runId }),
      ...(message.nodeId === null ? {} : { nodeId: message.nodeId }),
      payload: { ...message, streaming: false, updatedAt: now },
    });
  }
  for (const row of yield* read("turn_items", OPEN)) {
    const item = yield* STORED_RECORD_TABLES.turn_items.decode(row.payload_json);
    // What waits with a held turn is still to be sent.
    if (item.type === "user_message" && waiting.has(item.messageId)) continue;
    events.push({
      ...base,
      id: eventId(),
      type: "turn-item.updated",
      ...(item.runId === null ? {} : { runId: item.runId }),
      ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
      payload:
        item.type === "secret_request" && item.secretStatus === "pending"
          ? {
              ...item,
              status: "cancelled",
              secretStatus: "cancelled",
              completedAt: now,
              updatedAt: now,
            }
          : {
              ...item,
              ...("streaming" in item ? { streaming: false } : {}),
              status: "interrupted",
              completedAt: now,
              updatedAt: now,
            },
    });
  }
  for (const row of yield* read("provider_threads", ["active"])) {
    const conversation = yield* STORED_RECORD_TABLES.provider_threads.decode(row.payload_json);
    events.push({
      ...base,
      id: eventId(),
      type: "provider-thread.updated",
      driver: conversation.driver,
      providerInstanceId: conversation.providerInstanceId,
      payload: { ...conversation, status: "idle", pendingBackgroundTasks: [], updatedAt: now },
    });
  }
  return events;
});

/**
 * Names on its attempt each agent turn that a heal set aside from this unit on. The projection has
 * no such turn, so a client knows that the agent still holds it and that the user can go back to it.
 */
const nameTurnsSetAside = Effect.fn("RecordHealing.nameTurnsSetAside")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  fromUnit: number,
  now: DateTime.Utc,
  eventId: () => EventId,
  ended: ReadonlyArray<OrchestrationV2DomainEvent>,
) {
  const rows = yield* sql<{ readonly turn_id: string; readonly payload_json: string }>`
    SELECT turn.record_id AS turn_id, attempt.payload_json
    FROM fork_healed_records AS turn
    JOIN orchestration_v2_projection_run_attempts AS attempt
      ON attempt.attempt_id = json_extract(turn.columns_json, '$.run_attempt_id')
        AND attempt.provider_thread_id = json_extract(turn.columns_json, '$.provider_thread_id')
    WHERE turn.thread_id = ${threadId} AND turn.record_kind = 'provider_turns'
      AND turn.unit >= ${fromUnit} AND turn.replacement_json IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_provider_turns AS later
        WHERE later.run_attempt_id = attempt.attempt_id
          AND later.ordinal > json_extract(turn.columns_json, '$.ordinal')
      )
    ORDER BY json_extract(turn.columns_json, '$.ordinal')
  `;
  const named = new Map<string, OrchestrationV2DomainEvent>();
  for (const row of rows) {
    const stored = yield* STORED_RECORD_TABLES.run_attempts.decode(row.payload_json);
    const attempt =
      ended.flatMap((event) =>
        event.type === "run-attempt.updated" && event.payload.id === stored.id
          ? [event.payload]
          : [],
      )[0] ?? stored;
    named.set(attempt.id, {
      id: eventId(),
      type: "run-attempt.updated",
      threadId,
      runId: attempt.runId,
      nodeId: attempt.rootNodeId,
      providerInstanceId: attempt.providerInstanceId,
      occurredAt: now,
      cleanup: true,
      payload: { ...attempt, providerTurnId: ProviderTurnId.make(row.turn_id) },
    });
  }
  return [...named.values()];
});

/** A thread has one row, so its count says nothing. */
const rebuiltOf = (name: StoredRecordName, count: number) =>
  name === "threads" ? "its details" : countOf(name, count);

const countOf = (name: StoredRecordName, count: number) =>
  `${count} ${storedRecordTable(name).noun[count === 1 ? 0 : 1]}`;

const listOf = (parts: ReadonlyArray<string>) =>
  parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

/** Counts every record that is kept but not shown, without saying whose it is. */
export const readUnreadableRecords = Effect.fn("RecordHealing.readUnreadableRecords")(function* (
  sql: SqlClient.SqlClient,
) {
  const rows = yield* sql<{ readonly record_kind: string; readonly count: number }>`
    SELECT record_kind, COUNT(*) AS count FROM fork_healed_records
    WHERE replacement_json IS NULL GROUP BY record_kind ORDER BY record_kind
  `;
  const records = STORED_RECORD_NAMES.flatMap((kind) => {
    const row = rows.find((candidate) => candidate.record_kind === kind);
    return row === undefined ? [] : [{ kind, count: row.count }];
  });
  // The healer has no table of projects: such a row stays where it is, and no list shows it.
  const projects = yield* countProjectsWithoutId(sql);
  if (records.length === 0 && projects === 0) return undefined;
  const counts = listOf([
    ...records.map(({ kind, count }) => countOf(kind, count)),
    ...(projects === 0 ? [] : [`${projects} ${projects === 1 ? "project" : "projects"}`]),
  ]);
  return {
    message: `This version cannot read ${counts}. The originals are kept in the database.`,
    records: [...records, ...(projects === 0 ? [] : [{ kind: "projects", count: projects }])],
  } satisfies ServerUnreadableRecords;
});

interface Outcome {
  readonly hidden: ReadonlyArray<string>;
  readonly hiddenCount: number;
  readonly hiddenMessages: number;
  readonly rebuilt: ReadonlyArray<string>;
  readonly returned: ReadonlyArray<string>;
  readonly newConversation: boolean;
  readonly lostSettings: boolean;
  readonly stopped: boolean;
}

/**
 * One message for everything a heal did, without any of the records' content. It stays in the
 * thread, so it says what happened then and stays true when the thread is changed or rewound.
 */
const noteMessage = (outcome: Outcome) =>
  [
    ...(outcome.hidden.length === 0
      ? []
      : [
          `This version could not read ${listOf(outcome.hidden)} of this thread${
            outcome.hiddenMessages === 0
              ? ""
              : ` with ${countOf("messages", outcome.hiddenMessages)}`
          }. ${
            outcome.hiddenCount + outcome.hiddenMessages === 1 ? "It is" : "They are"
          } hidden here and kept in the database.`,
        ]),
    ...(outcome.rebuilt.length === 0
      ? []
      : [`Rebuilt ${listOf(outcome.rebuilt)} from this thread's history.`]),
    ...(outcome.returned.length === 0
      ? []
      : [`Brought back ${listOf(outcome.returned)} that an earlier version could not read.`]),
    ...(outcome.lostSettings
      ? [
          "This version could not read the settings of this thread. Set the ones it asks for to go on, unless the thread was being moved to another environment.",
        ]
      : []),
    ...(outcome.newConversation
      ? ["Your next message starts a new agent session with this thread's history."]
      : []),
    ...(outcome.stopped
      ? ["The work under way was stopped. Queued messages wait until you send them."]
      : []),
  ].join(" ");

const noteEvent = (
  id: EventId,
  itemId: string,
  threadId: ThreadId,
  now: DateTime.Utc,
  message: string,
): OrchestrationV2DomainEvent => ({
  id,
  type: "turn-item.updated",
  threadId,
  occurredAt: now,
  // The thread did not become newer, so it keeps its place in the list.
  cleanup: true,
  payload: {
    id: TurnItemId.make(itemId),
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "completed",
    title: "Some records of this thread could not be read",
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    type: "system_notice",
    level: "warning",
    message,
  },
});

/** The live run forks that show the thread up to a run with at least this number. */
const liveForksShowing = (sql: SqlClient.SqlClient, threadId: ThreadId, runOrdinal: number) =>
  Effect.map(
    sql<{ readonly thread_id: string }>`
      WITH RECURSIVE forks(thread_id, deleted) AS (
        SELECT fork.thread_id, fork.deleted_at IS NOT NULL
        FROM orchestration_v2_projection_threads AS fork
        LEFT JOIN orchestration_v2_projection_runs AS run ON run.run_id =
          CASE WHEN json_valid(fork.payload_json)
            THEN json_extract(fork.payload_json, '$.forkedFrom.runId') END
        WHERE CASE WHEN json_valid(fork.payload_json)
            THEN json_extract(fork.payload_json, '$.forkedFrom.threadId') END = ${threadId}
          AND COALESCE(run.ordinal, ${runOrdinal}) >= ${runOrdinal}
        UNION
        SELECT fork.thread_id, fork.deleted_at IS NOT NULL
        FROM forks JOIN orchestration_v2_projection_threads AS fork
          ON CASE WHEN json_valid(fork.payload_json)
            THEN json_extract(fork.payload_json, '$.forkedFrom.threadId') END = forks.thread_id
      )
      SELECT DISTINCT thread_id FROM forks WHERE deleted = 0 AND thread_id <> ${threadId}
    `,
    (rows) => rows.map((row) => ThreadId.make(row.thread_id)),
  );

/** Puts back what a different build set aside or rebuilt, if this one reads it and nothing took its place. */
const putBack = Effect.fn("RecordHealing.putBack")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  build: string,
) {
  const originals = yield* sql<{
    readonly healed_id: number;
    readonly unit: number;
    readonly record_kind: string;
    readonly record_id: string;
    readonly payload_json: string;
    readonly replacement_json: string | null;
  }>`
    SELECT healed_id, unit, record_kind, record_id, payload_json, replacement_json
    FROM fork_healed_records
    WHERE thread_id = ${threadId} AND restorable = 1 AND tried_build <> ${build}
    ORDER BY healed_id
  `;
  const returned = new Map<StoredRecordName, number>();
  for (const unit of Map.groupBy(originals, (original) => original.unit).values()) {
    const records = unit.flatMap((original) => {
      const name = STORED_RECORD_NAMES.find((candidate) => candidate === original.record_kind);
      return name === undefined ? [] : [{ ...original, name }];
    });
    let readable = records.length === unit.length;
    for (const { name, payload_json } of records) {
      readable &&= Exit.isSuccess(yield* Effect.exit(storedRecordTable(name).decode(payload_json)));
    }
    if (!readable) continue;
    const restored = yield* sql
      .withTransaction(
        Effect.forEach(records, (original) =>
          Effect.gen(function* () {
            const table = sql(storedRecordSqlName(original.name));
            const id = sql(storedRecordTable(original.name).id);
            if (original.replacement_json !== null) {
              const updated = yield* sql`
                UPDATE ${table} SET payload_json = ${original.payload_json}
                WHERE ${id} = ${original.record_id} AND payload_json = ${original.replacement_json}
                RETURNING 1
              `;
              if (updated.length === 0) return yield* Effect.fail("changed" as const);
            } else {
              const columns = yield* sql<{ readonly name: string }>`
                SELECT key AS name FROM fork_healed_records, json_each(columns_json)
                WHERE healed_id = ${original.healed_id}
                  AND key IN (SELECT name FROM pragma_table_info(${storedRecordSqlName(original.name)}))
              `;
              const names = columns.map((column) => `"${column.name}"`).join(", ");
              const values = columns
                .map((column) => `json_extract(columns_json, '$."${column.name}"')`)
                .join(", ");
              yield* sql`
                INSERT INTO ${table} (${sql.literal(names)}, payload_json)
                SELECT ${sql.literal(values)}, payload_json FROM fork_healed_records
                WHERE healed_id = ${original.healed_id}
              `;
            }
          }),
        ),
      )
      .pipe(
        Effect.as(true),
        // A row with the same key or number was written since, so the original stays where it is.
        Effect.catchIf(
          (error) =>
            error === "changed" ||
            (SqlError.isSqlError(error) &&
              (error.reason._tag === "UniqueViolation" || error.reason._tag === "ConstraintError")),
          () => Effect.succeed(false),
        ),
      );
    if (!restored) continue;
    yield* sql`
      DELETE FROM fork_healed_records WHERE healed_id IN ${sql.in(records.map((record) => record.healed_id))}
    `;
    for (const { name } of records) returned.set(name, (returned.get(name) ?? 0) + 1);
  }
  yield* sql`
    UPDATE fork_healed_records SET tried_build = ${build}
    WHERE thread_id = ${threadId} AND tried_build <> ${build}
  `;
  return returned;
});

/** Threads with an original that this build has not tried to read. */
export const readThreadsToRetry = (sql: SqlClient.SqlClient, build: string) =>
  Effect.map(
    sql<{ readonly thread_id: string }>`
      SELECT DISTINCT thread_id FROM fork_healed_records
      WHERE restorable = 1 AND tried_build <> ${build}
    `,
    (rows) => new Set(rows.map((row) => ThreadId.make(row.thread_id))),
  );

/**
 * The thread's sessions, and those to close before a heal, or undefined when it has nothing to heal.
 * A session that is closing can still have its agent at work after its turn has ended.
 */
export const readHealPlan = Effect.fn("RecordHealing.readHealPlan")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  build: string,
) {
  const unreadable = yield* readUnreadable(sql, threadId);
  if (unreadable.length === 0) {
    const untried = yield* sql`
      SELECT 1 FROM fork_healed_records
      WHERE thread_id = ${threadId} AND restorable = 1 AND tried_build <> ${build} LIMIT 1
    `;
    return untried.length === 0 ? undefined : { sessionIds: [], sessionIdsToClose: [] };
  }
  const sessions = yield* sql<{ readonly provider_session_id: string }>`
    SELECT provider_session_id FROM orchestration_v2_projection_provider_session_bindings
    WHERE thread_id = ${threadId}
    UNION SELECT provider_session_id FROM orchestration_v2_projection_provider_threads
    WHERE thread_id = ${threadId} AND provider_session_id IS NOT NULL
  `;
  const sessionIds = sessions.map((row) => ProviderSessionId.make(row.provider_session_id));
  const stopsWork = yield* touchesWork(sql, threadId, unreadable);
  return { sessionIds, sessionIdsToClose: stopsWork ? sessionIds : [] };
});

/** Whether an unreadable record is part of work under way, which cannot go on without it. */
const touchesWork = Effect.fn("RecordHealing.touchesWork")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  unreadable: ReadonlyArray<UnreadableRecord>,
) {
  const active = yield* sql<{ readonly run_id: string }>`
    SELECT run_id FROM orchestration_v2_projection_runs
    WHERE thread_id = ${threadId} AND status IN ${sql.in(ACTIVE_RUN)}
  `;
  const activeRunIds = new Set(active.map((row) => row.run_id));
  return unreadable.some((record) =>
    ["conversation", "read-in-part"].includes(storedRecordTable(record.name).setAside)
      ? activeRunIds.size > 0
      : !record.finished || (record.runId !== null && activeRunIds.has(record.runId)),
  );
});

/**
 * Rebuilds or sets aside every record of the thread that will not decode, and puts back what a
 * different build left. Runs in a write transaction whose caller stores the returned events, so a
 * second call finds nothing to do and returns undefined.
 */
export const healThread = Effect.fn("RecordHealing.healThread")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  now: DateTime.Utc,
  build: string,
) {
  const returned = yield* putBack(sql, threadId, build);
  const unreadable = yield* readUnreadable(sql, threadId);
  if (unreadable.length === 0 && returned.size === 0) return undefined;
  const stopped = yield* touchesWork(sql, threadId, unreadable);
  const isCopy = yield* isImportedHome(sql);
  const firstUnit = yield* nextUnit(sql);
  let unit = firstUnit;
  // A heal that only puts back adds no original, so the time keeps its note apart from the others.
  const healId = `${threadId}:${unit}:${DateTime.toEpochMillis(now)}`;
  const healedAt = DateTime.formatIso(now);
  const keep = (): Kept => ({ threadId, unit: unit++, build, healedAt });

  const changed = new Map<StoredRecordName, number>(returned);
  const hidden = new Map<StoredRecordName, number>();
  const rebuilt = new Map<StoredRecordName, number>();
  const count = (counts: Map<StoredRecordName, number>, name: StoredRecordName, by = 1) => {
    counts.set(name, (counts.get(name) ?? 0) + by);
    if (counts !== changed) changed.set(name, (changed.get(name) ?? 0) + by);
  };
  const runOrdinalOf = (runId: string | null) =>
    Effect.map(
      sql<{ readonly ordinal: number }>`
        SELECT ordinal FROM orchestration_v2_projection_runs WHERE run_id = ${runId}
      `,
      (rows) => rows[0]?.ordinal ?? 0,
    );

  let firstRunOrdinal = Number.MAX_SAFE_INTEGER;
  let hiddenMessages = 0;
  const conversationIds = new Set<string>();
  const runsAside = new Map<string, string>();
  const single: Array<UnreadableRecord> = [];
  let lostSettings = false;
  for (const record of unreadable) {
    if (record.name === "threads") {
      if (yield* replaceThreadRow(sql, keep(), record.reason, isCopy)) count(rebuilt, "threads");
      else {
        lostSettings = true;
        count(changed, "threads");
      }
      continue;
    }
    firstRunOrdinal = Math.min(firstRunOrdinal, yield* runOrdinalOf(record.runId));
    const table = storedRecordTable(record.name);
    if (table.setAside === "conversation") {
      if (record.name === "provider_threads") conversationIds.add(record.id);
      else {
        const threads = yield* sql<{ readonly id: string }>`
          SELECT provider_thread_id AS id FROM orchestration_v2_projection_provider_threads
          WHERE thread_id = ${threadId} AND provider_session_id = ${record.id}
        `;
        for (const { id } of threads) conversationIds.add(id);
        yield* keepOriginals(sql, keep(), record.name, [record.id], record.reason, false);
        yield* deleteRecords(sql, record.name, [record.id]);
        count(hidden, record.name);
      }
      continue;
    }
    const replacement = isCopy ? undefined : yield* rebuild(sql, threadId, record);
    if (replacement !== undefined) {
      const name = sql(storedRecordSqlName(record.name));
      yield* keepOriginals(
        sql,
        keep(),
        record.name,
        [record.id],
        record.reason,
        record.finished,
        replacement,
      );
      yield* sql`UPDATE ${name} SET payload_json = ${replacement} WHERE ${sql(table.id)} = ${record.id}`;
      if (record.name === "runs") {
        yield* sql`
          UPDATE orchestration_v2_projection_runs
          SET status = json_extract(payload_json, '$.status'),
            completed_at = json_extract(payload_json, '$.completedAt')
          WHERE run_id = ${record.id}
        `;
      }
      count(rebuilt, record.name);
      continue;
    }
    if (table.setAside === "run" && record.runId !== null) {
      runsAside.set(record.runId, record.reason);
      continue;
    }
    // A turn that is still to start is nothing without its message.
    if (record.name === "messages") {
      const queued = yield* sql<{ readonly run_id: string }>`
        SELECT run_id FROM orchestration_v2_projection_runs
        WHERE run_id = ${record.runId} AND status = 'queued'
      `;
      if (queued[0] !== undefined) {
        runsAside.set(queued[0].run_id, record.reason);
        continue;
      }
    }
    single.push(record);
  }
  const openTasks = yield* sql<{ readonly child: string }>`
    SELECT child_thread_id AS child FROM orchestration_v2_projection_subagents
    WHERE thread_id = ${threadId} AND origin = 'app_owned' AND child_thread_id IS NOT NULL
      AND NOT ${sql.literal(STORED_RECORD_TABLES.subagents.finished)}
      AND (run_id IN ${sql.in([...runsAside.keys()])} OR subagent_id IN ${sql.in(
        single.flatMap((record) => (record.name === "subagents" ? [record.id] : [])),
      )})
  `;
  for (const [runId, reason] of runsAside) {
    const owned = yield* setRunAside(sql, keep(), runId, reason);
    count(hidden, "runs");
    hiddenMessages += owned.get("messages")?.length ?? 0;
  }
  for (const record of single) {
    if (record.runId !== null && runsAside.has(record.runId)) continue;
    yield* keepOriginals(sql, keep(), record.name, [record.id], record.reason, record.finished);
    yield* deleteRecords(sql, record.name, [record.id]);
    count(hidden, record.name);
  }
  if (conversationIds.size > 0) {
    const ids = [...conversationIds];
    yield* keepOriginals(
      sql,
      keep(),
      "provider_threads",
      ids,
      "Its session cannot be resumed.",
      false,
    );
    yield* deleteRecords(sql, "provider_threads", ids);
    yield* forgetConversations(sql, ids);
    count(hidden, "provider_threads", ids.length);
  }

  let eventCount = 0;
  const eventId = () => EventId.make(`event:healed:${healId}:${eventCount++}`);
  const forksShowing = yield* liveForksShowing(
    sql,
    threadId,
    returned.size > 0 ? 0 : firstRunOrdinal,
  );
  const ended = stopped ? yield* endWork(sql, threadId, now, eventId) : [];
  const events = [
    ...ended,
    ...(yield* nameTurnsSetAside(sql, threadId, firstUnit, now, eventId, ended)),
    ...(changed.has("runs") ? yield* followForkPoints(sql, threadId, now, eventId) : []),
  ];
  const describe = (counts: ReadonlyMap<StoredRecordName, number>, inFork = false) =>
    [...counts].flatMap(([name, amount]) =>
      inFork && storedRecordTable(name).setAside === "conversation" ? [] : [countOf(name, amount)],
    );
  const outcome: Outcome = {
    hidden: describe(hidden),
    hiddenCount: [...hidden.values()].reduce((sum, amount) => sum + amount, 0),
    hiddenMessages,
    rebuilt: [...rebuilt].map(([name, amount]) => rebuiltOf(name, amount)),
    returned: describe(returned),
    newConversation: conversationIds.size > 0,
    lostSettings,
    stopped,
  };
  events.push(
    noteEvent(eventId(), `${HEAL_NOTE_PREFIX}${healId}`, threadId, now, noteMessage(outcome)),
  );
  // A fork shows the source's history, not its agent session or its queue.
  const forkMessage = noteMessage({
    ...outcome,
    hidden: describe(hidden, true),
    newConversation: false,
    lostSettings: false,
    stopped: false,
  });
  if (forkMessage !== "") {
    for (const forkId of forksShowing) {
      events.push(
        noteEvent(eventId(), `${HEAL_NOTE_PREFIX}${healId}:${forkId}`, forkId, now, forkMessage),
      );
    }
  }
  yield* Effect.logWarning("Healed records that this build could not read", {
    threadId,
    hidden: Object.fromEntries(hidden),
    rebuilt: Object.fromEntries(rebuilt),
    returned: Object.fromEntries(returned),
    stopped,
  });
  return {
    events,
    stopped,
    abandoned: openTasks.map((task) => ThreadId.make(task.child)),
    changed: Object.fromEntries(changed),
  } satisfies ThreadHeal;
});

/** A turn that was set aside whole and that no rewind has discarded since. */
export interface SetAsideRun {
  readonly id: string;
  readonly ordinal: number;
  readonly providerThreadId: string | null;
  /** The provider's own lasting name of the turn, where its record tells it. */
  readonly nativeTurnId: string | null;
}

export const readSetAsideRuns = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  sql<SetAsideRun>`
    SELECT record_id AS id, json_extract(columns_json, '$.ordinal') AS ordinal,
      json_extract(columns_json, '$.provider_thread_id') AS "providerThreadId", (
        SELECT CASE WHEN json_valid(turn.payload_json)
          THEN CASE json_extract(turn.payload_json, '$.nativeTurnRef.strength') WHEN 'strong'
            THEN json_extract(turn.payload_json, '$.nativeTurnRef.nativeId') END END
        FROM fork_healed_records AS turn
        WHERE turn.thread_id = ${threadId} AND turn.record_kind = 'provider_turns'
          AND turn.unit = run.unit
        ORDER BY turn.healed_id LIMIT 1
      ) AS "nativeTurnId"
    FROM fork_healed_records AS run
    WHERE thread_id = ${threadId} AND record_kind = 'runs' AND discarded = 0
      AND replacement_json IS NULL
    ORDER BY ordinal
  `;

/**
 * The run, when it was set aside after a restart cut it, or as a failed continuation of a cut run,
 * and no Stop asked to end it.
 */
export const readSetAsideCutRun = (sql: SqlClient.SqlClient, threadId: ThreadId, runId: RunId) =>
  Effect.map(
    sql<{ readonly ordinal: number }>`
      SELECT json_extract(columns_json, '$.ordinal') AS ordinal
      FROM fork_healed_records AS run
      WHERE thread_id = ${threadId} AND record_kind = 'runs' AND record_id = ${runId}
        AND discarded = 0 AND replacement_json IS NULL
        AND (json_extract(columns_json, '$.status') = 'cancelled'
          OR (json_extract(columns_json, '$.status') = 'failed'
            AND CASE WHEN json_valid(payload_json)
              THEN json_extract(payload_json, '$.restartContinuationOfRunId') IS NOT NULL END))
        AND NOT EXISTS (
          SELECT 1 FROM fork_healed_records AS stop
          WHERE stop.thread_id = ${threadId} AND stop.record_kind = 'turn_items'
            AND stop.unit = run.unit
            AND json_extract(stop.columns_json, '$.type') = 'run_interrupt_request'
            AND json_extract(stop.columns_json, '$.status') <> 'cancelled'
        )
    `,
    ([run]) => run,
  );

// Every payload field by which an adapter finds where a turn starts in its conversation.
const decodeTurnPlace = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    OrchestrationV2ProviderTurnJson.mapFields(
      Struct.pick([
        "nativeTurnRef",
        "nativeThreadRef",
        "promptDropped",
        "startedAt",
        "completedAt",
      ]),
    ),
  ),
);

const ENDED_TURN = ["completed", "interrupted", "failed", "cancelled"] as const;

/**
 * The agent's own turns that are set aside, but that its conversation still holds. One whose place
 * there cannot be told from what is left of it has a `nativeTurnRef` without an id.
 */
export const readSetAsideProviderTurns = Effect.fn("RecordHealing.readSetAsideProviderTurns")(
  function* (sql: SqlClient.SqlClient, threadId: ThreadId) {
    const rows = yield* sql<{
      readonly id: string;
      readonly provider_thread_id: string;
      readonly node_id: string;
      readonly run_attempt_id: string | null;
      readonly ordinal: number;
      readonly status: string;
      readonly driver: string;
      readonly payload_json: string;
    }>`
      WITH rolled_back(attempt_id) AS (
        SELECT attempt.attempt_id FROM orchestration_v2_projection_runs AS run
        JOIN orchestration_v2_projection_run_attempts AS attempt ON attempt.run_id = run.run_id
        WHERE run.thread_id = ${threadId} AND run.status = 'rolled_back'
        UNION
        SELECT attempt.record_id FROM fork_healed_records AS run
        JOIN fork_healed_records AS attempt
          ON attempt.thread_id = run.thread_id AND attempt.record_kind = 'run_attempts'
            AND attempt.unit = run.unit
        WHERE run.thread_id = ${threadId} AND run.record_kind = 'runs'
          AND json_extract(run.columns_json, '$.status') = 'rolled_back'
      )
      SELECT record_id AS id, json_extract(columns_json, '$.provider_thread_id') AS provider_thread_id,
        json_extract(columns_json, '$.node_id') AS node_id,
        json_extract(columns_json, '$.run_attempt_id') AS run_attempt_id,
        json_extract(columns_json, '$.ordinal') AS ordinal,
        json_extract(columns_json, '$.status') AS status, conversation.driver,
        fork_healed_records.payload_json
      FROM fork_healed_records
      JOIN orchestration_v2_projection_provider_threads AS conversation
        ON conversation.provider_thread_id = json_extract(columns_json, '$.provider_thread_id')
      WHERE fork_healed_records.thread_id = ${threadId} AND record_kind = 'provider_turns'
        AND replacement_json IS NULL AND discarded = 0
        AND COALESCE(json_extract(columns_json, '$.run_attempt_id'), '') NOT IN rolled_back
        -- An agent that reports the turn again stores it anew.
        AND record_id NOT IN (
          SELECT provider_turn_id FROM orchestration_v2_projection_provider_turns
          WHERE thread_id = ${threadId}
        )
      ORDER BY ordinal
    `;
    return rows.map((row): OrchestrationV2ProviderTurn => ({
      ...Option.getOrElse(decodeTurnPlace(row.payload_json), () => ({
        nativeTurnRef: {
          driver: ProviderDriverKind.make(row.driver),
          nativeId: null,
          strength: "none" as const,
        },
        startedAt: null,
        completedAt: null,
      })),
      id: ProviderTurnId.make(row.id),
      providerThreadId: ProviderThreadId.make(row.provider_thread_id),
      nodeId: NodeId.make(row.node_id),
      runAttemptId: row.run_attempt_id === null ? null : RunAttemptId.make(row.run_attempt_id),
      ordinal: row.ordinal,
      // Setting a turn aside ends it, and adapters pass over a turn that has not ended.
      status: ENDED_TURN.find((status) => status === row.status) ?? "interrupted",
    }));
  },
);

/** The turns an agent's conversation holds, in order, whether or not the thread still shows them. */
export const withSetAsideTurns = (
  shown: ReadonlyArray<OrchestrationV2ProviderTurn>,
  setAside: ReadonlyArray<OrchestrationV2ProviderTurn>,
): ReadonlyArray<OrchestrationV2ProviderTurn> =>
  setAside.length === 0
    ? shown
    : [...shown, ...setAside].toSorted((left, right) => left.ordinal - right.ordinal);

/**
 * Keeps every record that was set aside from the runs, whole or alone, from coming back, and from
 * counting as part of the agent's conversation. `providerTurnIds` names turns that belong to no run.
 */
export const discardSetAsideRuns = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  runIds: ReadonlyArray<string>,
  providerTurnIds: ReadonlyArray<string>,
) => sql`
  WITH discarded(run_id) AS (SELECT value FROM json_each(${JSON.stringify(runIds)}))
  UPDATE fork_healed_records SET restorable = 0, discarded = 1
  WHERE thread_id = ${threadId} AND discarded = 0 AND (
    unit IN (
      SELECT unit FROM fork_healed_records
      WHERE thread_id = ${threadId} AND record_kind = 'runs' AND record_id IN discarded
    )
    OR json_extract(columns_json, '$.run_id') IN discarded
    OR json_extract(columns_json, '$.target_run_id') IN discarded
    OR json_extract(columns_json, '$.run_attempt_id') IN (
      SELECT attempt_id FROM orchestration_v2_projection_run_attempts WHERE run_id IN discarded
      UNION SELECT record_id FROM fork_healed_records
      WHERE thread_id = ${threadId} AND record_kind = 'run_attempts'
        AND json_extract(columns_json, '$.run_id') IN discarded
    )
    OR (record_kind = 'provider_turns'
      AND record_id IN (SELECT value FROM json_each(${JSON.stringify(providerTurnIds)})))
    OR (record_kind = 'runtime_requests' AND json_extract(columns_json, '$.node_id') IN (
      SELECT node_id FROM orchestration_v2_projection_nodes WHERE run_id IN discarded
      UNION SELECT record_id FROM fork_healed_records
      WHERE thread_id = ${threadId} AND record_kind = 'nodes'
        AND json_extract(columns_json, '$.run_id') IN discarded
    ))
  )
`;

/** The highest number a set-aside record of the thread holds, so that no new one repeats it. */
export const readSetAsideOrdinals = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  Effect.map(
    sql<{ readonly record_kind: string; readonly parent: string | null; readonly ordinal: number }>`
      SELECT record_kind, json_extract(columns_json, '$.provider_thread_id') AS parent,
        MAX(json_extract(columns_json, '$.ordinal')) AS ordinal
      FROM fork_healed_records
      WHERE thread_id = ${threadId} AND replacement_json IS NULL
        AND record_kind IN ('runs', 'provider_turns')
      GROUP BY 1, 2
    `,
    (rows) => ({
      run: Math.max(
        0,
        ...rows.filter((row) => row.record_kind === "runs").map((row) => row.ordinal),
      ),
      providerTurns: new Map(
        rows.flatMap((row) =>
          row.record_kind === "provider_turns" && row.parent !== null
            ? [[row.parent, row.ordinal] as const]
            : [],
        ),
      ),
    }),
  );
