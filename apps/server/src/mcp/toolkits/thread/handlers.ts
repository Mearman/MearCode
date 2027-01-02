import { graphemePrefixByCodePoints } from "@t3tools/shared/graphemes";

import {
  type CommandId,
  MessageId,
  type RuntimeRequestId,
  type RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  missingWorkspacePath,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2Command,
  type ThreadRelayedQuestion,
} from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { ProviderUserInputAnswers } from "@t3tools/contracts/providerPolicy";
import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { modelSelectionCommandType } from "@t3tools/shared/model";
import { topOfPinnedRunOrderKey } from "@t3tools/shared/pinOrderKey";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { offsetOf } from "../../listTools.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  type DepartedCopyRule,
  dispatchFailure,
  newCommandId,
  readCaller,
  readThread,
  unavailable,
} from "../../threadAccess.ts";
import { providerOptionDescriptors, refuseAgentModePick } from "../../delegatedTaskModes.ts";
import { firstLineTitle } from "../../firstLineTitle.ts";
import {
  describeThreadQueue,
  QUEUE_RECORD_FILTER,
  QUEUE_RECORDS,
  queuePlace,
} from "../../threadQueue.ts";
import { readPendingRequests } from "../../../orchestration-v2/PendingRequestsRead.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as RemoteDelegation from "../../../peer/RemoteDelegation.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import type * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadMessageIntake from "../../../orchestration-v2/ThreadMessageIntake.ts";
import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import * as ScheduledTasks from "../../../scheduledTasks/ScheduledTaskService.ts";
import { providersShareNativeThread } from "@t3tools/shared/model";
import { isPullRequestWatchTask } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { describeQueueHold, type QueueHold } from "@t3tools/shared/queueHold";
import type { QueueEntry } from "@t3tools/shared/queueWait";
import * as DateTime from "effect/DateTime";
import { threadWorkspaceRoot } from "../../../project/threadWorkspaceRoot.ts";
import { rejectionText } from "../../../orchestration-v2/runOutput.ts";
import { ThreadToolkit } from "./tools.ts";

function cutQueuedText(text: string, limit: number) {
  const kept = graphemePrefixByCodePoints(text, limit);
  return { text: kept, truncated: kept.length < text.length };
}

export function queueEntry(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
  runId: RunId,
  limit: number,
) {
  const run = projection.runs.find((run) => run.id === runId && run.status === "queued");
  const message = projection.messages.find((message) => message.id === run?.userMessageId);
  if (run === undefined || message === undefined) return undefined;
  return { queuedRunId: run.id, ...cutQueuedText(message.text, limit) };
}
export function queueEntryDetails({ position, wait, sender, run, ahead }: QueueEntry) {
  return {
    ...queuePlace({ position, wait }),
    sender,
    queuedAt: DateTime.formatIso(run.requestedAt),
    ...(ahead.length === 0 ? {} : { noticesAhead: ahead }),
  };
}

/** Whether the folder that the thread's last run did not find is still the thread's, and still gone. */
const workspaceFolderMissing = Effect.fn("t3_queue.workspaceFolderMissing")(function* (
  shell: Pick<OrchestrationV2ThreadShell, "id" | "lastError"> | null,
) {
  const missing = missingWorkspacePath(shell?.lastError);
  if (shell === null || missing === undefined) return false;
  if ((yield* threadWorkspaceRoot(shell.id)) !== missing) return false;
  const fs = yield* FileSystem.FileSystem;
  // A folder that cannot be checked must not hide the resume.
  return !(yield* fs.exists(missing).pipe(Effect.orElseSucceed(() => true)));
});

function queueHoldDetails({ reason, cause, messageCount, step }: QueueHold) {
  return {
    reason,
    ...(cause === null ? {} : { cause }),
    messageCount,
    personMust: step.kind,
  };
}

/**
 * A search's matches in an order any first page of which has the share of message matches a search
 * of that size has: titles first, but every fifth place for a message.
 */
const pagedMatches = <Match extends { readonly source: string }>(
  matches: ReadonlyArray<Match>,
): ReadonlyArray<Match> => {
  const titles = matches.filter((match) => match.source === "title");
  const messages = matches.filter((match) => match.source !== "title");
  return matches.flatMap((_, index) => {
    const next = (index + 1) % 5 === 0 ? (messages.shift() ?? titles.shift()) : titles.shift();
    return next ?? messages.shift() ?? [];
  });
};

const dispatch = Effect.fn("mcp.dispatchThreadCommand")(function* (
  threadId: ThreadId | undefined,
  command: (common: { commandId: CommandId; threadId: ThreadId }) => OrchestrationV2Command,
) {
  const { threads, projection } = yield* readThread(threadId);
  const result = yield* threads
    .dispatch(command({ commandId: yield* newCommandId(), threadId: projection.thread.id }))
    .pipe(Effect.mapError(dispatchFailure));
  return { sequence: result.sequence };
});

/**
 * Places an agent pin at the top of the Pinned section, as a client pin is placed.
 * Without a key the sidebar sorts the pin below every keyed pin. Ordering is
 * best effort: if the index cannot be read, the pin still lands, keyless.
 */
const topOfPinnedRunKey = Effect.fn("mcp.topOfPinnedRunKey")(function* (
  threads: Pick<ThreadManagement.ThreadManagementService["Service"], "listActiveShellIndex">,
) {
  const index = yield* threads.listActiveShellIndex().pipe(Effect.orElseSucceed(() => null));
  if (index === null) return undefined;
  const pinnedKeys = index.flatMap((entry) => (entry.pinnedAt == null ? [] : [entry.pinOrderKey]));
  return topOfPinnedRunOrderKey(pinnedKeys) ?? undefined;
});

const decodeQuotedQuestionId = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String));

function unwrapQuotedQuestionId(key: string, questionIds: ReadonlySet<string>): string | undefined {
  if (key.length < 2 || !key.startsWith('"') || !key.endsWith('"')) return undefined;
  const parsed = decodeQuotedQuestionId(key);
  if (Option.isSome(parsed) && questionIds.has(parsed.value)) {
    return parsed.value;
  }
  const stripped = key.slice(1, -1);
  return questionIds.has(stripped) ? stripped : undefined;
}

/**
 * Some MCP tool-call harnesses (such as Antigravity/Gemini) wrap non-identifier object keys
 * like `"0"` or full-sentence question IDs in literal double quotes (`"\"0\""`).
 * When a key does not match a pending question ID directly, unwrap one pair of quotes if doing so
 * unambiguously matches a question ID not already answered directly.
 */
export function normalizeAnswerKeys(
  answers: ProviderUserInputAnswers,
  questionIds: ReadonlySet<string>,
): ProviderUserInputAnswers {
  const remapped = new Map<string, string>();
  const targetCounts = new Map<string, number>();

  for (const key of Object.keys(answers)) {
    if (questionIds.has(key)) continue;
    const unwrapped = unwrapQuotedQuestionId(key, questionIds);
    if (unwrapped === undefined || Object.hasOwn(answers, unwrapped)) continue;
    remapped.set(key, unwrapped);
    targetCounts.set(unwrapped, (targetCounts.get(unwrapped) ?? 0) + 1);
  }

  if (remapped.size === 0) return answers;

  let changed = false;
  const normalized = Object.fromEntries(
    Object.entries(answers).map(([key, value]) => {
      const target = remapped.get(key);
      if (target !== undefined && targetCounts.get(target) === 1) {
        changed = true;
        return [target, value] as const;
      }
      return [key, value] as const;
    }),
  );
  return changed ? normalized : answers;
}

const readQuestion = Effect.fn("mcp.readQuestion")(function* (input: {
  threadId?: ThreadId | undefined;
  requestId: RuntimeRequestId;
}) {
  const context = yield* readThread(input.threadId, ["runtimeRequests", "turnItems"], {
    turnItemRequestIds: [input.requestId],
  });
  const request = context.projection.runtimeRequests.find(
    (request) => request.id === input.requestId && request.kind === "user_input",
  );
  const item = context.projection.turnItems.find(
    (item) => item.type === "user_input_request" && item.requestId === input.requestId,
  );
  if (request === undefined || item?.type !== "user_input_request")
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "The pending user-input request was not found.",
    });
  if (request.status !== "pending")
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        request.status === "resolved"
          ? "The user-input request was already answered."
          : `The user-input request is no longer pending (${request.status}).`,
    });
  return { ...context, request, item };
});
/** Shows a pending question of another thread in the calling one. */
const relayQuestion = Effect.fn("mcp.relayQuestion")(function* (question: ThreadRelayedQuestion) {
  const { scope, threads } = yield* readCaller();
  if (scope.thread === undefined) return yield* unavailable();
  if (
    scope.thread.threadId === question.threadId &&
    scope.environmentId === question.environmentId
  ) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "This thread already shows its own question. Pass the `threadId` of another thread.",
    });
  }
  yield* threads
    .dispatch({
      type: "thread.question-relay.set",
      commandId: yield* newCommandId(),
      threadId: scope.thread.threadId,
      question,
      relayed: true,
    })
    .pipe(Effect.mapError(dispatchFailure));
  return { relayed: true as const, requestId: question.requestId };
});

/** A field the chosen action needs. `null` counts as given, as in `beforeRunId: null`. */
const required = <A>(value: A | undefined, name: string) =>
  value === undefined
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `This action needs \`${name}\`.`,
        }),
      )
    : Effect.succeed(value);
const writesThread = <P extends { readonly threadId?: ThreadId | undefined }, A, E, R>(
  handle: (params: P) => Effect.Effect<A, E, R>,
  departedCopies?: DepartedCopyRule<P>,
) => McpToolAccess.writesThreads((params: P) => [params.threadId], handle, departedCopies);

// The app lists the copy a move left here again once the thread is not there to list.
const filesThread = <P extends { readonly threadId?: ThreadId | undefined }, A, E, R>(
  handle: (params: P) => Effect.Effect<A, E, R>,
) =>
  writesThread(handle, {
    refusalHint:
      "If the thread is gone from there, the user can archive, settle or group the copy left here in the app.",
  });

// The tool is hidden while the setting is off. A call that still arrives is refused here too.
const threadGroupsOn = McpInvocationContext.McpInvocationContext.pipe(
  Effect.flatMap((scope) =>
    scope.threadGroups === true
      ? Effect.void
      : Effect.fail(
          new OrchestratorMcpFailure({
            code: "capability_denied",
            message:
              "Thread groups is off on this machine. The user can turn it on in its Settings → Labs.",
          }),
        ),
  ),
);

export const layer = McpToolAccess.toLayer(ThreadToolkit, {
  run_scheduled_task_now: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const scheduler = yield* ScheduledTasks.ScheduledTaskService;
      const { tasks } = yield* scheduler.list().pipe(Effect.mapError(unavailable));
      if (!tasks.some((task) => task.id === input.taskId))
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "The scheduled task was not found.",
        });
      const { task, threadId } = yield* scheduler
        .runNow({ id: input.taskId })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
          ),
        );
      const scope = yield* McpInvocationContext.McpInvocationContext;
      return {
        taskId: task.id,
        threadId,
        ...(threadId === null
          ? {}
          : {
              link: McpInvocationContext.threadLinkFor(scope, threadId),
            }),
        lastRunStatus:
          task.lastRunStatus === "succeeded" && (task.lastRunQueued || task.lastRunInProgress)
            ? "running"
            : task.lastRunStatus,
        ...(task.lastRunQueued ? { lastRunQueued: true } : {}),
        lastRunError: task.lastRunError,
        runCount: task.runCount,
        nextRunAt: task.nextRunAt,
      };
    }),
  ),
  t3_thread_search: McpToolAccess.readsHistory((input) =>
    Effect.gen(function* () {
      const { caller } = yield* readCaller();
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const threadSearch = yield* ThreadSearch.ThreadSearch;
      const { cursor, fields: _fields, ...search } = input;
      const found = yield* threadSearch
        .searchThreads({ ...search, projectId: input.projectId ?? caller?.projectId })
        .pipe(Effect.mapError(unavailable));
      const matches = cursor === undefined ? found.matches : pagedMatches(found.matches);
      return {
        currentThreadId: scope.thread?.threadId ?? null,
        matches: matches.map((match) => ({
          ...match,
          link: McpInvocationContext.threadLinkFor(scope, match.threadId, match.title),
        })),
      };
    }),
  ),
  t3_thread_transfer: McpToolAccess.either(
    (input) => input.action === "status",
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const { projection } = yield* readThread(input.threadId, ["contextTransfers"]);
        return {
          transfers: projection.contextTransfers.map(
            ({ id, sourceThreadId, targetThreadId, status }) => ({
              id,
              sourceThreadId,
              targetThreadId,
              status,
            }),
          ),
        };
      }),
    ),
    McpToolAccess.writesThreads(
      (input) => [input.threadId, input.targetThreadId],
      (input) =>
        Effect.gen(function* () {
          const sourcePoint = input.sourcePoint ?? { type: "latest_stable" as const };
          const { threads, projection } = yield* readThread(input.threadId);
          const commandId = yield* newCommandId();
          if (input.action === "merge_back") {
            const targetThreadId = yield* required(input.targetThreadId, "targetThreadId");
            yield* readThread(targetThreadId);
            const result = yield* threads
              .dispatch({
                type: "thread.merge_back",
                commandId,
                sourceThreadId: projection.thread.id,
                targetThreadId,
                sourcePoint,
                createdBy: "agent",
                creationSource: "mcp",
              })
              .pipe(Effect.mapError(dispatchFailure));
            return { sequence: result.sequence, targetThreadId };
          }
          const targetThreadId = ThreadId.make(`${commandId}:fork`);
          const title = firstLineTitle(input.title);
          const result = yield* threads
            .dispatch({
              type: "thread.fork",
              commandId,
              sourceThreadId: projection.thread.id,
              targetThreadId,
              sourcePoint,
              ...(title === undefined ? {} : { title }),
              createdBy: "agent",
              creationSource: "mcp",
            })
            .pipe(Effect.mapError(dispatchFailure));
          return { sequence: result.sequence, targetThreadId };
        }),
      // A fork only reads its source, and a copy that moved still has its runs.
      { accepts: (input, parameter) => input.action === "fork" && parameter === "threadId" },
    ),
  ),
  t3_thread_configure: McpToolAccess.either(
    (input) => input.modelSelection === undefined,
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const {
          projection: { thread },
        } = yield* readThread(input.threadId);
        return {
          threadId: thread.id,
          modelSelection: thread.modelSelection,
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
        };
      }),
    ),
    writesThread((input) =>
      Effect.gen(function* () {
        const modelSelection = yield* required(input.modelSelection, "modelSelection");
        const {
          threads,
          projection: { thread },
        } = yield* readThread(input.threadId);
        const providers = yield* (yield* ProviderRegistry.ProviderRegistry).getProviders;
        yield* refuseAgentModePick({
          callerRuntimeMode: (yield* readCaller()).limits.runtimeMode,
          picked: modelSelection.options,
          descriptors: providerOptionDescriptors(
            providers.find((provider) => provider.instanceId === modelSelection.instanceId),
          ),
          held:
            thread.modelSelection.instanceId === modelSelection.instanceId
              ? thread.modelSelection.options
              : undefined,
        });
        const type = modelSelectionCommandType(thread.providerInstanceId, modelSelection);
        const result = yield* threads
          .dispatch({ type, threadId: thread.id, commandId: yield* newCommandId(), modelSelection })
          .pipe(Effect.mapError(dispatchFailure));
        return { sequence: result.sequence };
      }),
    ),
  ),
  t3_pending_request: McpToolAccess.afterForwarding(
    McpToolAccess.either(
      (input) => input.action === "list" || input.action === "read",
      McpToolAccess.reads((input) =>
        Effect.gen(function* () {
          const { threads, projection } = yield* readThread(input.threadId, []);
          const pending = (requestId?: RuntimeRequestId) =>
            readPendingRequests(threads, { threadId: projection.thread.id, requestId }).pipe(
              Effect.mapError(unavailable),
            );
          if (input.action === "list") {
            const { runtimeRequests } = yield* pending();
            return {
              requestIds: runtimeRequests
                .filter((request) => request.kind === "user_input")
                .map((request) => request.id),
            };
          }
          const requestId = yield* required(input.requestId, "requestId");
          const read = yield* pending(requestId);
          const item = read.turnItems.find((item) => item.type === "user_input_request");
          if (item?.type === "user_input_request") return { requestId, questions: item.questions };
          // Not pending: the lookup that answering uses says why.
          const answered = yield* readQuestion({ threadId: input.threadId, requestId });
          return { requestId, questions: answered.item.questions };
        }),
      ),
      McpToolAccess.either(
        (input) => input.action === "respond",
        writesThread((input) =>
          Effect.gen(function* () {
            const requestId = yield* required(input.requestId, "requestId");
            const answers = yield* required(input.answers, "answers");
            const scope = yield* McpInvocationContext.McpInvocationContext;
            const answeredBy = McpInvocationContext.callerThread(scope);
            const { threads, projection, item } = yield* readQuestion({
              threadId: input.threadId,
              requestId,
            });
            const questionIds = new Set(item.questions.map((question) => question.id));
            const { sequence, storedEvents } = yield* threads
              .dispatch({
                type: "runtime-request.respond",
                threadId: projection.thread.id,
                commandId: yield* newCommandId(),
                requestId,
                answers: normalizeAnswerKeys(answers, questionIds),
                createdBy: "agent",
                creationSource: "mcp",
                ...(answeredBy === undefined ? {} : { answeredBy }),
                answerAuthor: McpInvocationContext.callerAuthor(scope),
              })
              .pipe(Effect.mapError(dispatchFailure));
            if (scope.client?.linked !== true) return { sequence };
            const events = storedEvents.map(({ event }) => event);
            const run = events.find((event) => event.type === "run.created")?.payload;
            const message = events
              .filter((event) => event.type === "message.updated")
              .find(({ payload }) => payload.id === run?.userMessageId)?.payload;
            if (run === undefined || message === undefined) return { sequence };
            return {
              sequence,
              started: { runId: run.id, status: run.status, message: message.text },
            };
          }),
        ),
        McpToolAccess.recordsForCaller((input) =>
          Effect.gen(function* () {
            const requestId = yield* required(input.requestId, "requestId");
            const { projection } = yield* readQuestion({ threadId: input.threadId, requestId });
            const scope = yield* McpInvocationContext.McpInvocationContext;
            return yield* relayQuestion({
              environmentId: scope.environmentId,
              threadId: projection.thread.id,
              requestId,
              title: projection.thread.title,
            });
          }),
        ),
      ),
    ),
    (input, environmentId, answered) =>
      Effect.gen(function* () {
        if (input.action !== "relay") {
          // The answer started its run on the other machine. Only this side can record it as a task.
          if (
            !("started" in answered) ||
            answered.started === undefined ||
            input.threadId === undefined ||
            input.requestId === undefined
          )
            return answered;
          const { runId, status, message } = answered.started;
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const remote = yield* RemoteDelegation.RemoteDelegation;
          const { taskId } = yield* remote.followUp(
            scope,
            environmentId,
            { message, answeredRequestId: input.requestId },
            {
              threadId: input.threadId,
              messageId: MessageId.make(`async-answer:${input.requestId}`),
              runId,
              status,
              delivery: status === "queued" ? "queued" : "started",
            },
          );
          return { sequence: answered.sequence, ...(taskId === undefined ? {} : { taskId }) };
        }
        const threadId = yield* required(input.threadId, "threadId");
        const requestId = yield* required(input.requestId, "requestId");
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const forwarding = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
        // The title only serves a client that cannot reach that thread, so a failed read costs little.
        const title = Option.isNone(forwarding)
          ? threadId
          : yield* forwarding.value
              .readThread(scope, environmentId, { threadId, limit: 1, runLimit: 1 })
              .pipe(
                Effect.map(({ thread }) => thread.title),
                Effect.orElseSucceed(() => threadId),
              );
        return yield* relayQuestion({ environmentId, threadId, requestId, title });
      }),
    undefined,
    // That environment only reads the question, which fails unless it is still pending. An older one can.
    (input) => (input.action === "relay" ? { ...input, action: "read" as const } : input),
  ),
  t3_submit_output: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { scope, threads } = yield* readCaller();
      if (scope.thread === undefined) return yield* unavailable();
      return yield* threads
        .submitRunOutput({
          threadId: scope.thread.threadId,
          commandId: yield* newCommandId(),
          json: input.json,
        })
        .pipe(
          Effect.mapError((error) =>
            error._tag === "ThreadManagementRunOutputRejectedError"
              ? new OrchestratorMcpFailure({
                  code: "invalid_request",
                  // The agent wrote the value, so it is told what in it did not fit.
                  message: rejectionText(error),
                })
              : unavailable(),
          ),
        );
    }),
  ),
  t3_queue: McpToolAccess.either(
    (input) => input.action === "list" || input.action === "read",
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const { threads, projection: stored } = yield* readThread(
          input.threadId,
          [...QUEUE_RECORDS, "providerThreads"],
          QUEUE_RECORD_FILTER,
        );
        const { entries, messages, isProviderDisabled } = yield* describeThreadQueue(
          threads,
          stored,
        ).pipe(Effect.mapError(unavailable));
        const projection = { ...stored, messages };
        const detailed = (entry: QueueEntry, limit: number) => {
          const base = queueEntry(projection, entry.run.id, limit);
          return base === undefined ? [] : [{ ...base, ...queueEntryDetails(entry) }];
        };
        if (input.action === "list") {
          const active = projection.runs.find((run) => run.status === "running");
          const cursor = offsetOf(input.cursor);
          const end = cursor + (input.limit ?? 20);
          const shell = yield* threads
            .getThreadShell(projection.thread.id)
            .pipe(Effect.mapError(unavailable));
          const providers = yield* (yield* ProviderRegistry.ProviderRegistry).getProviders;
          const hold = describeQueueHold(projection, {
            now: yield* DateTime.now,
            isProviderDisabled,
            sharesNativeThread: (from, to) => providersShareNativeThread(providers, from, to),
            workspaceMissing: yield* workspaceFolderMissing(shell),
            // A watched pull request keeps no provider session busy, so it does not hold the queue.
            hasBackgroundWork: () =>
              (shell?.pendingBackgroundTasks ?? []).some((task) => !isPullRequestWatchTask(task)),
          });
          return {
            ...(hold === null ? {} : { hold: queueHoldDetails(hold) }),
            ...(active?.activeAttemptId
              ? { targetRunId: active.id, restartForSkillAttemptId: active.activeAttemptId }
              : {}),
            items: entries.slice(cursor, end).flatMap((entry) => detailed(entry, 1000)),
            nextCursor: end < entries.length ? end : null,
          };
        }
        const queuedRunId = yield* required(input.queuedRunId, "queuedRunId");
        const [found] = entries
          .filter((entry) => entry.run.id === queuedRunId)
          .flatMap((entry) => detailed(entry, 16000));
        return (
          found ??
          (yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "The queued message was not found.",
          }))
        );
      }),
    ),
    writesThread((input) =>
      Effect.gen(function* () {
        const runId = yield* required(input.queuedRunId, "queuedRunId");
        switch (input.action) {
          case "edit": {
            const text = yield* required(input.text, "text");
            const { threads, projection } = yield* readThread(input.threadId);
            // An agent must not turn a person's queued message into a provider sign-out.
            const command = yield* ThreadMessageIntake.withQueuedAttachmentsOnSignOutText({
              type: "queued-run.edit",
              commandId: yield* newCommandId(),
              threadId: projection.thread.id,
              runId,
              text,
            }).pipe(
              Effect.mapError((error) =>
                error._tag === "EnvironmentAuthorizationError"
                  ? new OrchestratorMcpFailure({
                      code: "invalid_request",
                      message: "A queued message cannot be edited into a provider sign-out.",
                    })
                  : dispatchFailure(error),
              ),
            );
            const result = yield* threads
              .dispatch({ ...command, keepContextLinks: true })
              .pipe(Effect.mapError(dispatchFailure));
            return { sequence: result.sequence };
          }
          case "reorder": {
            const beforeRunId = yield* required(input.beforeRunId, "beforeRunId");
            return yield* dispatch(input.threadId, (common) => ({
              ...common,
              type: "queued-run.reorder",
              runId,
              beforeRunId,
            }));
          }
          case "promote_to_steer": {
            const { restartForSkillAttemptId } = input;
            const targetRunId =
              restartForSkillAttemptId === undefined
                ? input.targetRunId
                : yield* required(input.targetRunId, "targetRunId");
            if (targetRunId === undefined) {
              const { threads, projection } = yield* readThread(input.threadId);
              const steered = yield* threads
                .steerQueuedRun({
                  threadId: projection.thread.id,
                  commandId: yield* newCommandId(),
                  queuedRunId: runId,
                })
                .pipe(Effect.mapError(dispatchFailure));
              if (steered) return { delivery: "steered" as const };
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message:
                  "The thread has no running turn that can take this message now, so it stays queued.",
              });
            }
            return yield* dispatch(input.threadId, (common) => ({
              ...common,
              type: "queued-message.promote-to-steer",
              queuedRunId: runId,
              targetRunId,
              ...(restartForSkillAttemptId === undefined ? {} : { restartForSkillAttemptId }),
            }));
          }
          default:
            return yield* dispatch(input.threadId, (common) => ({
              ...common,
              type: "queued-run.cancel",
              runId,
            }));
        }
      }),
    ),
  ),
  t3_thread_organize: filesThread((input) =>
    Effect.gen(function* () {
      const { threads, projection, caller } = yield* readThread(input.threadId);
      const common = { commandId: yield* newCommandId(), threadId: projection.thread.id };
      const byOwnAgent = caller?.id === projection.thread.id;
      if (input.action === "settle" || (input.action === "archive" && byOwnAgent)) {
        return yield* threads
          .closeThread({
            ...common,
            action: input.action,
            byOwnAgent,
            ...(input.ifBusy === undefined ? {} : { ifBusy: input.ifBusy }),
          })
          .pipe(Effect.mapError(dispatchFailure));
      }
      let command: OrchestrationV2Command;
      switch (input.action) {
        case "snooze":
          command = {
            ...common,
            type: "thread.snooze",
            snoozedUntil: input.snoozedUntil ?? INDEFINITE_SNOOZE_UNTIL,
          };
          break;
        case "unsnooze":
        case "unsettle":
          command = { ...common, type: `thread.${input.action}`, reason: "user" };
          break;
        case "mark_unread":
          command = { ...common, type: "thread.mark-unread" };
          break;
        case "pin": {
          // Always send a key, as the client does: the reducer ignores it for a
          // thread that is already pinned, and a projection read before this
          // command can be stale if an unpin commits in between.
          const orderKey = yield* topOfPinnedRunKey(threads);
          command = { ...common, type: "thread.pin", ...(orderKey ? { orderKey } : {}) };
          break;
        }
        default:
          command = { ...common, type: `thread.${input.action}` };
      }
      const result = yield* threads.dispatch(command).pipe(Effect.mapError(dispatchFailure));
      return { sequence: result.sequence };
    }),
  ),
  t3_thread_group: filesThread((input) =>
    Effect.gen(function* () {
      yield* threadGroupsOn;
      const { threads, projection } = yield* readThread(input.threadId);
      const common = { commandId: yield* newCommandId(), threadId: projection.thread.id };
      const current = projection.thread.group ?? null;
      if (input.action === "group" && !input.group) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "group requires `group` with an id and name.",
        });
      }
      // Repeating a call, or renaming the thread's own group, is safe. Moving is the user's call.
      if (input.action === "group" && current !== null && current.id !== input.group?.id) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Thread is already in the group "${current.name}" (${current.id}). Use ungroup first to move it.`,
        });
      }
      const icon =
        input.group?.icon ?? (current?.id === input.group?.id ? current?.icon : undefined);
      const result = yield* threads
        .dispatch(
          input.action === "group" && input.group
            ? {
                ...common,
                type: "thread.group.set",
                group: { ...input.group, ...(icon ? { icon } : {}) },
                expectedGroup: current,
              }
            : { ...common, type: "thread.group.set", group: null },
        )
        .pipe(Effect.mapError(dispatchFailure));
      return { sequence: result.sequence };
    }),
  ),
});
