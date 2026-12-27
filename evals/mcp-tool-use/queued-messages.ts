/**
 * T3's own answers to a read of a thread's queue, over the messages a case puts in it. The case
 * says what was queued. `describeQueue` and the tool's own row mapping decide the order, why each
 * message waits, who sent it and which notices are ahead, as on a real server.
 */
import { MessageId, NodeId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  QUEUE_HOLD_CAUSES,
} from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { describeQueue, holdQueuedRun } from "@t3tools/shared/queueWait";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { liveThreadShell } from "../../apps/server/src/mcp/McpToolAccess.testkit.ts";
import {
  queueEntry,
  queueEntryDetails,
} from "../../apps/server/src/mcp/toolkits/thread/handlers.ts";
import {
  threadPullRequestKeysEqual,
  threadPullRequestsOf,
} from "../../apps/server/src/sourceControl/threadPullRequests.ts";
import { pagedList } from "./paged-lists.ts";

type Input = Readonly<Record<string, unknown>>;

const QueuedMessage = Schema.Struct({
  runId: RunId,
  text: Schema.String,
  queuedAt: Schema.DateTimeUtcFromString,
  holdCause: Schema.optional(Schema.Literals(QUEUE_HOLD_CAUSES)),
  /** The thread whose agent queued it. Without this or `notice`, the user did. */
  fromThreadId: Schema.optional(ThreadId),
  /** Set for a message T3 sent by itself: a delegated task's result, or a notification. */
  notice: Schema.optional(
    Schema.Struct({
      kind: Schema.Literals(["completion", "notification"]),
      summary: Schema.NonEmptyString,
    }),
  ),
});

/** What waits in each thread, by its id, in the order it was queued. */
export const ThreadQueues = Schema.Record(
  Schema.String,
  Schema.Struct({
    /** A turn runs in the thread. */
    running: Schema.Boolean,
    messages: Schema.Array(QueuedMessage),
  }),
);
export type ThreadQueues = typeof ThreadQueues.Type;

const projectionOf = (threadId: ThreadId, queue: ThreadQueues[string] | undefined) => {
  const thread = liveThreadShell(threadId);
  const run = (
    ordinal: number,
    fields: Pick<OrchestrationV2Run, "id" | "status" | "requestedAt" | "userMessageId">,
  ): OrchestrationV2Run => ({
    threadId,
    ordinal,
    providerInstanceId: thread.providerInstanceId,
    modelSelection: thread.modelSelection,
    providerThreadId: null,
    rootNodeId: null,
    activeAttemptId: null,
    startedAt: null,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
    ...fields,
  });
  const runs: Array<OrchestrationV2Run> = queue?.running
    ? [
        run(1, {
          id: RunId.make("run-active"),
          status: "running",
          requestedAt: thread.createdAt,
          userMessageId: MessageId.make("message-active"),
        }),
      ]
    : [];
  const messages: Array<OrchestrationV2ConversationMessage> = [];
  for (const [index, queued] of (queue?.messages ?? []).entries()) {
    const messageId = MessageId.make(`message-${queued.runId}`);
    const waiting = {
      ...run(index + 2, {
        id: queued.runId,
        status: "queued",
        requestedAt: queued.queuedAt,
        userMessageId: messageId,
      }),
      queuePosition: index + 1,
    };
    runs.push(queued.holdCause === undefined ? waiting : holdQueuedRun(waiting, queued.holdCause));
    const { notice } = queued;
    messages.push({
      id: messageId,
      threadId,
      runId: queued.runId,
      nodeId: null,
      role: "user",
      text: queued.text,
      attachments: [],
      streaming: false,
      createdAt: queued.queuedAt,
      updatedAt: queued.queuedAt,
      ...(notice === undefined && queued.fromThreadId === undefined
        ? { createdBy: "user", creationSource: "web" }
        : { createdBy: "agent", creationSource: notice === undefined ? "mcp" : "server" }),
      ...(queued.fromThreadId === undefined ? {} : { senderThreadId: queued.fromThreadId }),
      ...(notice === undefined
        ? {}
        : {
            notification: {
              source:
                notice.kind === "completion"
                  ? { kind: "delegated_task", taskIds: [NodeId.make("task-1")] }
                  : { kind: "monitor" },
              outcome: "completed",
              summary: notice.summary,
            },
          }),
      ...(notice?.kind === "completion"
        ? {
            delegatedCompletion: {
              parentRunId: RunId.make("run-active"),
              generation: 1,
              taskIds: [NodeId.make("task-1")],
            },
          }
        : {}),
    });
  }
  return { thread, runs, messages, turnItems: [], providerSessions: [] };
};

/** Answers a `list` or `read` of `t3_queue`. Fails as T3 does for a message that is not queued. */
export const answerQueueRead = Effect.fn("evaluateMcpToolUse.answerQueueRead")(function* (
  queues: ThreadQueues,
  input: Input,
) {
  // A thread may be named by its link, which holds its id.
  const named = String(input.threadId);
  const threadId = ThreadId.make(Object.keys(queues).find((id) => named.includes(id)) ?? named);
  const projection = projectionOf(threadId, queues[threadId]);
  const rows = (textLimit: number) =>
    describeQueue(projection, {
      now: undefined,
      runtimeModeCeiling: undefined,
      pullRequests: { threadPullRequestsOf, threadPullRequestKeysEqual },
    }).flatMap((entry) => {
      const row = queueEntry(projection, entry.run.id, textLimit);
      return row === undefined ? [] : [{ ...row, ...queueEntryDetails(entry) }];
    });
  if (input.action === "list") return yield* pagedList("t3_queue", input, { items: rows(1000) });
  const row = rows(16_000).find(({ queuedRunId }) => queuedRunId === input.queuedRunId);
  return (
    row ??
    (yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "The queued message was not found.",
    }))
  );
});
