import type { MessageId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTaskSkipReason } from "@t3tools/contracts/scheduledTask";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** What a command changed about runs that a schedule sent and that had not started. */
export type TimedOccurrenceChange =
  | {
      readonly type: "replaced";
      readonly messageIds: ReadonlyArray<MessageId>;
      readonly by: MessageId;
    }
  /** A person changed the text, so it is a request of its own now. */
  | { readonly type: "edited"; readonly messageId: MessageId };

/** Each later run replaces the one that waits, so older rows only matter for a run sent back. */
const KEPT_PER_TASK = 20;

const REPLACED: ScheduledTaskSkipReason = "next_run_due";

/**
 * Records that a task's schedule sent this message, and forgets which run was skipped before it.
 * Run it with the write that starts the run.
 */
export const record = Effect.fn("TimedOccurrences.record")(function* (input: {
  readonly taskId: ScheduledTaskId;
  readonly messageId: MessageId;
  readonly sentAt: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    DELETE FROM fork_timed_occurrences
    WHERE task_id = ${input.taskId} AND message_id NOT IN (
      SELECT message_id FROM fork_timed_occurrences
      WHERE task_id = ${input.taskId} AND skipped_by IS NULL
      ORDER BY sent_at DESC LIMIT ${KEPT_PER_TASK}
    )
  `;
  yield* sql`
    INSERT OR REPLACE INTO fork_timed_occurrences (message_id, task_id, sent_at)
    VALUES (${input.messageId}, ${input.taskId}, ${input.sentAt})
  `;
});

/** The messages among these that a schedule sent and nobody edited. */
export const timedAmong = Effect.fn("TimedOccurrences.timedAmong")(function* (
  messageIds: ReadonlyArray<MessageId>,
) {
  if (messageIds.length === 0) return new Set<MessageId>();
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly message_id: MessageId }>`
    SELECT message_id FROM fork_timed_occurrences
    WHERE skipped_by IS NULL AND ${sql.in("message_id", messageIds)}
  `;
  return new Set(rows.map((row) => row.message_id));
});

/** Applies a change inside the transaction that commits its command. */
export const apply = Effect.fn("TimedOccurrences.apply")(function* (change: TimedOccurrenceChange) {
  const sql = yield* SqlClient.SqlClient;
  if (change.type === "edited") {
    yield* sql`DELETE FROM fork_timed_occurrences WHERE message_id = ${change.messageId}`;
    return;
  }
  const skipped = yield* sql<{ readonly task_id: string }>`
    UPDATE fork_timed_occurrences SET skipped_by = ${change.by}, skip_reason = ${REPLACED}
    WHERE ${sql.in("message_id", change.messageIds)}
    RETURNING task_id
  `;
  // The task counted the run when it was sent.
  for (const { task_id } of skipped) {
    yield* sql`
      UPDATE scheduled_tasks SET run_count = MAX(run_count - 1, 0) WHERE task_id = ${task_id}
    `;
  }
});
