import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { QueueHoldCause } from "@t3tools/contracts/orchestrationV2";
import type { ServerConfig } from "@t3tools/contracts/server";
import {
  describeQueue,
  instanceDisabledForProject,
  type QueueEntry,
  type QueueWaitProjection,
  type QueueWaitReason,
} from "@t3tools/shared/queueWait";
import * as DateTime from "effect/DateTime";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { threadPullRequestKeysEqual, threadPullRequestsOf } from "../threadPullRequests.ts";

export const HELD_BY: Record<QueueHoldCause, string> = {
  stopped: msg("Held after Stop"),
  provider_failed: msg("Held after the provider failed"),
  provider_disabled: msg("Held because the provider is disabled"),
  worktree_missing: msg("Held because the worktree is missing"),
  background_work: msg("Held because background work was running"),
  restart: msg("Held after a restart"),
  steer_unconfirmed: msg("Held because it may already have reached the agent"),
};

const WAITING: Record<Exclude<QueueWaitReason, "held">, string> = {
  thread_archived: msg("The thread is archived"),
  thread_deleted: msg("The thread is deleted"),
  thread_moving: msg("The thread is moving"),
  preparing_workspace: msg("Waiting for the workspace"),
  active_run: msg("Waiting for the current turn"),
  awaiting_checks: msg("Waiting for checks to finish"),
  usage_limit: msg("Waiting for the usage limit"),
  runtime_mode: msg("The permission mode is above what is allowed"),
  provider_disabled: msg("The provider is disabled"),
  rewinding: msg("Waiting for the rewind"),
  continuing_turn: msg("Waiting for the interrupted turn to continue"),
  behind_queue: msg("Waiting for earlier messages"),
  starting: msg("Starting"),
};

function statusLine({ position, wait, ahead }: QueueEntry, resolve: M) {
  const reason =
    wait.reason !== "held"
      ? resolve(WAITING[wait.reason])
      : resolve(
          wait.cause === null
            ? msg({ context: "status of a queued message" })`Held`
            : HELD_BY[wait.cause],
        );
  const notices = ahead.map(({ summary }) => summary ?? resolve(msg("Delegated task result")));
  return [
    resolve(msg`Position ${{ position }}`),
    reason,
    ...(notices.length === 0 ? [] : [resolve(msg`Behind: ${{ notices: notices.join(", ") }}`)]),
  ].join(" · ");
}

/**
 * Each queued run's position, why it has not started and the automatic notices ahead of it.
 * Empty for a server that records no hold causes: nothing is claimed that it was not told.
 */
export function queuedRunStatusLines(
  projection: QueueWaitProjection,
  config: Pick<ServerConfig, "environment" | "settings" | "managedPolicy"> | null,
  resolve: M = mSource,
): ReadonlyMap<RunId, string> {
  if (config?.environment.capabilities.queueWaitReasons !== true) return new Map();
  const entries = describeQueue(projection, {
    now: DateTime.nowUnsafe(),
    pullRequests: { threadPullRequestsOf, threadPullRequestKeysEqual },
    runtimeModeCeiling: config.managedPolicy?.limits?.maxRuntimeMode,
    isProviderDisabled: (instanceId) =>
      instanceDisabledForProject(config.settings, projection.thread.projectId, instanceId),
  });
  return new Map(entries.map((entry) => [entry.run.id, statusLine(entry, resolve)]));
}
