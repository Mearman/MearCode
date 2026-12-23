/**
 * Turns a private copy of another home's database into one that only holds history. The copy shares
 * its thread IDs, native agent sessions, worktrees and repositories with an original that may still
 * be running, so everything that could act on those is closed or dropped, and the threads are marked.
 */
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import {
  recoverableThreadIds,
  removePullRequestWatches,
  removeSettleScripts,
  withReferencingTables,
} from "../persistence/databaseLiveState.ts";
import type { SourcePaths } from "./sourcePaths.ts";

/**
 * The tables an import carries. Any other table is emptied, so one that a later migration adds
 * stays behind until someone decides here that its rows cannot act for the original.
 */
export const CARRIED_TABLES: ReadonlySet<string> = new Set([
  "effect_sql_migrations",
  "cluster_migrations",
  "home_import_native_sessions",
  "orchestration_events",
  "orchestration_v2_events",
  "projection_projects",
  "projection_threads",
  "projection_thread_messages",
  "projection_thread_pull_requests",
  "orchestration_v2_legacy_imports",
  "orchestration_v2_projection_threads",
  "orchestration_v2_projection_runs",
  "orchestration_v2_projection_run_attempts",
  "orchestration_v2_projection_nodes",
  "orchestration_v2_projection_provider_sessions",
  "orchestration_v2_projection_provider_session_bindings",
  "orchestration_v2_projection_provider_threads",
  "orchestration_v2_projection_provider_turns",
  "orchestration_v2_projection_runtime_requests",
  "orchestration_v2_projection_messages",
  "orchestration_v2_projection_plans",
  "orchestration_v2_projection_turn_items",
  "orchestration_v2_projection_checkpoint_scopes",
  "orchestration_v2_projection_checkpoints",
  "orchestration_v2_projection_context_handoffs",
  "orchestration_v2_projection_context_transfers",
  "orchestration_v2_projection_subagents",
  "orchestration_v2_projection_metadata",
  "orchestration_v2_projection_turn_item_counts",
  "orchestration_v2_projection_thread_item_counts",
  "orchestration_v2_projection_turn_item_ordinal_buckets",
  "orchestration_v2_turn_item_positions",
  "mcp_app_model_context",
  "pull_request_files_viewed",
  "pull_request_review_guides",
  "issue_tracker_bindings",
  "issue_tracker_accounts",
  "agent_feedback",
  "home_widgets",
]);

const NOT_CARRIED_REASON = "The thread was imported, and its work stayed with the original.";

export class ImportedDatabaseStillLiveError extends Schema.TaggedError<ImportedDatabaseStillLiveError>()(
  "ImportedDatabaseStillLiveError",
  { reason: Schema.String },
) {
  override get message(): string {
    return `The copied database could not be made safe to open: ${this.reason}. Nothing was imported.`;
  }
}

export interface DetachedDatabaseReport {
  readonly projects: number;
  readonly threads: number;
  readonly messages: number;
  readonly deletedThreads: number;
  readonly closedRuns: number;
  readonly queuedMessages: number;
  readonly worktrees: number;
  readonly pullRequestWatches: number;
  readonly guestShares: number;
  readonly scheduledTasks: number;
  readonly workflowRuns: number;
  readonly linkedEnvironments: number;
  readonly unreadableRows: number;
  readonly detachedProjects: ReadonlyArray<{ readonly title: string; readonly from: string }>;
}

interface TableRow {
  readonly name: string;
  readonly sql: string | null;
}

const isRelated = (virtual: ReadonlyArray<string>) => (name: string) =>
  virtual.some((table) => name === table || name.startsWith(`${table}_`));

/** Ordinary tables. SQLite and FTS5 keep their own tables, which follow the rows they index. */
export const listDataTables = Effect.fn("homeImport.listDataTables")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<TableRow>`
    SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`;
  const isSearchTable = isRelated(
    tables
      .filter(({ sql: ddl }) => /^CREATE VIRTUAL TABLE/i.test(ddl ?? ""))
      .map(({ name }) => name),
  );
  return tables.map(({ name }) => name).filter((name) => !isSearchTable(name));
});

const count = <E, R>(query: Effect.Effect<ReadonlyArray<{ n: number }>, E, R>) =>
  Effect.map(query, (rows) => Number(rows[0]?.n ?? 0));

const clearOtherTables = Effect.fn("homeImport.clearOtherTables")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* listDataTables();
  const references = yield* sql<{ name: string; parent: string }>`
    SELECT m.name, f."table" AS parent FROM sqlite_master m, pragma_foreign_key_list(m.name) f
    WHERE m.type = 'table'`;
  const cleared = withReferencingTables(
    tables.filter((name) => !CARRIED_TABLES.has(name)),
    references,
  );
  for (const name of cleared) yield* sql`DELETE FROM ${sql(name)}`;
});

/**
 * Removes deleted threads with everything they own, except the ones a live thread still shows:
 * a fork reads its source's history, and a subagent its parent's, after either is deleted.
 */
const purgeDeletedThreads = Effect.fn("homeImport.purgeDeletedThreads")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threads = "orchestration_v2_projection_threads";
  const before = yield* count(sql<{ n: number }>`SELECT COUNT(*) AS n FROM ${sql(threads)}`);
  yield* sql`CREATE TEMP TABLE imported_threads (thread_id TEXT PRIMARY KEY)`;
  yield* sql`
    INSERT INTO imported_threads
    WITH RECURSIVE kept(thread_id) AS (
      SELECT thread_id FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL AND json_valid(payload_json)
        AND json_extract(payload_json, '$.deletedAt') IS NULL
      UNION
      SELECT related.value FROM kept
      JOIN orchestration_v2_projection_threads thread ON thread.thread_id = kept.thread_id
      CROSS JOIN json_each(json_array(
        json_extract(thread.payload_json, '$.forkedFrom.threadId'),
        json_extract(thread.payload_json, '$.lineage.parentThreadId'),
        json_extract(thread.payload_json, '$.lineage.rootThreadId')
      )) AS related
      WHERE related.value IS NOT NULL AND json_valid(thread.payload_json)
    )
    SELECT kept.thread_id FROM kept
    JOIN orchestration_v2_projection_threads thread ON thread.thread_id = kept.thread_id
    WHERE json_valid(thread.payload_json)`;
  const kept = sql`SELECT thread_id FROM imported_threads`;
  // A session can serve several threads, so one that a kept thread is bound to stays.
  yield* sql`DELETE FROM orchestration_v2_projection_provider_sessions
    WHERE COALESCE(thread_id, '') NOT IN (${kept})
      AND provider_session_id NOT IN (
        SELECT provider_session_id FROM orchestration_v2_projection_provider_session_bindings
        WHERE thread_id IN (${kept}))`;
  yield* sql`DELETE FROM orchestration_v2_projection_context_transfers
    WHERE source_thread_id NOT IN (${kept}) OR target_thread_id NOT IN (${kept})`;
  // V1 rows go too: a V1 thread without a V2 one is imported again on the next start.
  const owned = yield* sql<{ name: string }>`
    SELECT m.name FROM sqlite_master m, pragma_table_info(m.name) c
    WHERE m.type = 'table' AND c.name = 'thread_id'
      AND m.name <> 'orchestration_v2_projection_provider_sessions'`;
  for (const { name } of owned) {
    yield* sql`DELETE FROM ${sql(name)}
      WHERE thread_id IS NOT NULL AND thread_id NOT IN (${kept})`;
  }
  yield* sql`DELETE FROM orchestration_events
    WHERE aggregate_kind = 'thread' AND stream_id NOT IN (${kept})`;
  yield* sql`DELETE FROM projection_projects
    WHERE deleted_at IS NOT NULL
      AND project_id NOT IN (SELECT project_id FROM orchestration_v2_projection_threads)`;
  return before - (yield* count(sql<{ n: number }>`SELECT COUNT(*) AS n FROM ${sql(threads)}`));
});

/** Ends every record a server would still wait on, resume or answer. */
const closeOpenWork = Effect.fn("homeImport.closeOpenWork")(function* (now: string) {
  const sql = yield* SqlClient.SqlClient;
  const ended = sql`'completed', 'interrupted', 'failed', 'cancelled'`;
  let unreadableRows = 0;
  // An open row that is not JSON cannot be closed. Leaving its status open would revive it.
  for (const [table, open] of [
    ["runs", sql`status NOT IN (${ended}, 'rolled_back')`],
    ["run_attempts", sql`status NOT IN (${ended}, 'superseded')`],
    ["nodes", sql`status NOT IN (${ended}, 'idle', 'rolled_back')`],
    ["provider_turns", sql`status NOT IN (${ended})`],
    ["turn_items", sql`status NOT IN (${ended}, 'idle')`],
    ["runtime_requests", sql`status = 'pending'`],
    ["messages", sql`streaming <> 0`],
    ["subagents", sql`TRUE`],
    ["provider_sessions", sql`TRUE`],
    ["provider_threads", sql`TRUE`],
  ] as const) {
    const rows = yield* sql<{ n: number }>`
      DELETE FROM ${sql(`orchestration_v2_projection_${table}`)}
      WHERE NOT json_valid(payload_json) AND ${open} RETURNING 1 AS n`;
    unreadableRows += rows.length;
  }

  const runs = yield* sql<{ queued: number }>`
    UPDATE orchestration_v2_projection_runs
    SET status = 'cancelled', completed_at = COALESCE(completed_at, ${now}),
      payload_json = json_set(
        json_remove(payload_json, '$.queueHeld', '$.steerWhenReadyRunId'),
        '$.status', 'cancelled', '$.queuePosition', NULL,
        '$.completedAt', COALESCE(json_extract(payload_json, '$.completedAt'), ${now}))
    WHERE status NOT IN (${ended}, 'rolled_back')
    RETURNING json_extract(payload_json, '$.startedAt') IS NULL AS queued`;
  // A run that failed before its worktree existed would still offer to make one.
  yield* sql`
    UPDATE orchestration_v2_projection_runs
    SET payload_json = json_remove(payload_json, '$.workspacePreparation')
    WHERE json_valid(payload_json) AND json_type(payload_json, '$.workspacePreparation') IS NOT NULL`;
  yield* sql`
    UPDATE orchestration_v2_projection_runs
    SET payload_json = json_set(payload_json,
      '$.delegatedCompletion.disposition', 'disposed', '$.delegatedCompletion.delivery', NULL)
    WHERE json_valid(payload_json) AND json_type(payload_json, '$.delegatedCompletion') = 'object'`;
  yield* sql`
    UPDATE orchestration_v2_projection_run_attempts
    SET status = 'cancelled', payload_json = json_set(payload_json, '$.status', 'cancelled',
      '$.completedAt', COALESCE(json_extract(payload_json, '$.completedAt'), ${now}))
    WHERE status NOT IN (${ended}, 'superseded')`;
  yield* sql`
    UPDATE orchestration_v2_projection_nodes
    SET status = 'cancelled', completed_at = COALESCE(completed_at, ${now}),
      payload_json = json_set(payload_json, '$.status', 'cancelled',
        '$.completedAt', COALESCE(json_extract(payload_json, '$.completedAt'), ${now}))
    WHERE status NOT IN (${ended}, 'idle', 'rolled_back')`;
  yield* sql`
    UPDATE orchestration_v2_projection_provider_turns
    SET status = 'cancelled', completed_at = COALESCE(completed_at, ${now}),
      payload_json = json_set(payload_json, '$.status', 'cancelled',
        '$.completedAt', COALESCE(json_extract(payload_json, '$.completedAt'), ${now}))
    WHERE status NOT IN (${ended})`;
  yield* sql`
    UPDATE orchestration_v2_projection_runtime_requests
    SET status = 'cancelled', resolved_at = ${now},
      payload_json = json_set(payload_json, '$.status', 'cancelled', '$.resolvedAt', ${now},
        '$.responseCapability',
        json_object('type', 'not_resumable', 'reason', ${NOT_CARRIED_REASON}))
    WHERE status = 'pending'`;
  yield* sql`
    UPDATE orchestration_v2_projection_messages
    SET streaming = 0, payload_json = json_set(payload_json, '$.streaming', json('false'))
    WHERE streaming <> 0`;
  yield* sql`
    UPDATE orchestration_v2_projection_turn_items
    SET status = 'cancelled',
      payload_json = json_replace(
        json_set(payload_json, '$.status', 'cancelled',
          '$.completedAt', COALESCE(json_extract(payload_json, '$.completedAt'), ${now})),
        '$.streaming', json('false'))
    WHERE status NOT IN (${ended}, 'idle')`;
  // A card can stay answerable after its item ends, and answering one reaches another machine.
  for (const [type, field] of [
    ["secret_request", "$.secretStatus"],
    ["link_request", "$.linkStatus"],
    ["handoff_request", "$.handoffStatus"],
    ["feedback_request", "$.feedbackStatus"],
  ] as const) {
    yield* sql`
      UPDATE orchestration_v2_projection_turn_items
      SET payload_json = json_set(payload_json, ${field}, 'cancelled')
      WHERE type = ${type} AND json_valid(payload_json)
        AND json_extract(payload_json, ${field}) = 'pending'`;
  }
  yield* sql`
    UPDATE orchestration_v2_projection_turn_items
    SET payload_json = json_remove(payload_json, '$.remoteChild')
    WHERE type = 'subagent' AND json_valid(payload_json)
      AND json_type(payload_json, '$.remoteChild') IS NOT NULL`;

  yield* sql`
    UPDATE orchestration_v2_projection_subagents
    SET status = 'cancelled', completed_at = COALESCE(completed_at, ${now}),
      payload_json = json_set(payload_json, '$.status', 'cancelled',
        '$.completedAt', COALESCE(json_extract(payload_json, '$.completedAt'), ${now}))
    WHERE status NOT IN (${ended}, 'idle')`;
  yield* sql`
    UPDATE orchestration_v2_projection_subagents
    SET completion_delivery_state = CASE WHEN completion_delivery_state IN ('pending', 'claimed')
        THEN 'disposed' ELSE completion_delivery_state END,
      payload_json = json_set(
        json_remove(payload_json, '$.remoteChild', '$.parked'), '$.nativeTaskRef', NULL)`;
  yield* sql`
    UPDATE orchestration_v2_projection_subagents
    SET payload_json = json_set(payload_json, '$.completionDelivery.state', 'disposed')
    WHERE json_extract(payload_json, '$.completionDelivery.state') IN ('pending', 'claimed')`;
  // Without a result, a finished task is still owed to its parent, which delivery would wake.
  yield* sql`
    UPDATE orchestration_v2_projection_subagents
    SET payload_json = json_set(payload_json, '$.result', ${NOT_CARRIED_REASON})
    WHERE origin = 'app_owned' AND json_extract(payload_json, '$.result') IS NULL`;
  yield* sql`
    UPDATE orchestration_v2_projection_subagents
    SET payload_json = json_set(payload_json, '$.workflow.agents', json((
      SELECT json_group_array(json(CASE
        WHEN json_extract(agent.value, '$.state') IN ('queued', 'running')
        THEN json_set(agent.value, '$.state', 'failed', '$.stopped', json('true'))
        ELSE agent.value END) ORDER BY agent.key)
      FROM json_each(payload_json, '$.workflow.agents') AS agent)))
    WHERE json_array_length(payload_json, '$.workflow.agents') > 0`;
  return { runs, unreadableRows };
});

/**
 * Keeps which native agent sessions the original holds, so importing sessions from a provider's own
 * transcripts skips them after the references are gone, and after an imported thread is purged.
 */
const recordNativeSessions = Effect.fn("homeImport.recordNativeSessions")(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Made here and not by a migration: upstream numbers those, and only an import needs the table.
  yield* sql`
    CREATE TABLE IF NOT EXISTS home_import_native_sessions (
      driver TEXT NOT NULL, native_id TEXT NOT NULL, PRIMARY KEY (driver, native_id))`;
  yield* sql`
    INSERT OR IGNORE INTO home_import_native_sessions (driver, native_id)
    SELECT driver, json_extract(payload_json, '$.nativeThreadRef.nativeId')
    FROM orchestration_v2_projection_provider_threads
    WHERE CASE
      WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.nativeThreadRef.nativeId')
    END IS NOT NULL`;
});

/** Forgets every native agent session, so nothing here can resume or fork one the original uses. */
const forgetNativeSessions = Effect.fn("homeImport.forgetNativeSessions")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE orchestration_v2_projection_provider_sessions
    SET status = CASE status WHEN 'error' THEN 'error' ELSE 'stopped' END,
      payload_json = json_set(json_remove(payload_json, '$.startupPhase'),
        '$.status', CASE status WHEN 'error' THEN 'error' ELSE 'stopped' END,
        '$.extensionStatuses', json('[]'))`;
  yield* sql`
    UPDATE orchestration_v2_projection_provider_threads
    SET status = CASE status WHEN 'active' THEN 'idle' ELSE status END,
      payload_json = json_set(payload_json,
        '$.status', CASE status WHEN 'active' THEN 'idle' ELSE status END,
        '$.nativeThreadRef', NULL, '$.nativeConversationHeadRef', NULL, '$.nativeMetadata', NULL,
        '$.goal', NULL, '$.pendingBackgroundTasks', json('[]'))`;
  yield* sql`
    UPDATE orchestration_v2_projection_provider_turns
    SET payload_json = json_set(json_remove(payload_json, '$.nativeThreadRef'),
      '$.nativeTurnRef', NULL)
    WHERE json_valid(payload_json)`;
  yield* sql`
    UPDATE orchestration_v2_projection_run_attempts
    SET payload_json = json_remove(payload_json, '$.nativeThreadId')
    WHERE json_valid(payload_json) AND json_type(payload_json, '$.nativeThreadId') IS NOT NULL`;
  yield* sql`
    UPDATE orchestration_v2_projection_context_transfers
    SET payload_json = json_set(payload_json,
      '$.resolution.providerThreadRef.nativeId', NULL,
      '$.resolution.providerThreadRef.strength', 'none')
    WHERE json_valid(payload_json)
      AND json_type(payload_json, '$.resolution.providerThreadRef') = 'object'`;
  yield* sql`
    UPDATE orchestration_v2_projection_context_transfers
    SET payload_json = json_remove(payload_json,
      '$.sourcePoint.providerThreadRef', '$.sourcePoint.providerTurnRef',
      '$.basePoint.providerThreadRef', '$.basePoint.providerTurnRef')
    WHERE json_valid(payload_json)`;
});

const markThreads = Effect.fn("homeImport.markThreads")(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A branch belongs to the worktree it was checked out in, never to the project's own checkout.
  yield* sql`
    UPDATE orchestration_v2_projection_threads
    SET payload_json = json_set(
      json_remove(payload_json, '$.handoff', '$.movedSubagentBranches', '$.rollbackRequestId'),
      '$.branch', CASE WHEN json_extract(payload_json, '$.worktreePath') IS NULL
        THEN json_extract(payload_json, '$.branch') END,
      '$.worktreePath', NULL,
      '$.limitRecovery', NULL,
      '$.guestShare', NULL,
      '$.titleRegeneration', NULL,
      '$.importedCopy', json('true'))`;
  yield* sql`
    UPDATE projection_threads
    SET branch = CASE WHEN worktree_path IS NULL THEN branch END, worktree_path = NULL,
      title_regeneration_request_id = NULL, title_regeneration_started_at = NULL`;
});

const JsonRecords = Schema.fromJsonString(
  Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
);
const decodeEntries = Schema.decodeUnknownEffect(JsonRecords);
const encodeEntries = Schema.encodeEffect(JsonRecords);

const mentions = (value: unknown, source: SourcePaths) =>
  typeof value === "string" && source.mentionsHome(value);

const detachProjects = Effect.fn("homeImport.detachProjects")(function* (
  source: SourcePaths,
  sourceWorktrees: ReadonlySet<string>,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* removeSettleScripts(sql);
  yield* sql`UPDATE projection_projects SET auto_pull = 0`;
  const projects = yield* sql<{
    project_id: string;
    title: string;
    workspace_root: string;
    scripts_json: string;
    tracked_folders_json: string;
    favicon_path: string | null;
  }>`
    SELECT project_id, title, workspace_root, scripts_json, tracked_folders_json, favicon_path
    FROM projection_projects`;
  const detached: Array<{ readonly title: string; readonly from: string }> = [];
  for (const project of projects) {
    const root = project.workspace_root;
    // A folder set aside for worktrees can hold ordinary projects beside them.
    const belongsToSource =
      source.insideHome(root) || (source.inside(root) && sourceWorktrees.has(root));
    if (belongsToSource) detached.push({ title: project.title, from: root });
    const scripts = yield* decodeEntries(project.scripts_json);
    const folders = yield* decodeEntries(project.tracked_folders_json);
    yield* sql`
      UPDATE projection_projects
      SET workspace_root = ${belongsToSource ? source.detach(root) : root},
        scripts_json = ${yield* encodeEntries(
          scripts.filter(
            (script) => !Object.values(script).some((value) => mentions(value, source)),
          ),
        )},
        tracked_folders_json = ${yield* encodeEntries(
          folders.filter((folder) => !mentions(folder.path, source)),
        )},
        favicon_path = ${project.favicon_path !== null && mentions(project.favicon_path, source) ? null : project.favicon_path}
      WHERE project_id = ${project.project_id}`;
  }
  return detached;
});

/**
 * Checkpoints are read through a scope's folder. The project's own checkout shares a worktree's
 * refs, so diffs still show from there without going into a folder the original owns.
 */
const detachCheckpoints = Effect.fn("homeImport.detachCheckpoints")(function* (
  source: SourcePaths,
) {
  const sql = yield* SqlClient.SqlClient;
  const folders = yield* sql<{
    cwd: string;
    repository_path: string | null;
    project_id: string;
    workspace_root: string | null;
  }>`
    SELECT DISTINCT json_extract(scope.payload_json, '$.cwd') AS cwd,
      json_extract(scope.payload_json, '$.repositoryPath') AS repository_path,
      thread.project_id, project.workspace_root
    FROM orchestration_v2_projection_checkpoint_scopes scope
    JOIN orchestration_v2_projection_threads thread ON thread.thread_id = scope.thread_id
    LEFT JOIN projection_projects project ON project.project_id = thread.project_id
    WHERE json_valid(scope.payload_json) AND json_extract(scope.payload_json, '$.cwd') IS NOT NULL`;
  for (const folder of folders) {
    const repository =
      folder.repository_path === null || !source.inside(folder.repository_path)
        ? folder.repository_path
        : source.detach(folder.repository_path);
    const cwd = source.inside(folder.cwd)
      ? (repository ?? folder.workspace_root ?? source.detach(folder.cwd))
      : folder.cwd;
    if (cwd === folder.cwd && repository === folder.repository_path) continue;
    yield* sql`
      UPDATE orchestration_v2_projection_checkpoint_scopes
      SET payload_json = json_replace(payload_json,
        '$.cwd', ${cwd}, '$.repositoryPath', ${repository})
      WHERE json_valid(payload_json) AND json_extract(payload_json, '$.cwd') = ${folder.cwd}
        AND json_extract(payload_json, '$.repositoryPath') IS ${folder.repository_path}
        AND thread_id IN (
          SELECT thread_id FROM orchestration_v2_projection_threads
          WHERE project_id = ${folder.project_id})`;
  }
  const sessions = yield* sql<{ cwd: string }>`
    SELECT DISTINCT json_extract(payload_json, '$.cwd') AS cwd
    FROM orchestration_v2_projection_provider_sessions
    WHERE json_extract(payload_json, '$.cwd') IS NOT NULL`;
  for (const { cwd } of sessions) {
    if (!source.inside(cwd)) continue;
    yield* sql`
      UPDATE orchestration_v2_projection_provider_sessions
      SET payload_json = json_set(payload_json, '$.cwd', ${source.detach(cwd)})
      WHERE json_extract(payload_json, '$.cwd') = ${cwd}`;
  }
});

/** Records a child's result as already delivered, so that recovery owes its parent nothing. */
const settleSubagentResults = Effect.fn("homeImport.settleSubagentResults")(function* (
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  for (const childId of yield* projections.getRecoveryThreadIds("subagent-results")) {
    yield* sql`
      INSERT INTO orchestration_v2_projection_context_transfers
        (context_transfer_id, source_thread_id, target_thread_id, target_run_id, type, status,
          updated_at, payload_json)
      SELECT 'context-transfer:import:' || child.thread_id, child.thread_id,
        json_extract(child.payload_json, '$.lineage.parentThreadId'), NULL,
        'subagent_result', 'consumed', ${now},
        json_object(
          'id', 'context-transfer:import:' || child.thread_id,
          'type', 'subagent_result',
          'sourceThreadId', child.thread_id,
          'targetThreadId', json_extract(child.payload_json, '$.lineage.parentThreadId'),
          'sourcePoint', json_object('threadId', child.thread_id),
          'basePoint', NULL, 'sourceProviderInstanceId', NULL, 'targetProviderInstanceId', NULL,
          'targetRunId', NULL, 'status', 'consumed', 'resolution', NULL, 'createdBy', 'system',
          'error', NULL, 'createdAt', ${now}, 'updatedAt', ${now}, 'consumedAt', ${now})
      FROM orchestration_v2_projection_threads child WHERE child.thread_id = ${childId}`;
  }
});

/** Fails unless a server could open this database without doing anything for the original. */
const assertNothingLive = Effect.fn("homeImport.assertNothingLive")(function* (
  unreadableBefore: ReadonlySet<string>,
) {
  const sql = yield* SqlClient.SqlClient;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const fail = (reason: string) => new ImportedDatabaseStillLiveError({ reason });
  const recoverable = yield* recoverableThreadIds();
  if (recoverable.length > 0) {
    return yield* fail(`${recoverable.length} threads would still resume`);
  }
  const unmarked = yield* count(sql<{ n: number }>`
    SELECT COUNT(*) AS n FROM orchestration_v2_projection_threads
    WHERE json_extract(payload_json, '$.importedCopy') IS NOT 1
      OR json_extract(payload_json, '$.worktreePath') IS NOT NULL
      OR json_type(payload_json, '$.handoff') IS NOT NULL
      OR json_extract(payload_json, '$.guestShare') IS NOT NULL`);
  if (unmarked > 0) return yield* fail(`${unmarked} threads still hold live state`);
  const native = yield* count(sql<{ n: number }>`
    SELECT COUNT(*) AS n FROM orchestration_v2_projection_provider_threads
    WHERE json_extract(payload_json, '$.nativeThreadRef') IS NOT NULL`);
  if (native > 0) return yield* fail(`${native} agent sessions could still be resumed`);
  for (const name of yield* listDataTables()) {
    if (CARRIED_TABLES.has(name)) continue;
    if ((yield* sql`SELECT 1 FROM ${sql(name)} LIMIT 1`).length > 0) {
      return yield* fail(`table ${name} was not emptied`);
    }
  }
  const broken = (yield* projections.getUnreadableThreadIds()).filter(
    (threadId) => !unreadableBefore.has(threadId),
  );
  if (broken.length > 0) return yield* fail(`${broken.length} threads can no longer be read`);
});

/**
 * Closes the migrated copy open on this connection. Needs `ProjectionStoreV2` over the same
 * connection. Fails, changing nothing, unless the result passes every check above.
 */
export const detachImportedDatabase = Effect.fn("homeImport.detachImportedDatabase")(function* (
  source: SourcePaths,
) {
  const sql = yield* SqlClient.SqlClient;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const now = DateTime.formatIso(yield* DateTime.now);
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const rowsIn = (table: string) =>
        count(sql<{ n: number }>`SELECT COUNT(*) AS n FROM ${sql(table)}`);
      const scheduledTasks = yield* rowsIn("scheduled_tasks");
      const workflowRuns = yield* rowsIn("workflow_runs");
      const linkedEnvironments = yield* rowsIn("peer_environment_links");
      yield* recordNativeSessions();
      yield* clearOtherTables();
      const deletedThreads = yield* purgeDeletedThreads();
      const unreadableBefore = new Set<string>(yield* projections.getUnreadableThreadIds());

      const [threads] = yield* sql<{ worktrees: number; guests: number; watches: number }>`
        SELECT
          COALESCE(SUM(json_extract(payload_json, '$.worktreePath') IS NOT NULL), 0) AS worktrees,
          COALESCE(SUM(json_extract(payload_json, '$.guestShare') IS NOT NULL), 0) AS guests,
          COALESCE(SUM((SELECT COUNT(*) FROM json_each(payload_json, '$.pullRequests') AS link
            WHERE json_extract(link.value, '$.watch') IS NOT NULL)), 0) AS watches
        FROM orchestration_v2_projection_threads`;
      const worktrees = yield* sql<{ path: string }>`
        SELECT json_extract(payload_json, '$.worktreePath') AS path
        FROM orchestration_v2_projection_threads
        WHERE json_extract(payload_json, '$.worktreePath') IS NOT NULL
        UNION SELECT worktree_path FROM projection_threads WHERE worktree_path IS NOT NULL`;

      const { runs, unreadableRows } = yield* closeOpenWork(now);
      yield* forgetNativeSessions();
      yield* removePullRequestWatches(sql);
      yield* markThreads();
      const detachedProjects = yield* detachProjects(
        source,
        new Set(worktrees.map(({ path }) => path)),
      );
      yield* detachCheckpoints(source);
      yield* settleSubagentResults(now);
      yield* assertNothingLive(unreadableBefore);

      return {
        projects: yield* rowsIn("projection_projects"),
        threads: yield* rowsIn("orchestration_v2_projection_threads"),
        messages: yield* rowsIn("orchestration_v2_projection_messages"),
        deletedThreads,
        closedRuns: runs.filter(({ queued }) => Number(queued) === 0).length,
        queuedMessages: runs.filter(({ queued }) => Number(queued) !== 0).length,
        worktrees: Number(threads?.worktrees ?? 0),
        pullRequestWatches: Number(threads?.watches ?? 0),
        guestShares: Number(threads?.guests ?? 0),
        scheduledTasks,
        workflowRuns,
        linkedEnvironments,
        unreadableRows,
        detachedProjects,
      } satisfies DetachedDatabaseReport;
    }),
  );
});
