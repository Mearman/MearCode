import {
  idleCompactionOf,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

type CardThread = Pick<OrchestrationV2ThreadProjection, "messages" | "turnItems">;

/** A `/compact` that T3 Code sent on its own, which stays out of the shell unless it fails. */
export function isSilentRunForShell(
  run: OrchestrationV2ThreadProjection["runs"][number],
  thread: CardThread,
): boolean {
  return (
    run.status !== "failed" &&
    thread.messages.some(
      (message) => message.id === run.userMessageId && idleCompactionOf(message) !== undefined,
    ) &&
    !thread.turnItems.some(
      (item) => item.runId === run.id && item.type === "compaction" && item.status === "failed",
    )
  );
}

const latest = (times: ReadonlyArray<DateTime.Utc>): DateTime.Utc | null =>
  times.reduce<DateTime.Utc | null>(
    (found, time) => (found === null || DateTime.isGreaterThan(time, found) ? time : found),
    null,
  );

/** When the person last wrote in the thread themselves. */
export const latestUserAuthoredMessageAt = (thread: Pick<CardThread, "messages">) =>
  latest(
    thread.messages
      .filter(
        (message) =>
          message.role === "user" &&
          message.createdBy === "user" &&
          message.scheduledTaskId === undefined &&
          idleCompactionOf(message) === undefined,
      )
      .map((message) => message.updatedAt),
  );

/** When the newest completed run was asked for. */
export const latestCompletedRunRequestedAt = (
  runs: ReadonlyArray<OrchestrationV2ThreadProjection["runs"][number]>,
) => latest(runs.filter((run) => run.status === "completed").map((run) => run.requestedAt));

/**
 * A link card's agent asked without waiting, so the card waits on the user after its run, until
 * the user writes in the thread again or a later run completes, either of which moves past it.
 */
export const linkCardStillAsks = (item: OrchestrationV2TurnItem, movedOnAt: DateTime.Utc | null) =>
  movedOnAt === null || !DateTime.isGreaterThan(movedOnAt, item.startedAt ?? item.updatedAt);

/**
 * Pending approvals and questions with no card. Some adapters send a request before its card, and
 * until the card is stored nothing says what is being asked.
 */
export function requestsAwaitingCard(
  thread: Pick<OrchestrationV2ThreadProjection, "runtimeRequests" | "turnItems">,
) {
  const carded = new Set<string>(
    thread.turnItems.flatMap((item) =>
      item.type === "approval_request" || item.type === "user_input_request"
        ? [item.requestId]
        : [],
    ),
  );
  return thread.runtimeRequests.flatMap((request) =>
    request.status === "pending" &&
    request.kind !== "auth_refresh" &&
    request.kind !== "dynamic_tool_call" &&
    !carded.has(request.id)
      ? [request.id]
      : [],
  );
}
