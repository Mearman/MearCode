import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import type { OrchestratorMcpThreadSendResult } from "@t3tools/contracts/orchestratorMcp";
import {
  describeQueue,
  instanceDisabledForProject,
  type QueueEntry,
} from "@t3tools/shared/queueWait";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { ProjectionRecordFilter } from "../orchestration-v2/ProjectionStore.ts";
import type * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  threadPullRequestKeysEqual,
  threadPullRequestsOf,
} from "../sourceControl/threadPullRequests.ts";

/** What `describeThreadQueue` needs of a thread, for `getProjectThreadRecords` or `readThread`. */
export const QUEUE_RECORDS = ["runs", "providerSessions", "turnItems"] as const;
export const QUEUE_RECORD_FILTER = {
  recentCommandRuns: { omitOlderCompletedRuns: true, keepRunIds: [] },
  turnItemTypes: ["error"],
} satisfies ProjectionRecordFilter;

type QueueThreads = Pick<
  ThreadManagement.ThreadManagementService["Service"],
  "getMessagesById" | "getProjectThreadRecords"
>;

/** Every queued run in delivery order with why it waits, and the messages that say so. */
export const describeThreadQueue = Effect.fn("mcp.describeThreadQueue")(function* (
  threads: QueueThreads,
  stored: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "providerSessions" | "turnItems"
  >,
) {
  const queued = yield* threads.getMessagesById(
    stored.thread.id,
    stored.runs.filter((run) => run.status === "queued").map((run) => run.userMessageId),
  );
  const queuedMessages: ReadonlyArray<OrchestrationV2ConversationMessage> = [...queued.values()];
  // A pull request wake is judged against the notice that ended a watch, delivered earlier.
  const messages = queuedMessages.some(
    ({ notification }) =>
      notification?.source.kind === "monitor" && notification.source.pullRequest !== undefined,
  )
    ? (yield* threads.getProjectThreadRecords(
        { projectId: stored.thread.projectId, threadId: stored.thread.id },
        ["messages"],
        { messageRoles: ["user"] },
      )).messages
    : queuedMessages;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const settings = yield* serverSettings.getSettings;
  const entries = describeQueue(
    { ...stored, messages },
    {
      now: yield* DateTime.now,
      runtimeModeCeiling: serverSettings.managedPolicy?.limits?.maxRuntimeMode,
      isProviderDisabled: (instanceId) =>
        instanceDisabledForProject(settings, stored.thread.projectId, instanceId),
      pullRequests: { threadPullRequestsOf, threadPullRequestKeysEqual },
    },
  );
  return { entries, messages };
});

export const queuePlace = ({ position, wait }: Pick<QueueEntry, "position" | "wait">) => ({
  position,
  waitReason: wait.reason,
  ...(wait.reason === "held" && wait.cause !== null ? { holdCause: wait.cause } : {}),
});

/** Where a message just sent stands in the queue, and why it is there. Empty unless it queued. */
export const queuedSendDetails = Effect.fn("mcp.queuedSendDetails")(function* (
  threads: QueueThreads,
  thread: { readonly projectId: ProjectId; readonly threadId: ThreadId },
  sent: {
    readonly run: OrchestrationV2Run;
    readonly delivery: OrchestratorMcpThreadSendResult["delivery"];
  },
) {
  if (sent.delivery !== "queued") return {};
  const { id, queuedBecause } = sent.run;
  const place =
    sent.run.status === "queued"
      ? yield* threads.getProjectThreadRecords(thread, QUEUE_RECORDS, QUEUE_RECORD_FILTER).pipe(
          Effect.flatMap((stored) => describeThreadQueue(threads, stored)),
          Effect.map(({ entries }) => entries.find((entry) => entry.run.id === id)),
          Effect.map((entry) => (entry === undefined ? {} : queuePlace(entry))),
          // The message was accepted, so a failed read of its place must not report a failed send.
          Effect.orElseSucceed(() => ({})),
        )
      : {};
  return { ...place, ...(queuedBecause === undefined ? {} : { queuedBecause }) };
});
