import type { MessageId } from "@t3tools/contracts/baseSchemas";
import {
  latestProviderTurnForAttempt,
  withMessageSenderNote,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type { ProviderAdapterSessionRuntime } from "@t3tools/provider-core/server/ProviderAdapter";

import { openQuestionsOpening, openQuestionsText } from "../peer/remoteQuestion.ts";
import { quoteSlashCommands } from "./ContextHandoffDelivery.ts";

const DELEGATED_RESULT_INLINE_BYTES = 16_000;

/** In the label, so that it is there when the result is too long to be sent along. */
function delegatedFailureNote({ status, failure }: OrchestrationV2Subagent): string {
  if (status !== "failed" || failure === undefined) return "";
  const resets = failure.resetAt == null ? "" : `, resets at ${failure.resetAt}`;
  return `, a failure, not an answer: ${failure.class}${resets}`;
}

/**
 * The provider prompt that wakes a parent for finished tasks. Titles and results are other agents'
 * text, so their slash commands are quoted; task_status still returns the stored result exactly.
 */
export function delegatedCompletionWakeDetail(
  taskIds: ReadonlyArray<string>,
  tasks: ReadonlyArray<OrchestrationV2Subagent>,
): string {
  let remainingBytes = DELEGATED_RESULT_INLINE_BYTES;
  const results = taskIds
    .map((taskId) => {
      const task = tasks.find((candidate) => candidate.id === taskId);
      // A follow-up gets a fresh task id; the child thread links it to the task delegate_task returned.
      const thread = task?.childThreadId == null ? "" : ` in child thread ${task.childThreadId}`;
      const title = quoteSlashCommands(task?.title?.replace(/\s+/g, " ").trim() ?? "");
      const label =
        task === undefined
          ? `Delegated task ${taskId} reached a terminal state`
          : `Delegated task ${title ? `"${title}" ` : ""}[${task.status}]${thread} (…${taskId.slice(-4)})${delegatedFailureNote(task)}`;
      if (task?.result != null) {
        const detail = `${label}:\n${quoteSlashCommands(task.result)}`;
        const bytes = Buffer.byteLength(detail);
        if (bytes <= remainingBytes) {
          remainingBytes -= bytes;
          return detail;
        }
      }
      return `${label}. Use task_status with taskId ${taskId} to read the result.`;
    })
    .join("\n\n");
  return openQuestionsText(tasks.filter((task) => taskIds.includes(task.id))) + results;
}

export function delegatedCompletionText(taskIds: ReadonlyArray<string>): string {
  return taskIds.length === 1
    ? `Delegated task ended. Read its result or failure with task_status ${JSON.stringify({ taskId: taskIds[0] })}`
    : `Delegated tasks ended. Call task_status once per taskId in ${JSON.stringify(taskIds)}`;
}

type PromptMessage =
  | OrchestrationV2ConversationMessage
  | Extract<OrchestrationV2TurnItem, { type: "user_message" }>;

function threadMessageReference(message: PromptMessage): string {
  const read = {
    threadId: message.threadId,
    itemId:
      "messageId" in message
        ? message.id
        : IdAllocator.derive.userTurnItem({ messageId: message.id }),
    maxCharsPerItem: 20_000,
  };
  return `Read the message with t3_thread_read ${JSON.stringify(read)}`;
}

/**
 * Another thread's message, unless it opens this thread: that one is the thread's task. Commands
 * and skill mentions get no sender note and must reach the provider as sent.
 */
function isThreadMessage(message: PromptMessage, opensThread: boolean) {
  return (
    !opensThread &&
    // t3_thread_read returns the stored text without attached composer records.
    !message.context?.records.length &&
    message.createdBy === "agent" &&
    (message.senderThreadId !== undefined || message.linkedSender !== undefined) &&
    withMessageSenderNote(message, message.text) !== message.text
  );
}

export function withMessageReferences<Message extends PromptMessage>(
  message: Message,
  session: ProviderAdapterSessionRuntime,
  opensThread: boolean,
): Message {
  if (session.prefersMessageReferences !== true) return message;
  if ("delegatedCompletion" in message && message.delegatedCompletion !== undefined) {
    return {
      ...message,
      text:
        openQuestionsOpening(message.text) +
        delegatedCompletionText(message.delegatedCompletion.taskIds),
    };
  }
  if (!isThreadMessage(message, opensThread)) return message;
  const text = threadMessageReference(message);
  return text.length < message.text.length ? { ...message, text } : message;
}

export function isLaunchCompletion(
  message: Pick<OrchestrationV2ConversationMessage, "creationSource" | "notification">,
) {
  return (
    message.creationSource === "server" &&
    message.notification?.source.kind === "system" &&
    message.notification.source.launchedThreadId !== undefined
  );
}

export function isLaunchNoticeItem(item: OrchestrationV2TurnItem) {
  return (
    item.type === "notification" &&
    item.source.kind === "system" &&
    item.source.launchedThreadId !== undefined
  );
}

export function isUnreadSteer(item: OrchestrationV2TurnItem) {
  if (item.type === "notification") {
    return isLaunchNoticeItem(item) && item.status === "pending";
  }
  return (
    item.type === "user_message" &&
    item.status === "pending" &&
    (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer")
  );
}

/** A question notice shares the source kind, but only it reports `updated`. */
export function isDelegatedResultItem(item: OrchestrationV2TurnItem) {
  return (
    item.type === "notification" &&
    item.source.kind === "delegated_task" &&
    item.outcome !== "updated"
  );
}
/** Acceptance and receipts cannot commit atomically; reuse message ids for at-least-once delivery. */
export function isUndeliveredMailboxSteer(
  projection: Pick<OrchestrationV2ThreadProjection, "messages" | "runs" | "providerTurns">,
  messageId: MessageId,
): boolean {
  const message = projection.messages.find((candidate) => candidate.id === messageId);
  if (message?.delegatedCompletion === undefined) return false;
  const run = projection.runs.find((candidate) => candidate.id === message.runId);
  return (
    run !== undefined &&
    run.userMessageId !== message.id &&
    (["completed", "failed", "interrupted", "cancelled", "rolled_back"].includes(run.status) ||
      latestProviderTurnForAttempt(projection.providerTurns, run.activeAttemptId)?.status ===
        "completed")
  );
}
