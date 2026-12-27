import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2RefusalReason,
  OrchestrationV2SeenThread,
  OrchestrationV2StoredEvent,
  OrchestrationV2ThreadSendState,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

/** Ids of the commands that last changed a thread's modes and last stopped it. */
export type ThreadChanges = Omit<OrchestrationV2ThreadSendState, "held">;

interface ThreadChangesRow {
  readonly thread_id: string;
  readonly runtime_mode_command_id: string | null;
  readonly interaction_mode_command_id: string | null;
  readonly stop_command_id: string | null;
}

const changesOf = (row: ThreadChangesRow): ThreadChanges => ({
  ...(row.runtime_mode_command_id === null
    ? {}
    : { runtimeModeCommandId: CommandId.make(row.runtime_mode_command_id) }),
  ...(row.interaction_mode_command_id === null
    ? {}
    : { interactionModeCommandId: CommandId.make(row.interaction_mode_command_id) }),
  ...(row.stop_command_id === null ? {} : { stopCommandId: CommandId.make(row.stop_command_id) }),
});

// Snapshot and commit spans already cover these reads and writes.
export const readThreadChanges = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  threadIds: ReadonlyArray<ThreadId>,
) {
  if (threadIds.length === 0) return new Map<ThreadId, ThreadChanges>();
  const rows = yield* sql<ThreadChangesRow>`
    SELECT thread_id, runtime_mode_command_id, interaction_mode_command_id, stop_command_id
    FROM fork_thread_changes
    WHERE ${sql.in("thread_id", threadIds)}
  `;
  return new Map(rows.map((row) => [ThreadId.make(row.thread_id), changesOf(row)]));
});

/**
 * Records whose events change a thread's modes. Runs before they are projected, in the same
 * transaction, and compares with the stored modes, so that every writer counts: a mode command, a
 * message that carries modes, a move. A change that no command made is named by its event.
 */
export const recordModeChanges = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>,
) {
  const stored = new Map<ThreadId, { runtimeMode: string; interactionMode: string } | undefined>();
  for (const { event, commandId } of storedEvents) {
    if (!("runtimeMode" in event.payload) || !("interactionMode" in event.payload)) continue;
    const { threadId } = event;
    const { runtimeMode, interactionMode } = event.payload;
    if (!stored.has(threadId)) {
      const rows = yield* sql<{ runtimeMode: string; interactionMode: string }>`
        SELECT json_extract(payload_json, '$.runtimeMode') AS "runtimeMode",
          json_extract(payload_json, '$.interactionMode') AS "interactionMode"
        FROM orchestration_v2_projection_threads
        WHERE thread_id = ${threadId}
      `;
      stored.set(threadId, rows[0]);
    }
    const before = stored.get(threadId);
    stored.set(threadId, { runtimeMode, interactionMode });
    if (before === undefined) continue;
    const changedBy = commandId ?? event.id;
    if (before.runtimeMode !== runtimeMode) {
      yield* sql`
        INSERT INTO fork_thread_changes (thread_id, runtime_mode_command_id)
        VALUES (${threadId}, ${changedBy})
        ON CONFLICT (thread_id) DO UPDATE SET runtime_mode_command_id = excluded.runtime_mode_command_id
      `;
    }
    if (before.interactionMode !== interactionMode) {
      yield* sql`
        INSERT INTO fork_thread_changes (thread_id, interaction_mode_command_id)
        VALUES (${threadId}, ${changedBy})
        ON CONFLICT (thread_id)
        DO UPDATE SET interaction_mode_command_id = excluded.interaction_mode_command_id
      `;
    }
  }
});

/**
 * Records an accepted Stop. One that changed nothing in the thread is left out: no event would tell
 * clients its id, and they would go on sending the older one and be refused.
 */
export const recordStop = (
  sql: SqlClient.SqlClient,
  input: {
    readonly commandId: CommandId;
    readonly commandType: string;
    /** The command ends work in a person's name although its type does not say so. */
    readonly forceStop?: true;
    readonly threadId: ThreadId;
    readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
  },
) =>
  (input.commandType === "thread.stop" ||
    input.commandType === "run.interrupt" ||
    input.forceStop === true) &&
  input.storedEvents.some(({ event }) => event.threadId === input.threadId)
    ? sql`
        INSERT INTO fork_thread_changes (thread_id, stop_command_id)
        VALUES (${input.threadId}, ${input.commandId})
        ON CONFLICT (thread_id) DO UPDATE SET stop_command_id = excluded.stop_command_id
      `.pipe(Effect.asVoid)
    : Effect.void;

/**
 * Why a message or an answer written against `seen` may not act on the thread any more. Each change
 * is compared by who made it, since a mode changed and changed back looks the same. The mode itself
 * counts too: another build that opened this database changes it without recording who did.
 */
export function staleSeenReason(
  seen: OrchestrationV2SeenThread,
  current: {
    readonly thread: Pick<OrchestrationV2AppThread, "runtimeMode" | "interactionMode">;
    readonly changes: ThreadChanges;
    /** The server holds the queue for a reason of its own, not because someone stopped it. */
    readonly heldByServer: boolean;
  },
): Extract<OrchestrationV2RefusalReason, "mode-changed" | "stopped-or-held"> | undefined {
  const { thread, changes } = current;
  const own = (id: CommandId | undefined) => id !== undefined && seen.ownCommandIds.includes(id);
  if (
    (!own(changes.runtimeModeCommandId) &&
      (changes.runtimeModeCommandId !== seen.runtimeModeCommandId ||
        thread.runtimeMode !== seen.runtimeMode)) ||
    (!own(changes.interactionModeCommandId) &&
      (changes.interactionModeCommandId !== seen.interactionModeCommandId ||
        thread.interactionMode !== seen.interactionMode))
  ) {
    return "mode-changed";
  }
  return (changes.stopCommandId !== seen.stopCommandId && !own(changes.stopCommandId)) ||
    (current.heldByServer && !seen.held)
    ? "stopped-or-held"
    : undefined;
}
