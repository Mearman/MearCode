/**
 * What makes a copied database act by itself: the work a starting server resumes, the tables that
 * hold work or access belonging to the original, and the triggers kept inside rows a copy keeps.
 */
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";

// Every kind startup recovery resumes, so a copied family never starts work by itself. The record
// fails typecheck when a kind is added and not listed here.
const RECOVERY_KIND_SET = {
  "queued-runs": true,
  runtime: true,
  "restart-continuations": true,
  "unsettled-continuations": true,
  "subagent-results": true,
  "delegated-completions": true,
  "unread-steers": true,
} satisfies Record<ProjectionStore.ProjectionRecoveryKind, true>;
const RECOVERY_KINDS = Object.keys(
  RECOVERY_KIND_SET,
) as ReadonlyArray<ProjectionStore.ProjectionRecoveryKind>;

/** Tables a copy never carries, whatever else it keeps. */
export const LIVE_STATE_TABLES: ReadonlyArray<string> = [
  "scheduled_tasks",
  "orchestration_v2_effect_outbox",
  "orchestration_v2_thread_launch_workflows",
  "orchestration_command_receipts",
  "provider_session_runtime",
  "auth_sessions",
  "auth_pairing_links",
  "peer_environment_links",
];

/**
 * `tables` and every table that references one of them, however far down the chain a newer
 * migration added it: a row that points into a cleared table cannot be kept.
 */
export function withReferencingTables(
  tables: Iterable<string>,
  references: ReadonlyArray<{ readonly name: string; readonly parent: string }>,
): ReadonlySet<string> {
  const cleared = new Set(tables);
  for (let grew = true; grew;) {
    grew = false;
    for (const { name, parent } of references) {
      if (cleared.has(parent) && !cleared.has(name)) {
        cleared.add(name);
        grew = true;
      }
    }
  }
  return cleared;
}

/** Threads startup recovery would act on, or that wait for a usage limit to reset. */
export const recoverableThreadIds = Effect.fn("recoverableThreadIds")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const recovery = yield* Effect.forEach(RECOVERY_KINDS, (kind) =>
    projections.getRecoveryThreadIds(kind),
  );
  const waiting = yield* sql<{ thread_id: string }>`
    SELECT thread_id FROM orchestration_v2_projection_threads
    WHERE json_extract(payload_json, '$.limitRecovery') IS NOT NULL`;
  return [...new Set<string>([...recovery.flat(), ...waiting.map((row) => row.thread_id)])];
});

/**
 * Threads a server started on this database would resume by itself: the recoverable ones, plus
 * latest-run failures, which usage-limit recovery can resume.
 */
export const resumableThreadIds = Effect.fn("resumableThreadIds")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const failed = yield* sql<{ thread_id: string }>`
    SELECT r.thread_id FROM orchestration_v2_projection_runs r
    WHERE r.status = 'failed' AND r.ordinal = (
      SELECT MAX(latest.ordinal) FROM orchestration_v2_projection_runs latest
      WHERE latest.thread_id = r.thread_id)`;
  return [
    ...new Set<string>([...(yield* recoverableThreadIds()), ...failed.map((row) => row.thread_id)]),
  ];
});

/** Stops every pull request watch, keeping the links. */
export const removePullRequestWatches = (sql: SqlClient.SqlClient) => sql`
  UPDATE orchestration_v2_projection_threads
  SET payload_json = json_set(payload_json, '$.pullRequests', json((
    SELECT json_group_array(json_remove(link.value, '$.watch') ORDER BY link.key)
    FROM json_each(payload_json, '$.pullRequests') AS link)))
  WHERE EXISTS (
    SELECT 1 FROM json_each(payload_json, '$.pullRequests') AS link
    WHERE json_extract(link.value, '$.watch') IS NOT NULL)`;

/** Copied threads keep their project's real path, where a settle script would run. */
export const removeSettleScripts = (sql: SqlClient.SqlClient) => sql`
  UPDATE projection_projects
  SET scripts_json = (
    SELECT json_group_array(json_remove(script.value, '$.runOnSettle') ORDER BY script.key)
    FROM json_each(scripts_json) AS script)
  WHERE EXISTS (
    SELECT 1 FROM json_each(scripts_json) AS script
    WHERE json_extract(script.value, '$.runOnSettle') IS NOT NULL)`;
