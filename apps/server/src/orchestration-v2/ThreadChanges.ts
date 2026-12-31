import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2RefusalReason,
  OrchestrationV2SeenThread,
  OrchestrationV2StoredEvent,
  OrchestrationV2ThreadSendState,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

export interface ThreadChanges {
  /** Ids of the commands that last changed the thread's modes and last stopped it. */
  readonly ids: Omit<OrchestrationV2ThreadSendState, "holdCauses">;
  /** The modes those commands left. They stay here: a client compares only ids. */
  readonly runtimeMode: string | null;
  readonly interactionMode: string | null;
}

export const NO_THREAD_CHANGES: ThreadChanges = {
  ids: {},
  runtimeMode: null,
  interactionMode: null,
};

interface ThreadChangesRow {
  readonly thread_id: string;
  readonly runtime_mode_command_id: string | null;
  readonly runtime_mode: string | null;
  readonly interaction_mode_command_id: string | null;
  readonly interaction_mode: string | null;
  readonly stop_command_id: string | null;
}

const changesOf = (row: ThreadChangesRow): ThreadChanges => ({
  ids: {
    ...(row.runtime_mode_command_id === null
      ? {}
      : { runtimeModeCommandId: CommandId.make(row.runtime_mode_command_id) }),
    ...(row.interaction_mode_command_id === null
      ? {}
      : { interactionModeCommandId: CommandId.make(row.interaction_mode_command_id) }),
    ...(row.stop_command_id === null ? {} : { stopCommandId: CommandId.make(row.stop_command_id) }),
  },
  runtimeMode: row.runtime_mode,
  interactionMode: row.interaction_mode,
});

// Snapshot and commit spans already cover these reads and writes.
export const readThreadChanges = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  threadIds: ReadonlyArray<ThreadId>,
) {
  if (threadIds.length === 0) return new Map<ThreadId, ThreadChanges>();
  const rows = yield* sql<ThreadChangesRow>`
    SELECT thread_id, runtime_mode_command_id, runtime_mode,
      interaction_mode_command_id, interaction_mode, stop_command_id
    FROM fork_thread_changes
    WHERE ${sql.in("thread_id", threadIds)}
  `;
  return new Map(rows.map((row) => [ThreadId.make(row.thread_id), changesOf(row)]));
});

/** Whether `recordModeChanges` has to compare this event with the stored modes. */
export const mayChangeModes = ({ payload }: Pick<OrchestrationV2DomainEvent, "payload">) =>
  "runtimeMode" in payload && "interactionMode" in payload;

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
        INSERT INTO fork_thread_changes (thread_id, runtime_mode_command_id, runtime_mode)
        VALUES (${threadId}, ${changedBy}, ${runtimeMode})
        ON CONFLICT (thread_id) DO UPDATE SET
          runtime_mode_command_id = excluded.runtime_mode_command_id,
          runtime_mode = excluded.runtime_mode
      `;
    }
    if (before.interactionMode !== interactionMode) {
      yield* sql`
        INSERT INTO fork_thread_changes (thread_id, interaction_mode_command_id, interaction_mode)
        VALUES (${threadId}, ${changedBy}, ${interactionMode})
        ON CONFLICT (thread_id) DO UPDATE SET
          interaction_mode_command_id = excluded.interaction_mode_command_id,
          interaction_mode = excluded.interaction_mode
      `;
    }
  }
});

/** Whether an accepted command is a Stop that `recordStop` records. */
export const isStop = (input: {
  readonly commandType: string;
  /** The command ends work in a person's name although its type does not say so. */
  readonly forceStop?: true;
}) =>
  input.commandType === "thread.stop" ||
  input.commandType === "run.interrupt" ||
  input.forceStop === true;

/**
 * Records an accepted Stop. One that changed nothing in the thread is left out: no event would tell
 * clients its id, and they would go on sending the older one and be refused.
 */
export const recordStop = (
  sql: SqlClient.SqlClient,
  input: {
    readonly commandId: CommandId;
    readonly commandType: string;
    readonly forceStop?: true;
    readonly threadId: ThreadId;
    readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
  },
) =>
  isStop(input) && input.storedEvents.some(({ event }) => event.threadId === input.threadId)
    ? sql`
        INSERT INTO fork_thread_changes (thread_id, stop_command_id)
        VALUES (${input.threadId}, ${input.commandId})
        ON CONFLICT (thread_id) DO UPDATE SET stop_command_id = excluded.stop_command_id
      `.pipe(Effect.asVoid)
    : Effect.void;

/**
 * Why a message or an answer written against `seen` may not act on the thread any more. Each change
 * is compared by who made it, since a mode changed and changed back looks the same. The mode itself
 * counts too: another build that opened this database changes it without recording who did, also
 * after a change that is recorded.
 */
export function staleSeenReason(
  seen: OrchestrationV2SeenThread,
  current: {
    readonly thread: Pick<OrchestrationV2AppThread, "runtimeMode" | "interactionMode">;
    readonly changes: ThreadChanges;
    readonly holdCauses: ReadonlyArray<string>;
  },
): Extract<OrchestrationV2RefusalReason, "mode-changed" | "stopped-or-held"> | undefined {
  const { thread, changes } = current;
  const { runtimeModeCommandId, interactionModeCommandId, stopCommandId } = changes.ids;
  const own = (id: CommandId | undefined) => id !== undefined && seen.ownCommandIds.includes(id);
  const runtimeModeKnown =
    (runtimeModeCommandId === seen.runtimeModeCommandId &&
      thread.runtimeMode === seen.runtimeMode) ||
    (own(runtimeModeCommandId) && thread.runtimeMode === changes.runtimeMode);
  const interactionModeKnown =
    (interactionModeCommandId === seen.interactionModeCommandId &&
      thread.interactionMode === seen.interactionMode) ||
    (own(interactionModeCommandId) && thread.interactionMode === changes.interactionMode);
  if (!runtimeModeKnown || !interactionModeKnown) return "mode-changed";
  // A hold by a Stop is the Stop's own matter, which its id decides.
  return (stopCommandId !== seen.stopCommandId && !own(stopCommandId)) ||
    current.holdCauses.some((cause) => cause !== "stopped" && !seen.holdCauses.includes(cause))
    ? "stopped-or-held"
    : undefined;
}
