import { EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ThreadPosition,
  OrchestrationV2ThreadPositionAnswer,
} from "@t3tools/contracts/orchestrationV2";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { toPersistenceSqlError } from "../persistence/Errors.ts";
import { isEventLogRunRemembered } from "../persistence/EventLogRuns.ts";
import { OrchestrationEventStore } from "../persistence/OrchestrationEventStore.ts";

/** Where a thread's history has got to, and whether this server's history holds such a place. */
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* OrchestrationEventStore;
  const here = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;

  /** The thread's newest event in this server's log. None for a thread it has no event of. */
  const current = Effect.fn("ThreadPositions.current")(function* (threadId: ThreadId) {
    const rows = yield* sql<{
      readonly sequence: number;
      readonly thread_sequence: number;
      readonly environment_id: string | null;
      readonly ownership_number: number | null;
    }>`
      SELECT event.sequence, event.stream_version AS thread_sequence,
        owner.environment_id, owner.ownership_number
      FROM orchestration_events AS event
      LEFT JOIN fork_thread_owners AS owner ON owner.thread_id = event.stream_id
      WHERE event.aggregate_kind = 'thread' AND event.stream_id = ${threadId}
      ORDER BY event.stream_version DESC
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(toPersistenceSqlError("ThreadPositions.current:query")),
    );
    return Option.map(Option.fromNullishOr(rows[0]), (row): OrchestrationV2ThreadPosition => ({
      // A thread that never moved has no row.
      ownerEnvironmentId:
        row.environment_id === null ? here : EnvironmentId.make(row.environment_id),
      ownershipNumber: row.ownership_number ?? 0,
      logEnvironmentId: here,
      eventLogId: events.eventLogId,
      threadSequence: row.thread_sequence,
      sequence: row.sequence,
    }));
  });

  const answer = Effect.fn("ThreadPositions.answer")(function* (
    position: OrchestrationV2ThreadPosition,
  ) {
    const reply = (value: OrchestrationV2ThreadPositionAnswer) => value;
    if (events.holdsCursor(position)) return reply("known");
    // A run of another server's log that is missing here says nothing of a restore of this one.
    if (position.logEnvironmentId !== here) return reply("too-old");
    const remembered = yield* isEventLogRunRemembered(sql, position.eventLogId).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(toPersistenceSqlError("ThreadPositions.answer:query")),
    );
    return reply(
      remembered && !events.keepsEventLogRun(position.eventLogId) ? "too-old" : "gone-back",
    );
  });

  return { current, answer };
});
