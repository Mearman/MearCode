/**
 * Which messages, commands and tool calls name which issue, pull request or repository. SQL cannot parse a reference, so triggers queue the rows that may hold one and `drain` reads them; that covers every writer of the projection, and history from before the index.
 */
import {
  commandReferences,
  textReferences,
  toolInputText,
  toolReferences,
  type ForgeReference,
  type ReferenceQuery,
} from "@t3tools/shared/forgeReferences";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { plainSearchText, searchableThreadCondition } from "./messageSearchIndex.ts";

const DRAIN_BATCH = 500;
// The newest references read per query, as message search stops at its newest hits.
const HIT_LIMIT = 2000;

const MESSAGE_PREFILTER = (row: string) => `
  ${row}.streaming = 0
  AND ${row}.role IN ('user', 'assistant')
  AND json_valid(${row}.payload_json)
  AND instr(json_extract(${row}.payload_json, '$.text'), '/') > 0
`;

// Statuses are those `isOrchestrationV2WorkActive` names: an active item's output still grows.
const ITEM_INPUT = (row: string) =>
  `json_extract(${row}.payload_json, CASE ${row}.type WHEN 'subagent' THEN '$.prompt' ELSE '$.input' END)`;
const ITEM_PREFILTER = (row: string) => `
  ${row}.type IN ('command_execution', 'dynamic_tool', 'subagent')
  AND ${row}.status NOT IN ('pending', 'running', 'waiting')
  AND json_valid(${row}.payload_json)
  AND (
    instr(${ITEM_INPUT(row)}, '/') > 0
    OR instr(${ITEM_INPUT(row)}, 'gh ') > 0
    OR instr(${ITEM_INPUT(row)}, '"repo') > 0
  )
`;

const SOURCES = [
  {
    table: "orchestration_v2_projection_messages",
    id: "message_id",
    kind: "message",
    prefilter: MESSAGE_PREFILTER,
    columns: "payload_json, streaming, role",
  },
  {
    table: "orchestration_v2_projection_turn_items",
    id: "turn_item_id",
    kind: "item",
    prefilter: ITEM_PREFILTER,
    columns: "payload_json, status, type",
  },
] as const;

/** Creates the index and queues the history already stored. */
export const createReferenceIndex = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE fork_thread_references (
      repo TEXT NOT NULL,
      number INTEGER NOT NULL,
      item_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      source TEXT NOT NULL,
      PRIMARY KEY (repo, number, item_id)
    ) WITHOUT ROWID
  `;
  yield* sql`CREATE INDEX fork_thread_references_item ON fork_thread_references (item_id)`;
  yield* sql`
    CREATE TABLE fork_reference_pending (
      kind TEXT NOT NULL,
      item_id TEXT NOT NULL,
      PRIMARY KEY (kind, item_id)
    ) WITHOUT ROWID
  `;
  for (const { table, id, kind, prefilter, columns } of SOURCES) {
    const name = `fork_reference_${kind}`;
    const queue = `INSERT OR IGNORE INTO fork_reference_pending VALUES ('${kind}', new.${id});`;
    const forget = `
      DELETE FROM fork_thread_references WHERE item_id = old.${id};
      DELETE FROM fork_reference_pending WHERE kind = '${kind}' AND item_id = old.${id};
    `;
    yield* sql.unsafe(`
      CREATE TRIGGER ${name}_insert AFTER INSERT ON ${table}
      WHEN ${prefilter("new")}
      BEGIN ${queue} END
    `);
    const changed = columns
      .split(", ")
      .map((column) => `old.${column} IS NOT new.${column}`)
      .join(" OR ");
    yield* sql.unsafe(`
      CREATE TRIGGER ${name}_update AFTER UPDATE OF ${columns} ON ${table}
      WHEN (${changed}) AND ${prefilter("new")}
      BEGIN ${queue} END
    `);
    yield* sql.unsafe(`
      CREATE TRIGGER ${name}_delete AFTER DELETE ON ${table}
      BEGIN ${forget} END
    `);
    yield* sql.unsafe(`
      INSERT OR IGNORE INTO fork_reference_pending
      SELECT '${kind}', ${id} FROM ${table} AS stored WHERE ${prefilter("stored")}
    `);
  }
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asText = (value: unknown) => (typeof value === "string" ? value : "");

function parsePayload(payload: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(payload);
  return isRecord(parsed) ? parsed : {};
}

// Only a command or tool that creates an item names it in its output alone; other output, such as an issue list, would tie a thread to every item it happened to print.
const CREATES_BY_COMMAND = /\bgh\b[^\n|;&]*\b(?:issue|pr)\s+create\b/;
const CREATES_BY_TOOL = /create.?(?:issue|pull)/i;

type Source = "user" | "assistant" | "command" | "tool";

interface Read {
  readonly source: Source;
  readonly text: string;
  readonly references: ReadonlyArray<ForgeReference>;
}

/** What a stored row says, and the references in it. */
function readRow(type: string, payload: string, searchText: string | null): Read {
  const value = parsePayload(payload);
  if (type === "user" || type === "assistant") {
    const text = searchText ?? plainSearchText(asText(value.text));
    // The raw text too, since a link's address is not part of how the message reads.
    const references = textReferences(text);
    const linked = textReferences(asText(value.text)).filter(
      (reference) =>
        !references.some(
          (known) => known.repo === reference.repo && known.number === reference.number,
        ),
    );
    return { source: type, text, references: [...references, ...linked] };
  }
  if (type === "command_execution") {
    const text = asText(value.input);
    const created = CREATES_BY_COMMAND.test(text) ? textReferences(asText(value.output)) : [];
    return { source: "command", text, references: [...commandReferences(text), ...created] };
  }
  const toolName = asText(value.toolName);
  const input = type === "subagent" ? value.prompt : value.input;
  const created = CREATES_BY_TOOL.test(toolName)
    ? textReferences(JSON.stringify(value.output) ?? "")
    : [];
  const text = `${toolName} ${toolInputText(input)}`.trim();
  return { source: "tool", text, references: [...toolReferences(input), ...created] };
}

/** Reads every queued row into the index, one batch per transaction. */
export const drainReferenceIndex = Effect.fn("ReferenceIndex.drain")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const batch = sql.withTransaction(
    Effect.gen(function* () {
      const pending = yield* sql<{ readonly kind: string; readonly id: string }>`
        SELECT kind, item_id AS id FROM fork_reference_pending LIMIT ${DRAIN_BATCH}
      `;
      for (const { kind, id } of pending) {
        const [row] = yield* kind === "message"
          ? sql<{ threadId: string; type: string; payload: string; searchText: string | null }>`
              SELECT thread_id AS "threadId", role AS type, payload_json AS payload,
                search_text AS "searchText"
              FROM orchestration_v2_projection_messages WHERE message_id = ${id}
            `
          : sql<{ threadId: string; type: string; payload: string; searchText: string | null }>`
              SELECT thread_id AS "threadId", type, payload_json AS payload, NULL AS "searchText"
              FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ${id}
            `;
        yield* sql`DELETE FROM fork_thread_references WHERE item_id = ${id}`;
        if (row !== undefined) {
          const { source, references } = readRow(row.type, row.payload, row.searchText);
          for (const { repo, number } of references) {
            yield* sql`
              INSERT OR IGNORE INTO fork_thread_references
              VALUES (${repo}, ${number}, ${id}, ${row.threadId}, ${source})
            `;
          }
        }
        yield* sql`
          DELETE FROM fork_reference_pending WHERE kind = ${kind} AND item_id = ${id}
        `;
      }
      return pending.length;
    }),
  );
  while ((yield* batch) === DRAIN_BATCH) yield* Effect.yieldNow;
});

export interface ReferenceHit {
  readonly itemId: string;
  readonly threadId: string;
  readonly projectId: string;
  readonly source: Source;
  readonly createdAt: string | null;
  /** The folder of the thread's project, for a command that names no repository. */
  readonly workspaceRoot: string;
  readonly repo: string;
}

/** The newest places that name the query's item or repository, in threads search shows. */
export const referenceHitsQuery = (
  sql: SqlClient.SqlClient,
  {
    query,
    projectIds,
    excludedThreadIds,
  }: {
    readonly query: ReferenceQuery;
    readonly projectIds: string | null;
    readonly excludedThreadIds: string;
  },
) => {
  const number = query.number === null ? sql`` : sql`AND refs.number = ${query.number}`;
  return sql<ReferenceHit>`
    SELECT refs.item_id AS "itemId", refs.thread_id AS "threadId",
      threads.project_id AS "projectId", refs.source AS source, refs.repo AS repo,
      projects.workspace_root AS "workspaceRoot",
      COALESCE(messages.created_at, items.updated_at) AS "createdAt"
    FROM (
      SELECT * FROM fork_thread_references AS refs WHERE refs.repo = ${query.repo} ${number}
      UNION ALL
      SELECT * FROM fork_thread_references AS refs WHERE refs.repo = '' ${number}
    ) AS refs
    CROSS JOIN orchestration_v2_projection_threads AS threads
      ON threads.thread_id = refs.thread_id
    CROSS JOIN projection_projects AS projects ON projects.project_id = threads.project_id
    LEFT JOIN orchestration_v2_projection_messages AS messages
      ON messages.message_id = refs.item_id
    LEFT JOIN orchestration_v2_projection_turn_items AS items
      ON items.turn_item_id = refs.item_id
    WHERE ${searchableThreadCondition(sql, "threads")}
      AND projects.deleted_at IS NULL
      AND (${projectIds} IS NULL
        OR threads.project_id IN (SELECT value FROM json_each(${projectIds})))
      AND threads.thread_id NOT IN (SELECT value FROM json_each(${excludedThreadIds}))
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runs AS runs
        WHERE runs.run_id = COALESCE(messages.run_id, items.run_id)
          AND runs.status = 'rolled_back'
      )
    ORDER BY "createdAt" DESC
    LIMIT ${HIT_LIMIT}
  `;
};

/** The text of one hit, and where it first names the query. */
export const referenceHitText = Effect.fn("ReferenceIndex.hitText")(function* (
  hit: ReferenceHit,
  query: ReferenceQuery,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* hit.source === "user" || hit.source === "assistant"
    ? sql<{ type: string; payload: string; searchText: string | null }>`
        SELECT role AS type, payload_json AS payload, search_text AS "searchText"
        FROM orchestration_v2_projection_messages WHERE message_id = ${hit.itemId}
      `
    : sql<{ type: string; payload: string; searchText: string | null }>`
        SELECT type, payload_json AS payload, NULL AS "searchText"
        FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ${hit.itemId}
      `;
  if (row === undefined) return null;
  const { text, references } = readRow(row.type, row.payload, row.searchText);
  const named = references.find(
    (reference) =>
      reference.repo === hit.repo && (query.number === null || reference.number === query.number),
  );
  return { text, offset: Math.min(named?.offset ?? 0, text.length) };
});
