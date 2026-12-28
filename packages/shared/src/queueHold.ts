import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  QueueHoldCause,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import { isLiveProviderSession } from "./orchestrationV2PendingBackgroundWork.ts";
import { latestExecutedRun } from "./orchestrationV2ThreadError.ts";
import {
  followsCurrentConversation,
  queuedRunModelSelection,
  queueHoldCauseOf,
  type QueueWaitProjection,
  threadQueueBlock,
  usageLimitHoldsQueue,
} from "./queueWait.ts";
import { isAutomaticCompletionRun, queuedRunsInDeliveryOrder } from "./queuedRunOrder.ts";

interface WorktreeSetupProjection {
  readonly thread: Pick<OrchestrationV2ThreadProjection["thread"], "worktreePath">;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
}

/**
 * The run whose worktree setup failed or was stopped, while the thread still has no worktree.
 * It keeps the queue held, so queued messages cannot start in the project checkout.
 * A run that started had its worktree, so ending it later is not a failed setup.
 */
export function pendingWorktreeSetupRun(
  projection: WorktreeSetupProjection,
): OrchestrationV2Run | undefined {
  if (projection.thread.worktreePath !== null) return undefined;
  return projection.runs.findLast(
    (run) =>
      (run.status === "failed" || run.status === "interrupted") &&
      run.startedAt === null &&
      run.workspacePreparation?.type === "worktree",
  );
}

/** The held runs that a new message from a person releases. */
export function heldRunsReleasedBySend(
  projection: WorktreeSetupProjection,
): ReadonlyArray<OrchestrationV2Run> {
  return pendingWorktreeSetupRun(projection) === undefined
    ? projection.runs.filter((run) => run.status === "queued" && run.queueHeld === true)
    : [];
}

/** What lets the queue go on. Everything but `resume` has to come before the server can resume it. */
export type QueueReleaseStep =
  | { readonly kind: "resume" }
  | { readonly kind: "continue_limited_run"; readonly runId: RunId }
  | { readonly kind: "retry_worktree"; readonly runId: RunId }
  | { readonly kind: "restore_workspace" }
  | { readonly kind: "enable_provider"; readonly providerInstanceId: ProviderInstanceId }
  | { readonly kind: "end_background_work" };

/** What the projection does not hold. A fact left out reports no step that would need it. */
export interface QueueHoldFacts {
  readonly now: DateTime.Utc;
  readonly workspaceMissing?: boolean;
  readonly isProviderDisabled?: (instanceId: ProviderInstanceId) => boolean;
  readonly hasBackgroundWork?: () => boolean;
  /** Whether both instances run over one native history, so a switch resumes the session's thread. */
  readonly sharesNativeThread?: (from: ProviderInstanceId, to: ProviderInstanceId) => boolean;
}

type QueueHoldProjection = QueueWaitProjection &
  WorktreeSetupProjection & {
    readonly thread: Pick<OrchestrationV2ThreadProjection["thread"], "activeProviderThreadId">;
    readonly providerThreads: ReadonlyArray<
      Pick<
        OrchestrationV2ThreadProjection["providerThreads"][number],
        | "id"
        | "providerInstanceId"
        | "providerSessionId"
        | "ownerNodeId"
        | "firstRunOrdinal"
        | "lastRunOrdinal"
        | "pendingBackgroundTasks"
      >
    >;
    readonly providerSessions: ReadonlyArray<
      Pick<
        OrchestrationV2ThreadProjection["providerSessions"][number],
        "id" | "providerInstanceId" | "status" | "updatedAt" | "capabilities"
      >
    >;
  };

/** Where a queued run starts from. The run before it moves this, so only the first starts from the thread's own. */
interface QueuePosition {
  /** The thread's selection, which a run that follows the thread takes. */
  readonly selection: ModelSelection;
  /** The instance whose session holds the conversation. The picker can be ahead of it. */
  readonly sessionInstanceId: ProviderInstanceId | undefined;
  /** The instances that a restart cannot leave: the session it would end or resume still works. */
  readonly workInstanceIds: ReadonlyArray<ProviderInstanceId>;
}

function isScheduledFreshRun(
  { messages }: Pick<QueueHoldProjection, "messages">,
  run: OrchestrationV2Run,
): boolean {
  return (
    run.freshContext === true &&
    messages.find(({ id }) => id === run.userMessageId)?.scheduledTaskId !== undefined
  );
}

/**
 * The provider thread that a message continues. A schedule's fresh run is a side conversation, so
 * while its thread is the active one the conversation is the latest other thread since a person's
 * last fresh start.
 */
function conversationThread(
  projection: QueueHoldProjection,
): QueueHoldProjection["providerThreads"][number] | undefined {
  const { thread, providerThreads, runs } = projection;
  const active = providerThreads.find(({ id }) => id === thread.activeProviderThreadId);
  const isSideConversation = ({ firstRunOrdinal }: (typeof providerThreads)[number]) =>
    runs.some((run) => run.ordinal === firstRunOrdinal && isScheduledFreshRun(projection, run));
  if (active === undefined || !isSideConversation(active)) return active;
  const freshStart = runs.findLast(
    (run) =>
      run.freshContext === true &&
      run.startedAt !== null &&
      run.status !== "rolled_back" &&
      !isScheduledFreshRun(projection, run),
  );
  return (
    providerThreads
      .filter(
        (candidate) =>
          candidate.ownerNodeId === null &&
          candidate.lastRunOrdinal !== null &&
          (candidate.firstRunOrdinal ?? 0) >= (freshStart?.ordinal ?? 0) &&
          !isSideConversation(candidate),
      )
      .toSorted((left, right) => (right.lastRunOrdinal ?? 0) - (left.lastRunOrdinal ?? 0))[0] ??
    active
  );
}

function threadPosition(projection: QueueHoldProjection): QueuePosition {
  const { thread, providerThreads } = projection;
  const conversation = conversationThread(projection);
  const instanceIds = [
    thread.modelSelection.instanceId,
    ...(conversation === undefined ? [] : [conversation.providerInstanceId]),
  ];
  const sessions = projection.providerSessions.filter(isLiveProviderSession);
  const busySessions = sessions.filter(({ id }) =>
    providerThreads.some(
      ({ providerSessionId, pendingBackgroundTasks }) =>
        providerSessionId === id && (pendingBackgroundTasks?.length ?? 0) > 0,
    ),
  );
  return {
    selection: thread.modelSelection,
    sessionInstanceId: conversation?.providerInstanceId,
    // Work without a roster is not placed, so either of the thread's instances can have it.
    workInstanceIds:
      busySessions.length === 0
        ? instanceIds
        : instanceIds.filter((instanceId) => {
            const newest = sessions
              .filter(({ providerInstanceId }) => providerInstanceId === instanceId)
              .toSorted(
                (left, right) =>
                  DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
              )[0];
            return busySessions.some(
              ({ id, providerInstanceId }) =>
                id === newest?.id ||
                (id === conversation?.providerSessionId && providerInstanceId === instanceId),
            );
          }),
  };
}

function selectionAt(
  { thread, messages }: QueueHoldProjection,
  run: OrchestrationV2Run,
  { selection }: QueuePosition,
): ModelSelection {
  return queuedRunModelSelection(
    { messages, thread: { ...thread, modelSelection: selection } },
    run,
  );
}

/** The instance that the server switches the run from. A run that follows the thread can find the picker ahead of its session. */
function instanceLeftBy(
  { messages }: QueueHoldProjection,
  run: OrchestrationV2Run,
  { selection, sessionInstanceId }: QueuePosition,
): ProviderInstanceId | undefined {
  return followsCurrentConversation(messages.find(({ id }) => id === run.userMessageId))
    ? sessionInstanceId
    : selection.instanceId;
}

/**
 * Whether work on the instance can still hold a move after a person's fresh run, which starts the
 * conversation in another native thread. The run ends each session that its own switch replaces.
 * Any other session that serves one thread is left behind with its work; one that serves several
 * serves the new conversation too.
 */
function holdsAfterFreshRun(
  { providerSessions }: QueueHoldProjection,
  instanceId: ProviderInstanceId,
  from: ProviderInstanceId | undefined,
  target: ProviderInstanceId,
  sharesNativeThread: QueueHoldFacts["sharesNativeThread"],
): boolean {
  const replaced =
    from !== undefined &&
    from !== target &&
    (sharesNativeThread?.(from, target) === true ? instanceId === from : instanceId !== target);
  return (
    !replaced &&
    !providerSessions.some(
      (session) =>
        session.providerInstanceId === instanceId &&
        !session.capabilities.sessions.supportsMultipleProviderThreadsPerSession,
    )
  );
}

function positionAfter(
  projection: QueueHoldProjection,
  run: OrchestrationV2Run,
  position: QueuePosition,
  sharesNativeThread: QueueHoldFacts["sharesNativeThread"],
): QueuePosition {
  const selection = selectionAt(projection, run, position);
  // A schedule's fresh run is a side conversation: the thread's own stays where it was, still busy.
  if (isScheduledFreshRun(projection, run)) return { ...position, selection };
  const { instanceId } = selection;
  const from = instanceLeftBy(projection, run, position);
  return {
    selection,
    sessionInstanceId: instanceId,
    workInstanceIds:
      run.freshContext === true
        ? position.workInstanceIds.filter((id) =>
            holdsAfterFreshRun(projection, id, from, instanceId, sharesNativeThread),
          )
        : position.workInstanceIds,
  };
}

/**
 * Whether starting the run ends a busy session to resume its native thread on another instance,
 * which has to wait for its background work. A provider with its own history gets a session beside
 * the busy one, and no adapter restarts a session for another model of the same instance.
 */
function restartsBusySession(
  projection: QueueHoldProjection,
  run: OrchestrationV2Run,
  position: QueuePosition,
  sharesNativeThread: QueueHoldFacts["sharesNativeThread"],
): boolean {
  if (run.freshContext === true) return false;
  const { instanceId } = selectionAt(projection, run, position);
  const current = instanceLeftBy(projection, run, position);
  if (
    current === undefined ||
    current === instanceId ||
    sharesNativeThread?.(current, instanceId) !== true
  ) {
    return false;
  }
  return [current, position.sessionInstanceId].some(
    (id) => id !== undefined && position.workInstanceIds.includes(id),
  );
}

/**
 * Why the server would hold the queue again at this run, though it accepts a resume or a send.
 * The tasks a thread lists are not exactly what keeps its session busy, so they count only for a
 * run that the server has already held for them.
 */
function reheldAt(
  projection: QueueHoldProjection,
  run: OrchestrationV2Run,
  position: QueuePosition,
  facts: Omit<QueueHoldFacts, "now">,
): Extract<QueueReleaseStep, { kind: "enable_provider" | "end_background_work" }> | null {
  const { instanceId } = selectionAt(projection, run, position);
  if (facts.isProviderDisabled?.(instanceId) === true) {
    return { kind: "enable_provider", providerInstanceId: instanceId };
  }
  return queueHoldCauseOf(run) === "background_work" &&
    restartsBusySession(projection, run, position, facts.sharesNativeThread) &&
    facts.hasBackgroundWork?.() === true
    ? { kind: "end_background_work" }
    : null;
}

/** Those of the runs that a send releases which then start, in order: a run held again keeps the rest. */
export function heldRunsStartedBySend(
  projection: QueueHoldProjection,
  facts: Omit<QueueHoldFacts, "now">,
): ReadonlyArray<OrchestrationV2Run> {
  const released = new Set(heldRunsReleasedBySend(projection));
  if (released.size === 0) return [];
  const started: Array<OrchestrationV2Run> = [];
  let position = threadPosition(projection);
  for (const run of queuedRunsInDeliveryOrder(projection)) {
    if (reheldAt(projection, run, position, facts) !== null) break;
    if (released.has(run)) started.push(run);
    position = positionAfter(projection, run, position, facts.sharesNativeThread);
  }
  return started;
}

export interface QueueHold {
  /** A usage limit holds no run: the queue waits until the limited run is continued. */
  readonly reason: "held" | "usage_limit";
  /** Null when no cause was recorded, or this build does not know it. */
  readonly cause: QueueHoldCause | null;
  /** How many messages wait, without the automatic notices among them. */
  readonly messageCount: number;
  readonly step: QueueReleaseStep;
}

/**
 * Why the queue of a thread with nothing running does not go on by itself, and what a person has
 * to do. Null while something runs, or when nothing in the queue waits for a person.
 *
 * The step comes from the thread's state, not from the recorded cause: a hold after a restart can
 * need its worktree first, and a disabled provider can have been enabled since.
 */
export function describeQueueHold(
  projection: QueueHoldProjection,
  facts: QueueHoldFacts,
): QueueHold | null {
  if (threadQueueBlock(projection) !== null) return null;
  const queued = queuedRunsInDeliveryOrder(projection);
  const next = queued[0];
  if (next === undefined) return null;
  const { instanceId } = queuedRunModelSelection(projection, next);
  const held = queued.filter((run) => run.queueHeld === true);
  // Without a time, as the server judges a resume: a run on another provider since lifts the limit.
  const refusedByLimit = usageLimitHoldsQueue(projection, instanceId);
  if (
    held.length === 0 &&
    !refusedByLimit &&
    !usageLimitHoldsQueue(projection, instanceId, facts.now)
  ) {
    return null;
  }
  const cause = held[0] === undefined ? null : queueHoldCauseOf(held[0]);
  const limitedRun = refusedByLimit ? latestExecutedRun(projection.runs) : null;
  const worktreeRun = pendingWorktreeSetupRun(projection);
  const releaseStep = (): QueueReleaseStep => {
    if (limitedRun !== null) return { kind: "continue_limited_run", runId: limitedRun.id };
    if (worktreeRun !== undefined) return { kind: "retry_worktree", runId: worktreeRun.id };
    if (facts.workspaceMissing === true) return { kind: "restore_workspace" };
    return reheldAt(projection, next, threadPosition(projection), facts) ?? { kind: "resume" };
  };
  return {
    reason: held.length > 0 ? "held" : "usage_limit",
    cause,
    messageCount: (held.length > 0 ? held : queued).filter(
      (run) => !isAutomaticCompletionRun(projection, run),
    ).length,
    step: releaseStep(),
  };
}
