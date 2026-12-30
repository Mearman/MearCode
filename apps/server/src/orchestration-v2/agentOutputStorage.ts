import {
  AgentOutputError,
  StoredAgentOutput,
  type AgentOutputStateInput,
} from "@t3tools/contracts/agentOutput";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { agentOutputContents } from "@t3tools/shared/agentOutputContents";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

export function appendAgentOutputWrite(
  sql: SqlClient.SqlClient,
  writes: Array<Statement.Statement<unknown>>,
  item: OrchestrationV2TurnItem,
): void {
  const content = agentOutputContents(item);
  if (!content) return;
  writes.push(sql`
    INSERT INTO fork_agent_outputs (thread_id, item_id, created_at, content_json)
    VALUES (${item.threadId}, ${item.id}, ${DateTime.toEpochMillis(item.updatedAt)}, ${JSON.stringify(content)})
    ON CONFLICT(thread_id, item_id) DO NOTHING
  `);
}

const decodeRecord = Schema.decodeUnknownEffect(Schema.fromJsonString(StoredAgentOutput));

export const readAgentOutputs = Effect.fn("AgentOutputs.read")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  const rows = yield* sql<{ readonly output: string }>`
    SELECT json_patch(output.content_json, json_object(
      'itemId', output.item_id, 'createdAt', output.created_at, 'state', output.state
    )) AS output
    FROM fork_agent_outputs AS output
    JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = output.thread_id
    WHERE output.thread_id = ${threadId} AND thread.deleted_at IS NULL
  `.pipe(
    Effect.mapError(
      (cause) => new AgentOutputError({ message: "Could not read agent outputs.", cause }),
    ),
  );
  return yield* Effect.forEach(rows, ({ output }) => decodeRecord(output)).pipe(
    Effect.mapError(
      (cause) => new AgentOutputError({ message: "Could not decode agent outputs.", cause }),
    ),
  );
});

export const writeAgentOutputState = Effect.fn("AgentOutputs.setState")(function* (
  sql: SqlClient.SqlClient,
  input: AgentOutputStateInput,
) {
  const result = yield* sql`
    UPDATE fork_agent_outputs SET state = ${input.state}
    WHERE thread_id = ${input.threadId} AND item_id = ${input.itemId}
      AND EXISTS (SELECT 1 FROM orchestration_v2_projection_threads
        WHERE thread_id = ${input.threadId} AND deleted_at IS NULL)
    RETURNING item_id
  `.pipe(
    Effect.mapError(
      (cause) => new AgentOutputError({ message: "Could not save output state.", cause }),
    ),
  );
  if (result.length === 0)
    return yield* new AgentOutputError({ message: "The output is no longer available." });
});
