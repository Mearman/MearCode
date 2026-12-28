import { runRanAfter } from "@t3tools/shared/orchestrationV2ThreadError";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isOrchestrationV2WorkActive,
  isProviderNativeSubagentThread,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import { SECRET_READ_LIMIT } from "@t3tools/secret-provider-core/server/driver";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type {
  ProjectionRecordField,
  ProjectionRecordFilter,
  ProjectionRecords,
  ProjectionRuntimeRecoveryState,
} from "./ProjectionStore.ts";

import * as ServerSettings from "../serverSettings.ts";
import { isNativeMaintenanceCommand } from "./CommandPolicy.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import {
  type BackgroundWorkLossCause,
  asksPerson,
  awaitingProviderThreadId,
  cancelledRosterTaskWork,
  cancelledTurnItemWork,
  continuationFailedBeforePrompt,
  continuationGivenUp,
  continuationRefusedNotice,
  cutRequestsNote,
  MAX_CONTINUATION_CHAIN,
  isAwaitedWork,
  isRestartContinuationSource,
  isRestartNoteSource,
  neverStarted,
  newerRunRan,
  restartCancelledBackgroundWorkNote,
  restartContinuationBlockReason,
  restartContinuationNote,
} from "./RestartBackgroundNote.ts";

const CONTINUE_PROMPT =
  "Continue where you left off. Your last turn was cut short, so a command or other action it started may have finished or may still be running. Before you repeat one that changes state, confirm it did not take effect and is not still running; if you cannot tell, say so instead of repeating it.";

const isProviderAdapterRegistryError = Schema.is(
  ProviderAdapterRegistry.ProviderAdapterRegistryV2Error,
);

/**
 * How long one attempt waits for a missing provider: a secret read, then the build that uses it. The
 * wait holds back the thread's other effects. Secret providers are read in turn, so slow ones can
 * outlast it; the read goes on without the attempt, and the retries wait for the rest.
 */
const PROVIDER_WAIT_LIMIT = Duration.sum(SECRET_READ_LIMIT, Duration.seconds(15));

const CONTINUATION_LOOP_WINDOW_MS = 5 * 60 * 1_000;

export function restartContinuationBlocked(
  ...args: Parameters<typeof restartContinuationBlockReason>
) {
  return restartContinuationBlockReason(...args) !== undefined;
}

/** A Stop from the user, or from the parent that delegated the task, that a restart cut short. */
export const restartStopRequested = Effect.fn("RestartContinuation.restartStopRequested")(
  function* <E>(
    getThreadRecords: <K extends ProjectionRecordField>(
      threadId: ThreadId,
      fields: ReadonlyArray<K>,
      filter: ProjectionRecordFilter,
    ) => Effect.Effect<ProjectionRecords<K>, E>,
    thread: Pick<ProjectionRuntimeRecoveryState["thread"], "id" | "lineage" | "forkedFrom">,
    source: Pick<OrchestrationV2Run, "id" | "delegatedTaskId">,
  ) {
    const { turnItems } = yield* getThreadRecords(thread.id, ["turnItems"], {
      turnItemRunIds: [source.id],
      turnItemTypes: ["run_interrupt_request"],
      turnItemStatuses: ["completed"],
    });
    if (turnItems.some((item) => item.runId === source.id && item.type === "run_interrupt_request"))
      return true;
    const { lineage, forkedFrom } = thread;
    const taskId =
      source.delegatedTaskId ?? (forkedFrom?.type === "node" ? forkedFrom.nodeId : undefined);
    if (
      lineage.relationshipToParent !== "subagent" ||
      lineage.parentThreadId === null ||
      taskId === undefined
    )
      return false;
    const task = (yield* getThreadRecords(lineage.parentThreadId, ["subagents"], {
      subagentIds: [taskId],
    })).subagents.find((candidate) => candidate.id === taskId);
    // A settled task no longer owns later work in its thread.
    if (
      task === undefined ||
      task.runId === null ||
      task.result !== null ||
      !isOrchestrationV2WorkActive(task.status)
    )
      return false;
    return (
      (yield* getThreadRecords(lineage.parentThreadId, ["turnItems"], {
        turnItemTypes: ["run_interrupt_request"],
        turnItemStatuses: ["completed"],
        turnItemRunIds: [task.runId],
      })).turnItems.length > 0
    );
  },
);

/**
 * The live questions that recovery keeps open. The lost provider callback cannot resume, but a new
 * user message can answer a stored question in a thread that accepts messages.
 */
export function questionsKeptByRestart(
  projection: Pick<ProjectionRuntimeRecoveryState, "thread" | "runtimeRequests" | "turnItems">,
) {
  if (isProviderNativeSubagentThread(projection.thread)) return [];
  const cards = new Map(
    projection.turnItems.flatMap((item) =>
      item.type === "user_input_request" ? [[item.requestId, item] as const] : [],
    ),
  );
  return projection.runtimeRequests.filter((request) => {
    const card = cards.get(request.id);
    return (
      request.status === "pending" &&
      request.kind === "user_input" &&
      request.responseCapability.type === "live" &&
      card?.nodeId === request.nodeId &&
      card.questions.length > 0 &&
      card.questions.every((question) => question.question.trim().length > 0)
    );
  });
}

/**
 * Whether the run waits for nothing but questions that recovery keeps open. Continued, it could
 * only ask them again, so their answer goes on with the work. Reads the state from before recovery:
 * afterwards such a question looks like one that the provider never waited on.
 */
export function waitsOnlyForKeptQuestion(
  projection: Pick<
    ProjectionRuntimeRecoveryState,
    "thread" | "nodes" | "runtimeRequests" | "turnItems"
  >,
  run: Pick<OrchestrationV2Run, "id">,
): boolean {
  const kept = new Set(questionsKeptByRestart(projection).map((request) => request.id));
  if (kept.size === 0) return false;
  const runNodeIds = new Set(
    projection.nodes.flatMap((node) => (node.runId === run.id ? [node.id] : [])),
  );
  const waits = projection.runtimeRequests.filter(
    (request) =>
      request.status === "pending" &&
      request.responseCapability.type !== "message" &&
      asksPerson(request) &&
      runNodeIds.has(request.nodeId),
  );
  return (
    waits.length > 0 &&
    waits.every((request) => kept.has(request.id)) &&
    !projection.turnItems.some(
      (item) =>
        item.type === "secret_request" && item.runId === run.id && item.secretStatus === "pending",
    )
  );
}

/** App-owned delegations continue in their own threads and report back. */
function hasOpenAwaitedWork(
  projection: Pick<ProjectionRuntimeRecoveryState, "runs" | "turnItems">,
  providerThread: ProjectionRuntimeRecoveryState["providerThreads"][number],
): boolean {
  const openItem = projection.turnItems.some((item) => {
    if (item.status !== "pending" && item.status !== "running" && item.status !== "waiting")
      return false;
    if (
      item.type === "subagent" &&
      item.origin === "app_owned" &&
      (item.childThreadId !== null || item.remoteChild !== undefined)
    )
      return false;
    const work = cancelledTurnItemWork(item);
    return (
      work !== undefined &&
      isAwaitedWork(work) &&
      awaitingProviderThreadId(item, projection.runs) === providerThread.id
    );
  });
  return (
    openItem ||
    (providerThread.ownerNodeId === null &&
      (providerThread.pendingBackgroundTasks ?? []).some((task) =>
        isAwaitedWork(cancelledRosterTaskWork(task)),
      ))
  );
}

/** Settled runs require a live session so stale crash records cannot wake them. */
export function restartContinuationRun(
  projection: Pick<
    ProjectionRuntimeRecoveryState,
    | "thread"
    | "runs"
    | "nodes"
    | "providerThreads"
    | "providerSessions"
    | "providerTurns"
    | "runtimeRequests"
    | "turnItems"
  >,
  now: DateTime.Utc,
): OrchestrationV2Run | undefined {
  const run = projection.runs.reduce<OrchestrationV2Run | undefined>(
    (latest, candidate) =>
      candidate.status !== "queued" &&
      !neverStarted(candidate) &&
      (!latest || runRanAfter(candidate, latest))
        ? candidate
        : latest,
    undefined,
  );
  if (!run) return;
  const preparedContinuation =
    run.status === "starting" && run.restartContinuationOfRunId !== undefined;
  const settled = run.status === "completed" || run.status === "waiting";
  if (run.status !== "running" && !preparedContinuation && !settled) return;
  if (restartContinuationBlocked(projection, run, now, settled)) return;
  if (waitsOnlyForKeptQuestion(projection, run)) return;
  const liveTurnRequired = !preparedContinuation && !settled;
  if (projection.thread.providerInstanceId !== run.providerInstanceId) return;
  const providerThread = projection.providerThreads.find(
    (thread) => thread.id === run.providerThreadId,
  );
  if (
    !providerThread ||
    providerThread.appThreadId !== projection.thread.id ||
    providerThread.ownerNodeId !== null ||
    providerThread.providerInstanceId !== run.providerInstanceId ||
    providerThread.nativeThreadRef?.nativeId == null ||
    providerThread.nativeThreadRef.strength !== "strong" ||
    providerThread.nativeThreadRef.driver !== providerThread.driver ||
    (liveTurnRequired && providerThread.status !== "active") ||
    providerThread.status === "closed" ||
    providerThread.status === "archived"
  )
    return;
  const session = projection.providerSessions.find(
    (candidate) => candidate.id === providerThread.providerSessionId,
  );
  // Adapters remain ready during turns; only stopped or failed sessions rule out liveness. A
  // turn still unfinished on one died with it before the end was stored, so it is continued too.
  if (
    session === undefined ||
    session.providerInstanceId !== run.providerInstanceId ||
    session.driver !== providerThread.driver ||
    (settled && (session.status === "stopped" || session.status === "error"))
  )
    return;
  if (settled) return hasOpenAwaitedWork(projection, providerThread) ? run : undefined;
  if (
    liveTurnRequired &&
    !projection.providerTurns.some(
      (turn) =>
        turn.providerThreadId === providerThread.id &&
        turn.runAttemptId === run.activeAttemptId &&
        turn.status === "running",
    )
  )
    return;
  return run;
}

interface RestartContinuationInput {
  readonly threadId: ThreadId;
  readonly sourceRunId: RunId;
  readonly processLossCount?: number;
  readonly cause?: BackgroundWorkLossCause;
  /** False on the last attempt, whose failure leaves the turn cut. */
  readonly willRetry: boolean;
}

/** The turn to continue, or undefined when it is not: a turn left cut has then said why. */
const readContinuation = Effect.fn("RestartContinuation.readContinuation")(function* (
  input: RestartContinuationInput,
) {
  const ids = { threadId: input.threadId, sourceRunId: input.sourceRunId };
  const skip = (reason: string) =>
    Effect.logInfo("orchestration-v2.restart-continuation.skipped", { ...ids, reason });
  const settings = yield* ServerSettings.ServerSettingsService;
  const enabled = yield* settings.getSettingsWithoutSecrets.pipe(Effect.orElseSucceed(() => null));
  if (!enabled) return yield* skip("settings-unavailable");
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const messageId = MessageId.make(`message:restart-continuation:${input.sourceRunId}`);
  const projection = yield* threads.getThreadRecords(
    input.threadId,
    ["messages", "runs", "providerTurns", "attempts", "runtimeRequests", "turnItems"],
    { messageIds: [messageId], turnItemTypes: ["secret_request"] },
  );
  if (
    !resolveProjectSettings(enabled, projection.thread.projectId).settings
      .continueThreadsAfterServerUpdate
  )
    return yield* skip("disabled");
  if (projection.messages.some((message) => message.id === messageId))
    return yield* skip("already-dispatched");
  const source = projection.runs.find((run) => run.id === input.sourceRunId);
  if (!source) return yield* skip("source-not-found");
  // A turn that stays cut says why in its thread, which every client shows. A turn that had
  // already finished was not cut, so only its background work is left unrestarted, unsaid.
  // A retry's source is the failed continuation, so this reads back to the turn it continues.
  const { settled } = restartContinuationNote(
    source,
    projection.runs,
    projection.providerTurns,
    projection.attempts,
  );
  const refuse = Effect.fn("RestartContinuation.refuse")(function* (reason: string) {
    const message = settled ? undefined : continuationRefusedNotice(reason);
    if (message !== undefined)
      yield* threads.noteContinuationRefused({
        ...ids,
        message,
        givenUp: continuationGivenUp(reason),
      });
    yield* skip(reason);
  });
  if (
    !isRestartContinuationSource(source, projection.providerTurns) &&
    !continuationFailedBeforePrompt(source, projection.providerTurns)
  )
    return yield* skip("source-ineligible");
  const reason = restartContinuationBlockReason(
    projection,
    source,
    yield* DateTime.now,
    isRestartNoteSource(source, projection.providerTurns),
  );
  // A Stop is named over whatever else holds the turn: a stopped thread also settles.
  if (yield* restartStopRequested(threads.getThreadRecords, projection.thread, source))
    return yield* refuse("stop-requested");
  if (reason) return yield* refuse(reason);
  if (newerRunRan(projection.runs, source)) return yield* skip("newer-run");
  if (projection.thread.providerInstanceId !== source.providerInstanceId)
    return yield* refuse("provider-changed");
  // A turn that keeps crashing the server would otherwise restart it forever.
  let chainLength = 0;
  const loopWindowStart =
    DateTime.toEpochMillis(source.completedAt ?? source.requestedAt) - CONTINUATION_LOOP_WINDOW_MS;
  for (
    let run: OrchestrationV2Run | undefined = source;
    run?.restartContinuationOfRunId !== undefined && chainLength < MAX_CONTINUATION_CHAIN;
    run = projection.runs.find((candidate) => candidate.id === run?.restartContinuationOfRunId)
  ) {
    if (DateTime.toEpochMillis(run.requestedAt) < loopWindowStart) break;
    chainLength += 1;
  }
  if (
    input.processLossCount === undefined
      ? chainLength >= MAX_CONTINUATION_CHAIN
      : input.processLossCount > MAX_CONTINUATION_CHAIN
  ) {
    return yield* refuse("restart-limit");
  }
  const sourceMessage = (yield* threads.getThreadRecords(input.threadId, ["messages"], {
    messageIds: [source.userMessageId],
  })).messages.find((message) => message.id === source.userMessageId);
  if (sourceMessage !== undefined && isNativeMaintenanceCommand(sourceMessage))
    return yield* skip("maintenance-command");
  const { instanceId } = source.modelSelection;
  if (!resolveProjectProviderInstanceEnabled(enabled, projection.thread.projectId, instanceId))
    return yield* refuse("instance-disabled");
  return { source, projection, messageId, refuse, skip };
});

/** Says in the thread that a turn stays cut after the last attempt to continue it failed. */
const explainFailedContinuation = Effect.fn("RestartContinuation.explainFailedContinuation")(
  function* (input: RestartContinuationInput, cause: Cause.Cause<unknown>) {
    const continuation = yield* readContinuation(input);
    if (continuation === undefined) return;
    yield* continuation.refuse(
      isProviderAdapterRegistryError(Option.getOrUndefined(Cause.findErrorOption(cause)))
        ? "provider-unavailable"
        : "start-failed",
    );
  },
);

/**
 * A Stop, archive, settle or snooze can come between the read and the dispatch, which then accepts
 * the command without a run. That receipt answers every later attempt, so the turn stays cut.
 */
const explainUncreatedRun = Effect.fn("RestartContinuation.explainUncreatedRun")(function* (
  input: RestartContinuationInput,
) {
  const continuation = yield* readContinuation(input);
  if (continuation !== undefined) yield* continuation.refuse("start-failed");
});

/** Fails when an attempt should be retried. The last one says in the thread why it gave up, and fails only if it cannot. */
export const continueRestartedRun = Effect.fn("RestartContinuation.continueRestartedRun")(
  function* (input: RestartContinuationInput) {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const providerAdapters = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
    // A turn that will not be continued must not hold the thread's other effects for the wait.
    const eligible = yield* readContinuation(input);
    if (eligible === undefined) return;
    const { instanceId } = eligible.source.modelSelection;
    yield* providerAdapters
      .awaitInstance(instanceId)
      .pipe(Effect.timeoutOption(PROVIDER_WAIT_LIMIT));
    // Read again, so that a Stop or a change made during the wait still counts.
    const continuation = yield* readContinuation(input);
    if (continuation === undefined) return;
    const { source, projection, messageId, refuse, skip } = continuation;
    // Dispatching without an adapter stores a rejected receipt, which every later attempt replays.
    yield* providerAdapters.get(instanceId);
    const note = restartContinuationNote(
      source,
      projection.runs,
      projection.providerTurns,
      projection.attempts,
    );
    const noteText =
      note.work.length === 0
        ? undefined
        : restartCancelledBackgroundWorkNote(note.work, input.cause);
    const text = [
      noteText,
      cutRequestsNote(source, projection),
      note.settled && noteText !== undefined ? undefined : CONTINUE_PROMPT,
    ]
      .filter((part) => part !== undefined)
      .join("\n\n");
    yield* threads
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`command:restart-continuation:${input.sourceRunId}`),
        threadId: input.threadId,
        messageId,
        text,
        notification: {
          source: { kind: "system" },
          outcome: "updated",
          summary:
            input.cause === "provider_exit"
              ? note.settled
                ? "The agent runtime exited and stopped background work"
                : "The agent runtime exited and T3 Code resumed this turn"
              : note.settled
                ? "T3 Code restarted and stopped background work"
                : "T3 Code restarted and resumed this turn",
          detail: text,
        },
        attachments: [],
        modelSelection: source.modelSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "server",
        restartContinuationOfRunId: input.sourceRunId,
      })
      .pipe(
        Effect.flatMap(({ storedEvents, replayed }) => {
          const created = storedEvents.find(
            ({ event }) =>
              event.type === "run.created" &&
              event.payload.restartContinuationOfRunId === source.id,
          );
          if (!created) return explainUncreatedRun(input);
          if (replayed) return skip("command-replayed");
          return Effect.logInfo("orchestration-v2.restart-continuation.dispatched", {
            threadId: input.threadId,
            sourceRunId: input.sourceRunId,
            runId: created.event.runId,
          });
        }),
        // Disabled instances, and threads above a policy ceiling, cannot resume; still run success
        // cleanup so delegated children recover without futile retries.
        Effect.catchTags({
          ThreadManagementProviderInstanceDisabledError: () => refuse("instance-disabled"),
          OrchestratorRuntimeModeAboveCeilingError: () => refuse("above-ceiling"),
        }),
      );
  },
  // Declined child continuations still owe parent results; existing continuation runs settle them instead.
  (effect, input) =>
    effect.pipe(
      // Once explained, giving up is a refusal like any other, with the same cleanup.
      Effect.catchCauseIf(
        (cause) => !input.willRetry && !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning("orchestration-v2.restart-continuation.gave-up", {
            threadId: input.threadId,
            sourceRunId: input.sourceRunId,
            cause,
          }).pipe(Effect.andThen(explainFailedContinuation(input, cause))),
      ),
      Effect.andThen(
        Effect.gen(function* () {
          const threads = yield* ThreadManagementService.ThreadManagementService;
          yield* threads.recoverDelegatedTask(input.threadId, { sourceRunId: input.sourceRunId });
        }),
      ),
    ),
);
