import { EventId, type OrchestrationV2DomainEvent, type ThreadId } from "@t3tools/contracts";
import { runsByOrigin } from "@t3tools/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import {
  claudeNativeOrdinals,
  claudeNativeRunIds,
} from "../../src/claudeSessions/ClaudeNativeRuns.ts";
import { StepFailed } from "./Report.ts";
import { record, type Step } from "./Step.ts";

/**
 * A finished turn run in the thread's Claude session outside T3 Code, recorded with the events
 * `planClaudeNativeTurn` writes for a prompt-only turn, on the latest T3 Code run's provider
 * thread. It runs at the story clock's time, which must be past that run's end.
 */
export const transcriptRun = (
  threadId: ThreadId,
  input: { readonly turnId: string; readonly prompt: string },
): Step =>
  record(
    threadId,
    `transcript run ${input.turnId}`,
    Effect.fn("Story.transcriptRun")(function* (projection) {
      // Story thread refs may be aliases; the events name the thread the server knows.
      const appThreadId = projection.thread.id;
      const fail = (message: string) =>
        new StepFailed({ message: `transcriptRun: ${message}`, label: threadId });
      const t3Run = runsByOrigin(projection.runs, "t3").findLast((run) => run.startedAt !== null);
      const providerThread = projection.providerThreads.find(
        (candidate) => candidate.id === t3Run?.providerThreadId,
      );
      if (t3Run === undefined || providerThread === undefined) {
        return yield* fail("no T3 Code run on a provider thread to continue outside T3");
      }
      const sessionId = providerThread.nativeThreadRef?.nativeId;
      if (providerThread.driver !== "claudeAgent" || sessionId == null) {
        return yield* fail(`${providerThread.id} is not a Claude session`);
      }
      const at = yield* DateTime.now;
      if (t3Run.completedAt === null || !DateTime.isGreaterThan(at, t3Run.completedAt)) {
        return yield* fail(`T3 Code run ${t3Run.id} has not settled before the story clock`);
      }

      const ids = claudeNativeRunIds(sessionId, input.turnId);
      // The sync passes over the ordinals T3 Code's own runs and provider turns hold.
      const taken = new Set([
        ...projection.runs.map((run) => run.ordinal),
        ...projection.providerTurns.map((turn) => turn.ordinal),
      ]);
      const ordinal = claudeNativeOrdinals(
        [{ id: input.turnId, startMs: DateTime.toEpochMillis(at) }],
        taken,
      ).get(input.turnId);
      if (ordinal === undefined) return yield* fail(`no ordinal for ${input.turnId}`);

      const scope = {
        threadId: appThreadId,
        driver: providerThread.driver,
        providerInstanceId: providerThread.providerInstanceId,
        runId: ids.runId,
        nodeId: ids.nodeId,
        occurredAt: at,
      };
      const lifecycle = { startedAt: at, completedAt: at };
      const events: ReadonlyArray<OrchestrationV2DomainEvent> = [
        {
          ...scope,
          id: EventId.make(`${ids.runId}:run`),
          type: "run.created",
          payload: {
            id: ids.runId,
            threadId: appThreadId,
            ordinal,
            providerInstanceId: providerThread.providerInstanceId,
            modelSelection: t3Run.modelSelection,
            providerThreadId: providerThread.id,
            userMessageId: ids.userMessageId,
            rootNodeId: ids.nodeId,
            activeAttemptId: ids.attemptId,
            status: "completed",
            requestedAt: at,
            ...lifecycle,
            checkpointId: null,
            contextHandoffId: null,
            nativeOrigin: {
              kind: "claude_transcript",
              nativeSessionId: sessionId,
              promptUuid: input.turnId,
            },
          },
        },
        {
          ...scope,
          id: EventId.make(`${ids.runId}:attempt`),
          type: "run-attempt.created",
          payload: {
            id: ids.attemptId,
            runId: ids.runId,
            attemptOrdinal: 1,
            rootNodeId: ids.nodeId,
            providerInstanceId: providerThread.providerInstanceId,
            providerThreadId: providerThread.id,
            providerTurnId: ids.providerTurnId,
            reason: "initial",
            status: "completed",
            ...lifecycle,
          },
        },
        {
          ...scope,
          id: EventId.make(`${ids.runId}:node`),
          type: "node.updated",
          payload: {
            id: ids.nodeId,
            threadId: appThreadId,
            runId: ids.runId,
            parentNodeId: null,
            rootNodeId: ids.nodeId,
            kind: "root_turn",
            status: "completed",
            countsForRun: true,
            providerThreadId: providerThread.id,
            providerTurnId: ids.providerTurnId,
            nativeItemRef: null,
            runtimeRequestId: null,
            checkpointScopeId: null,
            ...lifecycle,
          },
        },
        {
          threadId: appThreadId,
          driver: providerThread.driver,
          providerInstanceId: providerThread.providerInstanceId,
          nodeId: ids.nodeId,
          occurredAt: at,
          id: EventId.make(`${ids.runId}:provider-turn`),
          type: "provider-turn.updated",
          payload: {
            id: ids.providerTurnId,
            providerThreadId: providerThread.id,
            nodeId: ids.nodeId,
            runAttemptId: ids.attemptId,
            nativeTurnRef: null,
            ordinal,
            status: "completed",
            ...lifecycle,
          },
        },
        {
          ...scope,
          id: EventId.make(`${ids.runId}:message`),
          type: "message.updated",
          payload: {
            createdBy: "user",
            creationSource: "provider",
            id: ids.userMessageId,
            threadId: appThreadId,
            runId: ids.runId,
            nodeId: ids.nodeId,
            role: "user",
            text: input.prompt,
            attachments: [],
            streaming: false,
            createdAt: at,
            updatedAt: at,
          },
        },
        {
          ...scope,
          id: EventId.make(`${ids.runId}:prompt`),
          type: "turn-item.updated",
          payload: {
            id: ids.promptItemId,
            threadId: appThreadId,
            runId: ids.runId,
            nodeId: ids.nodeId,
            providerThreadId: providerThread.id,
            providerTurnId: ids.providerTurnId,
            nativeItemRef: {
              driver: providerThread.driver,
              nativeId: ids.promptItemId,
              strength: "strong",
            },
            parentItemId: null,
            ordinal: 0,
            status: "completed",
            title: null,
            ...lifecycle,
            updatedAt: at,
            createdBy: "user",
            creationSource: "provider",
            type: "user_message",
            messageId: ids.userMessageId,
            inputIntent: "turn_start",
            text: input.prompt,
            attachments: [],
          },
        },
      ];
      return events;
    }),
  );
