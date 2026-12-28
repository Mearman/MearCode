import type { MessageId, ScheduledTaskId, ThreadId } from "@t3tools/contracts/baseSchemas";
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

/** Only the newest can wait or be an unread steer; older rows cover one that a thread sends back late. */
const KEPT_PER_TASK = 20;

const REPLACED: ScheduledTaskSkipReason = "next_run_due";

/** Forgets the skipped run a task shows. Run it with the write that starts any run of the task. */
export const forgetSkipped = Effect.fn("TimedOccurrences.forgetSkipped")(function* (
  taskId: ScheduledTaskId,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    DELETE FROM fork_timed_occurrences WHERE task_id = ${taskId} AND skipped_by IS NOT NULL
  `;
});

/** Records that a task's schedule sent this message. Run it with the write that starts the run. */
export const record = Effect.fn("TimedOccurrences.record")(function* (input: {
  readonly taskId: ScheduledTaskId;
  /** Null for a run that makes its own thread. */
  readonly threadId: ThreadId | null;
  readonly messageId: MessageId;
  readonly sentAt: string;
  readonly prompt: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT OR REPLACE INTO fork_timed_occurrences (message_id, task_id, thread_id, sent_at, prompt)
    VALUES (
      ${input.messageId}, ${input.taskId}, ${input.threadId}, ${input.sentAt}, ${input.prompt}
    )
  `;
  yield* sql`
    DELETE FROM fork_timed_occurrences
    WHERE task_id = ${input.taskId} AND message_id NOT IN (
      SELECT message_id FROM fork_timed_occurrences WHERE task_id = ${input.taskId}
      ORDER BY rowid DESC LIMIT ${KEPT_PER_TASK}
    )
  `;
});

/** Records a time that sent nothing because of what an earlier time sent. */
export const recordNotSent = Effect.fn("TimedOccurrences.recordNotSent")(function* (input: {
  readonly taskId: ScheduledTaskId;
  readonly messageId: MessageId;
  readonly dueAt: string;
  readonly earlier: MessageId;
  readonly reason: Exclude<ScheduledTaskSkipReason, "next_run_due">;
}) {
  const sql = yield* SqlClient.SqlClient;
  yield* forgetSkipped(input.taskId);
  yield* sql`
    INSERT INTO fork_timed_occurrences (message_id, task_id, sent_at, skipped_by, skip_reason)
    VALUES (${input.messageId}, ${input.taskId}, ${input.dueAt}, ${input.earlier}, ${input.reason})
  `;
});

// By row and not by time, which steps back when the machine's clock does.
/** The message that a task's schedule sent last, if nobody edited it since. */
export const latest = Effect.fn("TimedOccurrences.latest")(function* (taskId: ScheduledTaskId) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly message_id: MessageId }>`
    SELECT message_id FROM fork_timed_occurrences
    WHERE task_id = ${taskId} AND skipped_by IS NULL
    ORDER BY rowid DESC LIMIT 1
  `;
  return rows[0]?.message_id ?? null;
});

/** What a task's schedule sent to other threads than this one, before the task was pointed here. */
export const sentElsewhere = Effect.fn("TimedOccurrences.sentElsewhere")(function* (
  taskId: ScheduledTaskId,
  threadId: ThreadId | null,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly message_id: MessageId; readonly thread_id: ThreadId }>`
    SELECT message_id, thread_id FROM fork_timed_occurrences
    WHERE task_id = ${taskId} AND skipped_by IS NULL
      AND thread_id IS NOT NULL AND thread_id IS NOT ${threadId}
  `;
  return rows.map((row) => ({ messageId: row.message_id, threadId: row.thread_id }));
});

/** The messages among these that a schedule sent and nobody edited. */
export const timedAmong = Effect.fn("TimedOccurrences.timedAmong")(function* (
  messageIds: ReadonlyArray<MessageId>,
) {
  if (messageIds.length === 0) return new Set<MessageId>();
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly message_id: MessageId }>`
    SELECT occurrence.message_id FROM fork_timed_occurrences AS occurrence
    LEFT JOIN orchestration_v2_projection_messages AS message
      ON message.message_id = occurrence.message_id
    WHERE occurrence.skipped_by IS NULL AND ${sql.in("occurrence.message_id", messageIds)}
      -- A message on its way to the thread is not stored yet.
      AND (message.message_id IS NULL OR (
        json_extract(message.payload_json, '$.text') = occurrence.prompt
        AND json_array_length(message.payload_json, '$.attachments') = 0
      ))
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
