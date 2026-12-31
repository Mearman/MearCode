import type { ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

type Prompt = Extract<OrchestrationV2TurnItem, { type: "user_message" }>;
type PromptIndex = { byRun: Map<string, Prompt>; byMessage: Map<string, Prompt> };
/** Only prompts are read, so a client may pass turn items it has trimmed. */
type ConversationTurnItems = ReadonlyArray<
  Prompt | { readonly type: Exclude<OrchestrationV2TurnItem["type"], Prompt["type"]> }
>;

type ConversationMessages = ReadonlyArray<
  Pick<
    OrchestrationV2ConversationMessage,
    "id" | "runId" | "role" | "createdAt" | "scheduledTaskId"
  >
>;

/** What tells which runs and provider threads belong to the thread's conversation. */
export interface ConversationRuns {
  readonly runs: ReadonlyArray<
    Pick<
      OrchestrationV2Run,
      | "id"
      | "ordinal"
      | "status"
      | "startedAt"
      | "freshContext"
      | "userMessageId"
      | "restartContinuationOfRunId"
    >
  >;
  readonly turnItems: ConversationTurnItems;
  /** Names the schedule of a run whose first prompt is older than the turn items a client loaded. */
  readonly messages?: ConversationMessages;
}

export type ConversationProviderThread = Pick<
  OrchestrationV2ProviderThread,
  "id" | "appThreadId" | "ownerNodeId" | "firstRunOrdinal" | "lastRunOrdinal"
>;

// Projection turnItems arrays are replaced rather than mutated in place, so each list is indexed once.
const promptIndexes = new WeakMap<ConversationTurnItems, PromptIndex>();

/** Unstarted runs have no lost work to continue, except prepared continuations carrying a source run. */
export function neverStarted(
  run: Pick<OrchestrationV2Run, "startedAt" | "restartContinuationOfRunId">,
): boolean {
  return run.startedAt === null && run.restartContinuationOfRunId === undefined;
}

/** Restart-cancelled unstarted runs supersede nothing; user-stopped unstarted runs do. */
export function cancelledBeforeStart(
  run: Pick<OrchestrationV2Run, "status" | "startedAt" | "restartContinuationOfRunId">,
): boolean {
  return run.status === "cancelled" && neverStarted(run);
}

/** A message removed from the queue, or a restart's continuation stopped before it started. */
export function removedBeforeStart(run: Pick<OrchestrationV2Run, "status" | "startedAt">): boolean {
  return run.status === "cancelled" && run.startedAt === null;
}

/** Whether an interrupt's result answers `request`. A run keeps the result of an earlier Stop. */
export function answersInterrupt(
  result: Pick<OrchestrationV2TurnItem, "updatedAt">,
  request: Pick<OrchestrationV2TurnItem, "startedAt" | "updatedAt">,
): boolean {
  return DateTime.isGreaterThanOrEqualTo(result.updatedAt, request.startedAt ?? request.updatedAt);
}

/**
 * The run that Stop and Force stop act on while none is active, and that shows whether the provider
 * answered. Queued and removed runs never reached a provider.
 */
export function idleStopRun<
  Run extends Pick<OrchestrationV2Run, "ordinal" | "status" | "startedAt">,
>(runs: ReadonlyArray<Run>): Run | undefined {
  let latest: Run | undefined;
  for (const run of runs) {
    if (run.status === "queued" || removedBeforeStart(run)) continue;
    if (latest === undefined || run.ordinal > latest.ordinal) latest = run;
  }
  return latest;
}

/** The user message a run began with. A steering restart points `userMessageId` at the steer. */
export function firstRunMessage<Message extends ConversationMessages[number]>(
  run: Pick<OrchestrationV2Run, "id" | "userMessageId">,
  messages: ReadonlyArray<Message>,
): Message | undefined {
  return messages
    .filter(
      (message) =>
        message.role === "user" && (message.runId === run.id || message.id === run.userMessageId),
    )
    .sort(
      (left, right) =>
        DateTime.toEpochMillis(left.createdAt) - DateTime.toEpochMillis(right.createdAt),
    )[0];
}

/** A fresh-session schedule run starts a side conversation; the thread's own one continues past it. */
export function isScheduledFreshRun(
  run: Pick<OrchestrationV2Run, "id" | "freshContext" | "userMessageId">,
  turnItems: ConversationTurnItems,
  messages?: ConversationMessages,
): boolean {
  return run.freshContext === true && scheduledRunTaskId(run, turnItems, messages) !== undefined;
}

/** The schedule that sent the run's prompt, when one did. */
export function scheduledRunTaskId(
  run: Pick<OrchestrationV2Run, "id" | "userMessageId">,
  turnItems: ConversationTurnItems,
  messages?: ConversationMessages,
): ScheduledTaskId | undefined {
  // A steering restart replaces userMessageId; the run's first prompt still records its origin.
  // A command read loads these prompts for every fresh-context run and the thread's first run.
  let index = promptIndexes.get(turnItems);
  if (index === undefined) {
    index = { byRun: new Map(), byMessage: new Map() };
    for (const item of turnItems) {
      if (item.type !== "user_message") continue;
      // A notification can start the run, leaving a steer as its first user message.
      if (item.inputIntent !== "turn_start" && item.inputIntent !== "queued_turn") continue;
      if (item.runId !== null) {
        const first = index.byRun.get(item.runId);
        if (first === undefined || item.ordinal < first.ordinal) index.byRun.set(item.runId, item);
      }
      if (!index.byMessage.has(item.messageId)) index.byMessage.set(item.messageId, item);
    }
    promptIndexes.set(turnItems, index);
  }
  const prompt = index.byRun.get(run.id) ?? index.byMessage.get(run.userMessageId);
  if (prompt !== undefined || messages === undefined) return prompt?.scheduledTaskId;
  return firstRunMessage(run, messages)?.scheduledTaskId;
}

/** Ordinal of the latest started, not rolled back, fresh-context run. Runs before it never reach a provider again. */
export function contextBoundaryOrdinal(projection: ConversationRuns): number {
  let boundary = 0;
  for (const run of projection.runs) {
    if (
      run.freshContext === true &&
      run.status !== "queued" &&
      run.status !== "rolled_back" &&
      !cancelledBeforeStart(run) &&
      run.ordinal > boundary &&
      !isScheduledFreshRun(run, projection.turnItems, projection.messages)
    ) {
      boundary = run.ordinal;
    }
  }
  return boundary;
}

/** Threads with no started run (imported, or reserved by another queued run) never cross it. */
export function providerThreadPredatesBoundary(
  providerThread: Pick<OrchestrationV2ProviderThread, "firstRunOrdinal">,
  boundary: number,
): boolean {
  return (
    boundary > 0 &&
    (providerThread.firstRunOrdinal === null || providerThread.firstRunOrdinal < boundary)
  );
}

/** The private session of a fresh-session schedule run, which never saw the thread's conversation. */
export function startedByScheduledFreshRun(
  projection: ConversationRuns,
  providerThread: Pick<OrchestrationV2ProviderThread, "firstRunOrdinal" | "lastRunOrdinal">,
): boolean {
  const { runs, turnItems, messages } = projection;
  return runs.some(
    (run) =>
      run.ordinal === providerThread.firstRunOrdinal &&
      (isScheduledFreshRun(run, turnItems, messages) ||
        // A fresh-session schedule that launched the thread sent its first run without freshContext;
        // once another run continued that session, it is the thread's conversation.
        (run.ordinal === 1 &&
          providerThread.lastRunOrdinal === run.ordinal &&
          runs.some(
            (other) =>
              other.status !== "queued" &&
              !cancelledBeforeStart(other) &&
              isScheduledFreshRun(other, turnItems, messages) &&
              scheduledRunTaskId(other, turnItems, messages) ===
                scheduledRunTaskId(run, turnItems, messages),
          ))),
  );
}

/** The provider thread a message continues: the active one, unless a fresh-session schedule run started it or it predates the latest fresh start. */
export function conversationProviderThread<Thread extends ConversationProviderThread>(
  projection: ConversationRuns & {
    readonly thread: Pick<OrchestrationV2AppThread, "id" | "activeProviderThreadId">;
    readonly providerThreads: ReadonlyArray<Thread>;
  },
): Thread | undefined {
  const active = projection.providerThreads.find(
    (candidate) => candidate.id === projection.thread.activeProviderThreadId,
  );
  if (active === undefined) return active;
  const boundary = contextBoundaryOrdinal(projection);
  // A pre-clear session that is still alive (background work) can become active again on its updates.
  if (
    !startedByScheduledFreshRun(projection, active) &&
    !providerThreadPredatesBoundary(active, boundary)
  ) {
    return active;
  }
  return (
    projection.providerThreads
      .filter(
        (candidate) =>
          candidate.appThreadId === projection.thread.id &&
          candidate.ownerNodeId === null &&
          candidate.lastRunOrdinal !== null &&
          !providerThreadPredatesBoundary(candidate, boundary) &&
          !startedByScheduledFreshRun(projection, candidate),
      )
      .sort((left, right) => (right.lastRunOrdinal ?? 0) - (left.lastRunOrdinal ?? 0))[0] ?? active
  );
}
