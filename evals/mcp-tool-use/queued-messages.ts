/**
 * T3's own answers about a thread's queue, over the messages a case puts in it. The case says what
 * was queued. `describeQueue` and the tool's own row mapping decide the order, why each
 * message waits, who sent it and which notices are ahead, as on a real server.
 */
import { MessageId, NodeId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  QUEUE_HOLD_CAUSES,
} from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  isAutomaticCompletionRun,
  queuedRunsInDeliveryOrder,
} from "@t3tools/shared/queuedRunOrder";
import { describeQueue, holdQueuedRun } from "@t3tools/shared/queueWait";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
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
type QueuedMessage = typeof QueuedMessage.Type;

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

const refused = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

/**
 * T3's queue of each thread in `queues`, for one sample. A write changes what later reads show and
 * fails as T3's does for a message that has left the queue. The mapping of a write is written here,
 * since T3's runs inside its orchestrator; the reads are T3's own code.
 */
export const makeThreadQueues = (queues: ThreadQueues) => {
  const states = new Map(
    Object.entries(queues).map(([id, { running, messages }]) => [
      id,
      { running, messages: messages.map((message): QueuedMessage => message) },
    ]),
  );
  const cancelled = new Set<RunId>();
  let sequence = 812;
  // A thread may be named by its link, which holds its id.
  const threadIdIn = (named: unknown) =>
    ThreadId.make([...states.keys()].find((id) => String(named).includes(id)) ?? String(named));

  const answer = Effect.fn("evaluateMcpToolUse.answerThreadQueue")(function* (input: Input) {
    const threadId = threadIdIn(input.threadId);
    const state = states.get(threadId) ?? { running: false, messages: [] };
    const { action, queuedRunId } = input;
    const projection = projectionOf(threadId, {
      ...state,
      messages: state.messages.filter(({ runId }) => !cancelled.has(runId)),
    });
    if (action === "list" || action === "read") {
      const rows = (textLimit: number) =>
        describeQueue(projection, {
          now: undefined,
          runtimeModeCeiling: undefined,
          pullRequests: { threadPullRequestsOf, threadPullRequestKeysEqual },
        }).flatMap((entry) => {
          const row = queueEntry(projection, entry.run.id, textLimit);
          return row === undefined ? [] : [{ ...row, ...queueEntryDetails(entry) }];
        });
      if (action === "list") return yield* pagedList("t3_queue", input, { items: rows(1000) });
      return (
        rows(16_000).find((row) => row.queuedRunId === queuedRunId) ??
        (yield* invalid("The queued message was not found."))
      );
    }
    const at = state.messages.findIndex(({ runId }) => runId === queuedRunId);
    const message = state.messages[at];
    if (message === undefined || cancelled.has(message.runId))
      return yield* refused(`Run ${String(queuedRunId)} is not queued.`);
    switch (action) {
      case "edit":
        state.messages[at] = { ...message, text: String(input.text) };
        break;
      case "reorder": {
        if (input.beforeRunId === undefined)
          return yield* invalid("This action needs `beforeRunId`.");
        // The checks and their order are those of the orchestrator's `queued-run.reorder`.
        const automatic = (id: unknown) =>
          projection.runs.some((run) => run.id === id && isAutomaticCompletionRun(projection, run));
        if (automatic(queuedRunId))
          return yield* refused("Automatic completion deliveries cannot be reordered.");
        if (automatic(input.beforeRunId))
          return yield* refused(
            "Queued messages cannot be reordered ahead of automatic completion delivery.",
          );
        const others = queuedRunsInDeliveryOrder(projection).filter(
          (run) => run.id !== queuedRunId,
        );
        const before =
          input.beforeRunId === null
            ? others.length
            : others.findIndex((run) => run.id === input.beforeRunId);
        if (before === -1)
          return yield* refused(`Queue target ${String(input.beforeRunId)} is not queued.`);
        const order = others.map((run) => run.id).toSpliced(before, 0, message.runId);
        state.messages.sort((a, b) => order.indexOf(a.runId) - order.indexOf(b.runId));
        break;
      }
      case "promote_to_steer":
        if (!state.running)
          return yield* invalid(
            "The thread has no running turn that can take this message now, so it stays queued.",
          );
        cancelled.add(message.runId);
        if (input.targetRunId === undefined) return { delivery: "steered" as const };
        break;
      default:
        cancelled.add(message.runId);
    }
    sequence += 1;
    return { sequence };
  });

  /** A mocked `t3_thread_read` reply whose latest run is the newest one in the thread's queue. */
  const withLatestRun = (reply: unknown): unknown => {
    if (!Predicate.hasProperty(reply, "thread") || !Predicate.hasProperty(reply.thread, "threadId"))
      return reply;
    const state = states.get(String(reply.thread.threadId));
    const latest = state?.messages.toSorted((a, b) => a.runId.localeCompare(b.runId)).at(-1);
    if (latest === undefined) return reply;
    const thread = liveThreadShell(threadIdIn(reply.thread.threadId));
    const gone = cancelled.has(latest.runId);
    const queuedAt = DateTime.formatIso(latest.queuedAt);
    return {
      ...reply,
      recentRuns: [
        {
          runId: latest.runId,
          ordinal: Number(/\d+$/.exec(latest.runId)?.[0]),
          status: gone ? "cancelled" : "queued",
          providerInstanceId: thread.providerInstanceId,
          model: thread.modelSelection.model,
          requestedAt: queuedAt,
          startedAt: null,
          completedAt: gone ? queuedAt : null,
        },
      ],
    };
  };

  return { answer, withLatestRun };
};
export type SampleThreadQueues = ReturnType<typeof makeThreadQueues>;
