import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_THREAD_FIELD_CLASSES,
  OrchestrationV2AppThreadJson,
  type OrchestrationV2AppThread,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { STORED_RECORD_TABLES } from "./StoredRecords.ts";

type ThreadField = keyof OrchestrationV2AppThread;

const isThreadField = (name: string): name is ThreadField =>
  name in ORCHESTRATION_V2_THREAD_FIELD_CLASSES;

export const THREAD_FIELDS = Object.keys(ORCHESTRATION_V2_THREAD_FIELD_CLASSES).filter(
  isThreadField,
);

/** The one place whose rows a thread's fields are also written to, in the same statement. */
export const THREAD_FIELD_COLUMNS = {
  id: "thread_id",
  projectId: "project_id",
  title: "title",
  providerInstanceId: "provider_instance_id",
  runtimeMode: "runtime_mode",
  interactionMode: "interaction_mode",
  activeProviderThreadId: "active_provider_thread_id",
  createdAt: "created_at",
  updatedAt: "updated_at",
  archivedAt: "archived_at",
  deletedAt: "deleted_at",
} as const satisfies Partial<Record<ThreadField, string>>;
const FIELD_COLUMNS: Partial<Record<ThreadField, string>> = THREAD_FIELD_COLUMNS;

type ThreadFieldClasses = typeof ORCHESTRATION_V2_THREAD_FIELD_CLASSES;
type BlockingField = {
  [Field in ThreadField]: ThreadFieldClasses[Field] extends "display" ? never : Field;
}[ThreadField];

const ORIGIN_NAME = "where the thread came from";
const FIELD_NAMES: Record<BlockingField, string> = {
  id: ORIGIN_NAME,
  createdBy: ORIGIN_NAME,
  creationSource: ORIGIN_NAME,
  historyOrigin: ORIGIN_NAME,
  linkOrigin: ORIGIN_NAME,
  delegatedFrom: ORIGIN_NAME,
  launchedFrom: ORIGIN_NAME,
  workflowRun: ORIGIN_NAME,
  lineage: ORIGIN_NAME,
  forkedFrom: ORIGIN_NAME,
  importedCopy: "whether the thread is an imported copy",
  handoff: "whether the thread is moving to another machine",
  projectId: "project",
  providerInstanceId: "provider",
  modelSelection: "model",
  runtimeMode: "permission mode",
  interactionMode: "plan mode",
  branch: "branch",
  worktreePath: "folder",
  toolOverrides: "tools",
};

/** Names the blocking fields for a person, since a refusal is shown as it is. */
export const describeBlockingFields = (fields: ReadonlyArray<string>): string =>
  [
    ...new Set(
      Object.entries(FIELD_NAMES).flatMap(([field, name]) =>
        fields.includes(field) ? [name] : [],
      ),
    ),
  ].join(", ");

/**
 * Stands in for a folder that could not be read, since an empty value would mean the project's own.
 * It cannot exist, because its parent is a file.
 */
export const UNREADABLE_WORKTREE_PATH = "/dev/null/unreadable-folder";
/** Why nothing accepts the stand-in as the folder of a thread, in words for a person. */
export const UNREADABLE_FOLDER_REFUSAL =
  "This thread's folder cannot be read, so no thread can work in it. Choose another folder.";
export const UNREADABLE_PROJECT_ID = ProjectId.make("unreadable-project");
const UNREADABLE_TITLE = "Unreadable title";
const UNREADABLE_TIME = "1970-01-01T00:00:00.000Z";

/**
 * What a client gets, as JSON, for an unreadable field that a contract requires or whose absence
 * would lift a limit. Every other unreadable field is absent.
 */
const STAND_INS: Partial<Record<ThreadField, (threadId: ThreadId) => unknown>> = {
  createdBy: () => "system",
  creationSource: () => "server",
  projectId: () => UNREADABLE_PROJECT_ID,
  title: () => UNREADABLE_TITLE,
  providerInstanceId: () => "unreadable-provider",
  modelSelection: () => ({ instanceId: "unreadable-provider", model: "unreadable-model" }),
  runtimeMode: () => "approval-required",
  interactionMode: () => "default",
  branch: () => "unreadable-branch",
  worktreePath: () => UNREADABLE_WORKTREE_PATH,
  activeProviderThreadId: () => null,
  importedCopy: () => true,
  linkOrigin: () => ({ sessionId: "unreadable-session", label: "" }),
  lineage: (threadId) => ({
    parentThreadId: null,
    relationshipToParent: null,
    rootThreadId: threadId,
  }),
  forkedFrom: () => null,
  createdAt: () => UNREADABLE_TIME,
  updatedAt: () => UNREADABLE_TIME,
  archivedAt: () => null,
  deletedAt: () => null,
};

/** Stored in place of a value that is lost for good. No field that decides anything accepts it. */
const LOST = false;

const fieldDecoders = new Map(
  Object.entries(OrchestrationV2AppThreadJson.fields).map(([name, field]) => [
    name,
    Schema.decodeUnknownExit(Schema.Struct({ [name]: field })),
  ]),
);

const decodes = (field: ThreadField, value: unknown) => {
  const decode = fieldDecoders.get(field);
  return (
    decode !== undefined && Exit.isSuccess(decode(value === undefined ? {} : { [field]: value }))
  );
};

/**
 * SQL that is true of a thread row whose folder or fork source cannot be read, with the prefix of
 * the row's columns. `fork_threads_unreadable_place_idx` holds the live ones.
 */
export const namesUnreadablePlace = (sql: SqlClient.SqlClient, prefix = "") => {
  const payload = `${prefix}payload_json`;
  return sql.literal(`CASE WHEN json_valid(${payload}) THEN
    CASE json_type(${payload}, '$.worktreePath') WHEN 'null' THEN 0
      WHEN 'text' THEN trim(json_extract(${payload}, '$.worktreePath')) = '' ELSE 1 END
    OR CASE json_type(${payload}, '$.forkedFrom') WHEN 'null' THEN 0 WHEN 'object' THEN
      CASE json_extract(${payload}, '$.forkedFrom.type')
        WHEN 'run' THEN json_type(${payload}, '$.forkedFrom.threadId') IS NOT 'text'
        WHEN 'node' THEN 0 WHEN 'provider_thread' THEN 0 ELSE 1 END
    ELSE 1 END
  ELSE 1 END`);
};

/** The part of `namesUnreadablePlace` that is about the folder. */
export const namesUnreadableFolder = (sql: SqlClient.SqlClient) =>
  sql.literal(`CASE WHEN json_valid(payload_json) THEN
    CASE json_type(payload_json, '$.worktreePath') WHEN 'null' THEN 0
      WHEN 'text' THEN trim(json_extract(payload_json, '$.worktreePath')) = '' ELSE 1 END
  ELSE 1 END`);

/**
 * SQL that is true while a live thread names a folder or fork source that cannot be read. It could
 * be any folder and any thread, so nothing that a live thread may still need is deleted meanwhile.
 */
export const liveThreadNamesUnreadablePlace = (sql: SqlClient.SqlClient) => sql`EXISTS (
  SELECT 1 FROM orchestration_v2_projection_threads INDEXED BY fork_threads_unreadable_place_idx
  WHERE deleted_at IS NULL AND ${namesUnreadablePlace(sql)}
)`;

const decodeObject = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const encodeObject = Schema.encodeSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const decodeThread = Schema.decodeUnknownEffect(OrchestrationV2AppThreadJson);
const decodeFolder = Schema.decodeUnknownOption(OrchestrationV2AppThreadJson.fields.worktreePath);
const encodeIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const readTime = (value: unknown) =>
  typeof value === "string" ? DateTime.make(value) : Option.none();

/** The folder that a stored value names, or null when this build cannot read it as one. */
export const readFolder = (value: unknown) => Option.getOrNull(decodeFolder(value));

/**
 * Whether nothing of the row can be read, so that the healer has to replace it. A row without its
 * id is no thread, so what it leaves out says nothing.
 */
export const isLostThreadRow = (threadId: ThreadId, payloadJson: string) =>
  Effect.map(
    Effect.option(decodeObject(payloadJson)),
    (stored) => Option.isNone(stored) || stored.value.id !== threadId,
  );

/** The stored values that this build cannot read, by field, of a row that parses. */
export const readUnreadableValues = Effect.fn("ThreadRow.readUnreadableValues")(function* (
  payloadJson: string,
) {
  const stored = Option.getOrElse(yield* Effect.option(decodeObject(payloadJson)), () => ({}));
  return Object.fromEntries(
    Object.entries(stored).filter(
      ([field, value]) => isThreadField(field) && value !== LOST && !decodes(field, value),
    ),
  );
});

const readColumns = Effect.fn("ThreadRow.readColumns")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  const [row] = yield* sql<Record<string, unknown>>`
    SELECT ${sql.literal(Object.values(FIELD_COLUMNS).join(", "))}
    FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
  `;
  return row ?? {};
});

/** The thread as it was made, or nothing when that event is gone or will not parse. */
const readCreated = Effect.fn("ThreadRow.readCreated")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  const [event] = yield* sql<{ readonly payload_json: string }>`
    SELECT payload_json FROM orchestration_events
    WHERE aggregate_kind = 'thread' AND stream_id = ${threadId} AND event_type = 'thread.created'
      AND json_valid(payload_json)
    ORDER BY sequence DESC LIMIT 1
  `;
  return event === undefined ? undefined : yield* decodeObject(event.payload_json);
});

const readInPart = Effect.fn("ThreadRow.readInPart")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  payloadJson: string,
) {
  const stored = yield* decodeObject(payloadJson);
  const columns = yield* readColumns(sql, threadId);
  const created = yield* readCreated(sql, threadId);
  const values: Record<string, unknown> = {};
  const unreadableFields: Array<string> = [];
  for (const field of THREAD_FIELDS) {
    const fieldClass = ORCHESTRATION_V2_THREAD_FIELD_CLASSES[field];
    const column = FIELD_COLUMNS[field];
    const candidates = [
      stored[field],
      ...(column === undefined ? [] : [columns[column]]),
      // A limit that the thread was made with is never lifted by its absence from the row.
      ...(fieldClass === "origin" && created !== undefined ? [created[field]] : []),
    ].filter((value) => decodes(field, value));
    const value =
      candidates.length === 0
        ? STAND_INS[field]?.(threadId)
        : candidates.find((candidate) => candidate !== undefined);
    if (candidates.length === 0) unreadableFields.push(field);
    if (value !== undefined) values[field] = value;
  }
  return { ...(yield* decodeThread(values)), unreadableFields };
});

/**
 * Reads a stored thread, field by field when the row does not decode as a whole. Only a row
 * with nothing to read fails, which the healer then replaces.
 */
export const readThreadRow = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  payloadJson: string,
) {
  const decoded = yield* Effect.result(STORED_RECORD_TABLES.threads.decode(payloadJson));
  if (decoded._tag === "Success") return decoded.success;
  if (yield* isLostThreadRow(threadId, payloadJson)) return yield* decoded.failure;
  return yield* readInPart(sql, threadId, payloadJson);
});

/** Whether a stored value is text that an id or a title can hold as it is. */
export const isStoredText = (value: unknown): value is string =>
  typeof value === "string" && value !== "" && value.trim() === value;

/** The columns that a list of threads reads instead of the threads. */
interface ListedRow {
  readonly thread_id: string;
  readonly project_id: unknown;
  readonly title?: unknown;
  readonly updated_at?: unknown;
}

/**
 * Reads the columns of listed threads. A column that does not decode takes its value from the rest
 * of the row, as the thread itself does, and otherwise holds the stand-in: one row never fails the
 * list for the other threads.
 */
export const readListedRows = Effect.fnUntraced(function* <Row extends ListedRow>(
  sql: SqlClient.SqlClient,
  rows: ReadonlyArray<Row>,
) {
  const damaged = rows.flatMap((row) =>
    isStoredText(row.project_id) &&
    (row.title === undefined || isStoredText(row.title)) &&
    (row.updated_at === undefined || Option.isSome(readTime(row.updated_at)))
      ? []
      : [row.thread_id],
  );
  const threads = new Map<string, OrchestrationV2AppThread>();
  const stored =
    damaged.length === 0
      ? []
      : yield* sql<{ readonly thread_id: string; readonly payload_json: string }>`
          SELECT thread_id, payload_json FROM orchestration_v2_projection_threads
          WHERE thread_id IN (SELECT value FROM json_each(${encodeIds(damaged)}))
        `;
  for (const { thread_id, payload_json } of stored) {
    // Only a read of the thread itself heals a row with nothing to read.
    const thread = yield* Effect.option(readThreadRow(sql, ThreadId.make(thread_id), payload_json));
    if (Option.isSome(thread)) threads.set(thread_id, thread.value);
  }
  return rows.map((row) => {
    const thread = threads.get(row.thread_id);
    return {
      row,
      id: ThreadId.make(row.thread_id),
      projectId: isStoredText(row.project_id)
        ? ProjectId.make(row.project_id)
        : (thread?.projectId ?? UNREADABLE_PROJECT_ID),
      title: isStoredText(row.title) ? row.title : (thread?.title ?? UNREADABLE_TITLE),
      updatedAt: Option.getOrElse(
        readTime(row.updated_at),
        () => thread?.updatedAt ?? DateTime.makeUnsafe(UNREADABLE_TIME),
      ),
    };
  });
});

/**
 * What to store for a thread that was read in part: the stored value of each field that is still
 * unreadable, never its stand-in, so that a build which can read the value still finds it.
 */
export const keepUnreadableFields = Effect.fn("ThreadRow.keepUnreadableFields")(function* (
  payloadJson: string,
  unreadableFields: ReadonlyArray<string>,
  storedJson: string | undefined,
) {
  const values: Record<string, unknown> = { ...(yield* decodeObject(payloadJson)) };
  const stored = storedJson === undefined ? {} : yield* decodeObject(storedJson);
  delete values.unreadableFields;
  for (const field of unreadableFields) {
    if (!isThreadField(field)) continue;
    const isKept = stored[field] !== undefined && !decodes(field, stored[field]);
    if (isKept) values[field] = stored[field];
    else if (ORCHESTRATION_V2_THREAD_FIELD_CLASSES[field] === "display") delete values[field];
    else values[field] = LOST;
  }
  return encodeObject(values);
});

/**
 * The thread as its newest event holds it, or nothing when that is not certain: a pruned event,
 * which leaves a gap in the numbers after this one, can have changed the thread again.
 */
const readNewest = Effect.fn("ThreadRow.readNewest")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  const [event] = yield* sql<{ readonly payload_json: string; readonly is_newest: number }>`
    SELECT payload_json, (
      SELECT COUNT(*) = MAX(later.stream_version) - event.stream_version + 1
      FROM orchestration_events AS later
      WHERE later.aggregate_kind = 'thread' AND later.stream_id = ${threadId}
        AND later.stream_version >= event.stream_version
    ) AS is_newest
    FROM orchestration_events AS event
    WHERE aggregate_kind = 'thread' AND stream_id = ${threadId} AND event_type LIKE 'thread.%'
      AND event_type NOT IN ('thread.pull-request-link-updated', 'thread.visit-recorded')
    ORDER BY sequence DESC LIMIT 1
  `;
  if (event?.is_newest !== 1) return undefined;
  const newest = Option.getOrUndefined(yield* Effect.option(decodeObject(event.payload_json)));
  return newest?.id === threadId ? newest : undefined;
});

/** Whether anything left of the thread names tool settings, which most threads never had. */
const hadToolOverrides = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  Effect.map(
    sql`
      SELECT 1 FROM orchestration_v2_projection_threads
      WHERE thread_id = ${threadId} AND instr(payload_json, '"toolOverrides"') > 0
      UNION ALL
      SELECT 1 FROM orchestration_events
      WHERE aggregate_kind = 'thread' AND stream_id = ${threadId} AND event_type LIKE 'thread.%'
        AND instr(payload_json, '"toolOverrides"') > 0
      LIMIT 1
    `,
    (rows) => rows.length > 0,
  );

/**
 * A row for a thread with nothing to read in it, from its columns and its events. What none of
 * them tells has to be set by a person.
 */
export const replaceLostThreadRow = Effect.fn("ThreadRow.replaceLostThreadRow")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  isCopy: boolean,
) {
  const columns = yield* readColumns(sql, threadId);
  const created = yield* readCreated(sql, threadId);
  const newest = yield* readNewest(sql, threadId);
  // An event of a thread that was read in part holds stand-ins for the fields it names here.
  const standIns = new Set(Array.isArray(newest?.unreadableFields) ? newest.unreadableFields : []);
  const [moved] = yield* sql<{ readonly payload_json: string }>`
    SELECT payload_json FROM orchestration_events
    WHERE aggregate_kind = 'thread' AND stream_id = ${threadId}
      AND CASE WHEN json_valid(payload_json)
        THEN json_type(payload_json, '$.handoff') IS NOT NULL END
    ORDER BY sequence DESC LIMIT 1
  `;
  const values: Record<string, unknown> = {};
  for (const field of THREAD_FIELDS) {
    const fieldClass = ORCHESTRATION_V2_THREAD_FIELD_CLASSES[field];
    const column = FIELD_COLUMNS[field];
    if (column !== undefined && decodes(field, columns[column])) values[field] = columns[column];
    else if (fieldClass === "origin") {
      const value = created === undefined ? LOST : created[field];
      if (value !== undefined) values[field] = value;
    } else if (newest !== undefined && !standIns.has(field) && decodes(field, newest[field])) {
      if (newest[field] !== undefined) values[field] = newest[field];
    } else if (field === "handoff") {
      if (moved !== undefined) values.handoff = (yield* decodeObject(moved.payload_json)).handoff;
    } else if (field === "toolOverrides") {
      if (yield* hadToolOverrides(sql, threadId)) values.toolOverrides = LOST;
    } else if (fieldClass === "setting") values[field] = LOST;
  }
  if (isCopy) values.importedCopy = true;
  const isWhole = !THREAD_FIELDS.some((field) => values[field] === LOST);
  return { payloadJson: encodeObject(values), isWhole };
});
