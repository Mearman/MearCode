import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

/**
 * Remembers for good every server run that `orchestration_v2_projection_metadata` lists, where
 * upstream drops the oldest. Call it in the transaction that adds a run, so that no cursor names a
 * run missing here. It takes them all, because an upstream build that opened this database adds
 * runs without recording them.
 */
export const rememberEventLogRuns = (sql: SqlClient.SqlClient, prefix: string) => sql`
  INSERT INTO fork_event_log_runs (event_log_id)
  SELECT substr(projection_name, ${prefix.length + 1})
  FROM orchestration_v2_projection_metadata
  WHERE projection_name LIKE ${`${prefix}%`}
  ON CONFLICT DO NOTHING
`;

export const isEventLogRunRemembered = (sql: SqlClient.SqlClient, eventLogId: string) =>
  sql`SELECT 1 FROM fork_event_log_runs WHERE event_log_id = ${eventLogId}`.pipe(
    Effect.map((rows) => rows.length > 0),
  );
