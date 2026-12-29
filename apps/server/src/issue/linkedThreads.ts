import {
  IssueLinkedThreadsResult,
  IssueOperationError,
  threadIssueKeysEqual,
  type ThreadIssueKey,
} from "@t3tools/contracts/issue";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { readListedRows } from "../orchestration-v2/ThreadRow.ts";

const decodeLinkedThreads = Schema.decodeUnknownEffect(IssueLinkedThreadsResult);

/** The threads an issue is linked to; the rows and filters `linkedThreads` uses for pull requests. */
export const listLinkedIssueThreads = Effect.fn("listLinkedIssueThreads")(
  function* (key: ThreadIssueKey) {
    const sql = yield* SqlClient.SqlClient;
    const trimmedKey = key.key.trim();
    const hasNonAscii = /[^\x00-\x7f]/.test(trimmedKey);
    // The CASE stops SQLite hoisting the side-chat check out of the link loop,
    // where it would re-parse every thread's payload, not just matching ones.
    const rows = yield* sql<{
      thread_id: string;
      project_id: unknown;
      title: unknown;
      archivedAt: unknown;
      settled: number;
      tracker: ThreadIssueKey["tracker"];
      host: string;
      scope: string;
      key: string;
    }>`
      SELECT t.thread_id, t.project_id, t.title,
        t.archived_at AS "archivedAt",
        (json_extract(t.payload_json, '$.settledAt') IS NOT NULL
          OR json_extract(t.payload_json, '$.settledOverride') IS 'settled') AS settled,
        json_extract(link.value, '$.tracker') AS tracker,
        json_extract(link.value, '$.host') AS host,
        json_extract(link.value, '$.scope') AS scope,
        json_extract(link.value, '$.key') AS key,
        t.updated_at AS "updatedAt"
      FROM orchestration_v2_projection_threads AS t
      JOIN json_each(t.payload_json, '$.issues') AS link
      WHERE t.deleted_at IS NULL
        AND (CASE WHEN json_valid(t.payload_json)
             THEN json_type(t.payload_json, '$.issues[0]')
             END) IS NOT NULL
        -- SQLite's lower() folds ASCII only; non-ASCII keys pass through to threadIssueKeysEqual.
        AND CASE WHEN ${hasNonAscii ? 1 : 0} = 1
            OR lower(json_extract(link.value, '$.key')) = ${trimmedKey.toLowerCase()}
          THEN json_extract(t.payload_json, '$.lineage.sideChat') IS NOT 1
          ELSE 0
        END
      ORDER BY "updatedAt" DESC, t.thread_id ASC
    `.pipe(NodeSqliteClient.readOnly);
    // A thread can hold the same issue under two letter cases from before keys were canonical.
    const matching = new Map(
      rows
        .filter(
          (row) =>
            typeof row.host === "string" &&
            typeof row.scope === "string" &&
            typeof row.key === "string" &&
            threadIssueKeysEqual(row, key),
        )
        .map((row) => [row.thread_id, row]),
    );
    const listed = yield* readListedRows(sql, [...matching.values()]);
    const threads = listed.map(({ row, id, projectId, title }) => ({
      id,
      projectId,
      title,
      archivedAt: typeof row.archivedAt === "string" ? row.archivedAt : null,
      settled: row.settled === 1,
    }));
    return yield* decodeLinkedThreads({ threads });
  },
  Effect.mapError(
    (cause) =>
      new IssueOperationError({
        operation: "linkedThreads",
        detail: "Could not load linked threads.",
        cause,
      }),
  ),
);
