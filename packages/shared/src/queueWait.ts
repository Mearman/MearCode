import type {
  MessageId,
  ScheduledTaskId,
  ThreadId,
  EnvironmentId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  QUEUE_HOLD_CAUSES,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type QueueHoldCause,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { isRuntimeModeAbove, type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { resolveProviderInstanceEnabled, type ServerSettings } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";

import {
  latestExecutedRun,
  latestRootProviderFailure,
  usageLimitBlockedRun,
} from "./orchestrationV2ThreadError.ts";
import { makePullRequestWatchWakes, type WatchedPullRequests } from "./pullRequestWatchWake.ts";
import { isBufferedProviderNotification, queuedRunsInDeliveryOrder } from "./queuedRunOrder.ts";

/** The thread fields a wait depends on, so a client's trimmed thread will do. */
type QueueWaitThread = Pick<
  OrchestrationV2ThreadProjection["thread"],
  | "projectId"
  | "archivedAt"
  | "deletedAt"
  | "handoff"
  | "runtimeMode"
  | "modelSelection"
  | "pullRequests"
  | "linkedPullRequest"
>;

export type QueueWaitProjection = Pick<
  OrchestrationV2ThreadProjection,
  "runs" | "messages" | "providerSessions"
> & {
  readonly thread: QueueWaitThread;
  /** Only failures are read, so a client may pass turn items it has trimmed. */
  readonly turnItems: Parameters<typeof usageLimitBlockedRun>[1];
};

/** Why nothing in a thread's queue can start, whatever is queued. */
export type ThreadQueueBlock =
  | "thread_archived"
  | "thread_deleted"
  | "thread_moving"
  | "preparing_workspace"
  | "active_run";

/** Why the run next in line cannot start in an otherwise free thread. */
export type QueueStartBlock =
  | "usage_limit"
  | "runtime_mode"
  | "provider_disabled"
  | "rewinding"
  | "continuing_turn";

export type QueueWait =
  | { readonly reason: "held"; readonly cause: QueueHoldCause | null }
  | {
      readonly reason:
        | ThreadQueueBlock
        | QueueStartBlock
        | "awaiting_checks"
        | "behind_queue"
        | "starting";
    };

export type QueueWaitReason = QueueWait["reason"];

/** What the projection does not hold. A fact left out reports no reason that would need it. */
export interface QueueWaitFacts {
  /** Undefined for a start a person asked for, which lifts a limit reported before a later run. */
  readonly now: DateTime.Utc | undefined;
  readonly runtimeModeCeiling: RuntimeMode | undefined;
  readonly isProviderDisabled?: (instanceId: ProviderInstanceId) => boolean;
  /** A queued wake that awaits a read of its pull request is skipped, as the starter skips it. */
  readonly pullRequests: WatchedPullRequests;
}

export type QueuedSender =
  | { readonly kind: "user" }
  | { readonly kind: "system" }
  | { readonly kind: "guest"; readonly name: string }
  | { readonly kind: "automation"; readonly scheduledTaskId: ScheduledTaskId }
  | {
      readonly kind: "agent";
      readonly threadId?: ThreadId;
      /** Set when the thread is in a linked environment. */
      readonly environmentId?: EnvironmentId;
      readonly title?: string;
    };

/** A queued message T3 Code or a provider sent by itself, which no queue list offers to move. */
export interface QueuedNotice {
  readonly kind: "completion" | "notification";
  readonly summary: string | null;
}

export interface QueueEntry {
  readonly run: OrchestrationV2Run;
  /** From 1, counting every lane in delivery order. */
  readonly position: number;
  readonly wait: QueueWait;
  /** The automatic notices delivered before this run. */
  readonly ahead: ReadonlyArray<QueuedNotice>;
  readonly sender: QueuedSender;
}

export function queueHoldCauseOf(run: Pick<OrchestrationV2Run, "queueHoldCause">) {
  return QUEUE_HOLD_CAUSES.find((cause) => cause === run.queueHoldCause) ?? null;
}

/** The run without why it waited, for when it stops waiting. */
export function clearQueueWait(run: OrchestrationV2Run): OrchestrationV2Run {
  const {
    queueHoldCause: _cause,
    queueRewinding: _rewinding,
    queueAwaitsContinuation: _continuing,
    ...rest
  } = run;
  return rest;
}

/** Holds the run for `cause`, replacing any earlier cause. */
export function holdQueuedRun(
  run: OrchestrationV2Run,
  cause: QueueHoldCause | null,
): OrchestrationV2Run {
  return {
    ...clearQueueWait(run),
    queueHeld: true,
    ...(cause === null ? {} : { queueHoldCause: cause }),
  };
}

/** Holds the run, leaving one that is already held with the cause it has. */
export function joinQueueHold(run: OrchestrationV2Run, cause: QueueHoldCause): OrchestrationV2Run {
  return run.queueHeld === true ? run : holdQueuedRun(run, cause);
}

export function clearQueueRewinding(run: OrchestrationV2Run): OrchestrationV2Run {
  const { queueRewinding: _rewinding, ...rest } = run;
  return rest;
}

export function clearQueueContinuing(run: OrchestrationV2Run): OrchestrationV2Run {
  const { queueAwaitsContinuation: _continuing, ...rest } = run;
  return rest;
}

/** Lifts the hold and its cause. A pending rewind is not a hold, so its mark stays. */
export function releaseQueuedRun(run: OrchestrationV2Run): OrchestrationV2Run {
  const { queueHoldCause: _cause, ...rest } = run;
  return { ...rest, queueHeld: false };
}

/** Delegated completions, monitor notifications and messages naming no model follow the thread. */
export function followsCurrentConversation(
  message:
    | Pick<
        OrchestrationV2ConversationMessage,
        | "createdBy"
        | "creationSource"
        | "notification"
        | "delegatedCompletion"
        | "followsThreadSelection"
      >
    | undefined,
): boolean {
  return (
    message?.delegatedCompletion !== undefined ||
    message?.followsThreadSelection === true ||
    (message?.notification?.source.kind === "monitor" && !isBufferedProviderNotification(message))
  );
}

export function queuedRunModelSelection(
  projection: Pick<QueueWaitProjection, "thread" | "messages">,
  run: OrchestrationV2Run,
): ModelSelection {
  const message = projection.messages.find((candidate) => candidate.id === run.userMessageId);
  return followsCurrentConversation(message)
    ? projection.thread.modelSelection
    : run.modelSelection;
}

export function instanceDisabledForProject(
  settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">,
  projectId: OrchestrationV2ThreadProjection["thread"]["projectId"],
  providerInstanceId: ProviderInstanceId,
): boolean {
  const projectOverride =
    settings.projectSettingsOverrides[projectId]?.providerInstances?.[providerInstanceId]?.enabled;
  if (projectOverride !== undefined) return !projectOverride;
  const machineInstance = Object.hasOwn(settings.providerInstances, providerInstanceId)
    ? settings.providerInstances[providerInstanceId]
    : undefined;
  return machineInstance !== undefined && !resolveProviderInstanceEnabled(machineInstance);
}

/**
 * The provider's latest run stopped on its usage limit and nothing ran after it.
 * With `now` (automatic starts), a run on another provider since does not lift
 * a reported reset still in the future; an unknown reset is lifted, as transient 429s are.
 */
export function usageLimitHoldsQueue(
  projection: Pick<QueueWaitProjection, "runs" | "turnItems" | "providerSessions">,
  providerInstanceId: ProviderInstanceId,
  now?: DateTime.Utc,
): boolean {
  let latestSession: OrchestrationV2ThreadProjection["providerSessions"][number] | undefined;
  for (const session of projection.providerSessions) {
    if (
      session.providerInstanceId === providerInstanceId &&
      (latestSession === undefined ||
        DateTime.isGreaterThan(session.updatedAt, latestSession.updatedAt))
    ) {
      latestSession = session;
    }
  }
  const limited = usageLimitBlockedRun(
    projection.runs.filter((run) => run.providerInstanceId === providerInstanceId),
    projection.turnItems,
    latestSession?.lastError ?? null,
  );
  if (limited === null) return false;
  if (latestExecutedRun(projection.runs)?.id === limited.id) return true;
  if (now === undefined) return false;
  const resetAt = latestRootProviderFailure(limited, projection.turnItems)?.resetAt;
  return resetAt != null && Date.parse(resetAt) > DateTime.toEpochMillis(now);
}

export function threadQueueBlock(
  projection: Pick<QueueWaitProjection, "thread" | "runs">,
): ThreadQueueBlock | null {
  const { thread } = projection;
  if (thread.archivedAt !== null) return "thread_archived";
  if (thread.deletedAt !== null) return "thread_deleted";
  // A thread waiting to move, moving or moved starts nothing more here.
  if (thread.handoff !== undefined && thread.handoff.state !== "failed") return "thread_moving";
  const active = projection.runs.find(
    (run) =>
      run.status === "preparing" ||
      run.status === "starting" ||
      run.status === "running" ||
      run.status === "waiting",
  );
  if (active === undefined) return null;
  return active.status === "preparing" ? "preparing_workspace" : "active_run";
}

/** The waits the starter leaves without holding the queue, for the run it chose. */
export function queueStartBlock(
  projection: QueueWaitProjection,
  run: Pick<OrchestrationV2Run, "providerInstanceId">,
  facts: Pick<QueueWaitFacts, "now" | "runtimeModeCeiling">,
): "usage_limit" | "runtime_mode" | null {
  if (usageLimitHoldsQueue(projection, run.providerInstanceId, facts.now)) return "usage_limit";
  return isRuntimeModeAbove(projection.thread.runtimeMode, facts.runtimeModeCeiling)
    ? "runtime_mode"
    : null;
}

function queuedSender(message: OrchestrationV2ConversationMessage | undefined): QueuedSender {
  if (message === undefined) return { kind: "user" };
  const guest = message.context?.guest;
  if (guest !== undefined) return { kind: "guest", name: guest.name };
  if (message.scheduledTaskId !== undefined) {
    return { kind: "automation", scheduledTaskId: message.scheduledTaskId };
  }
  if (message.createdBy === "system") return { kind: "system" };
  if (message.createdBy !== "agent") return { kind: "user" };
  if (message.linkedSender !== undefined) return { kind: "agent", ...message.linkedSender };
  return message.senderThreadId === undefined
    ? { kind: "agent" }
    : { kind: "agent", threadId: message.senderThreadId };
}

function queuedNotice(
  message: OrchestrationV2ConversationMessage | undefined,
): QueuedNotice | null {
  if (message?.delegatedCompletion !== undefined) {
    return { kind: "completion", summary: message.notification?.summary ?? null };
  }
  return message?.notification === undefined
    ? null
    : { kind: "notification", summary: message.notification.summary };
}

/** Every queued run in delivery order, with why it has not started. */
export function describeQueue(
  projection: QueueWaitProjection,
  facts: QueueWaitFacts,
): ReadonlyArray<QueueEntry> {
  const ordered = queuedRunsInDeliveryOrder(projection);
  if (ordered.length === 0) return [];
  const messages = new Map<MessageId, OrchestrationV2ConversationMessage>(
    projection.messages.map((message) => [message.id, message]),
  );
  const { pullRequestWatchWakeAwaitsRead } = makePullRequestWatchWakes(facts.pullRequests);
  const awaitsRead = (run: OrchestrationV2Run) => pullRequestWatchWakeAwaitsRead(projection, run);
  const next = ordered.find((run) => run.queueHeld !== true && !awaitsRead(run));
  const threadBlock = threadQueueBlock(projection);
  const nextBlock = (): QueueStartBlock | null => {
    if (next === undefined || threadBlock !== null) return null;
    // The starter flags a run only once it has passed the limit, mode and provider checks. Send now
    // can flag one behind `next`, and lifts a limit that an automatic start still reads.
    if (ordered.some((run) => run.queueRewinding === true)) return "rewinding";
    if (ordered.some((run) => run.queueAwaitsContinuation === true)) return "continuing_turn";
    const { instanceId } = queuedRunModelSelection(projection, next);
    return (
      queueStartBlock(projection, { providerInstanceId: instanceId }, facts) ??
      (facts.isProviderDisabled?.(instanceId) === true ? "provider_disabled" : null)
    );
  };
  const startBlock = nextBlock();
  const waitOf = (run: OrchestrationV2Run): QueueWait => {
    if (run.queueHeld === true) return { reason: "held", cause: queueHoldCauseOf(run) };
    if (threadBlock !== null) return { reason: threadBlock };
    if (awaitsRead(run)) return { reason: "awaiting_checks" };
    if (startBlock !== null) return { reason: startBlock };
    return { reason: run === next ? "starting" : "behind_queue" };
  };
  const ahead: Array<QueuedNotice> = [];
  return ordered.map((run, index) => {
    const message = messages.get(run.userMessageId);
    const entry: QueueEntry = {
      run,
      position: index + 1,
      wait: waitOf(run),
      ahead: [...ahead],
      sender: queuedSender(message),
    };
    const notice = queuedNotice(message);
    if (notice !== null) ahead.push(notice);
    return entry;
  });
}
