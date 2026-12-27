import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import { isPullRequestWatchTask } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import {
  describeQueueHold,
  heldRunsReleasedBySend,
  type QueueHold,
  type QueueReleaseStep,
} from "@t3tools/shared/queueHold";
import { isAutomaticCompletionRun } from "@t3tools/shared/queuedRunOrder";
import { instanceDisabledForProject } from "@t3tools/shared/queueWait";
import * as DateTime from "effect/DateTime";
import { mSource, msg, part, plural } from "gt-i18n";
import type { M } from "gt-i18n";

import type {
  CancelQueuedRunInput,
  ResumeThreadQueueInput,
  RetryWorkspacePreparationInput,
} from "../operations/index.ts";
import type { ThreadStructure } from "./models.ts";
import { HELD_BY } from "./queueStatus.ts";
import type { AtomCommandResult } from "./runtime.ts";
import {
  canResumeThread,
  deriveResumableRunId,
  deriveThreadPendingBackgroundTasks,
  deriveThreadStructureRuntime,
} from "./threadExecution.ts";

type Command<Input, E> = (request: {
  readonly environmentId: EnvironmentId;
  readonly input: Input;
}) => Promise<AtomCommandResult<unknown, E>>;

/** What pressing the hold's button does. `open_provider_settings` is a page and not a command. */
export type QueueHoldAction =
  | Extract<QueueReleaseStep, { kind: "resume" | "continue_limited_run" | "retry_worktree" }>
  | { readonly kind: "open_provider_settings" };

export interface QueueHoldNotice {
  /** Why the queue stopped and how many messages wait. */
  readonly title: string;
  /** What has to come before the queue can go on. */
  readonly hint: string | null;
  /** Null when the step is not one press, such as ending background work. */
  readonly action: (QueueHoldAction & { readonly label: string }) | null;
}

function holdReason(hold: QueueHold, recordsCauses: boolean, resolve: M): string {
  if (hold.reason === "usage_limit") return resolve(msg("Queue waiting for the usage limit"));
  return hold.cause === null || !recordsCauses
    ? resolve(msg("Queue paused"))
    : resolve(HELD_BY[hold.cause]);
}

function presentStep(
  projection: ThreadStructure,
  step: QueueReleaseStep,
  resolve: M,
): Pick<QueueHoldNotice, "hint" | "action"> {
  switch (step.kind) {
    case "resume":
      return { hint: null, action: { ...step, label: resolve(msg("Resume queue")) } };
    case "continue_limited_run": {
      const resumableRunId = deriveResumableRunId(
        projection,
        deriveThreadStructureRuntime(projection),
      );
      if (resumableRunId !== step.runId) {
        return { hint: resolve(msg("Send a message to continue the thread")), action: null };
      }
      if (!canResumeThread(projection, resumableRunId, true)) {
        return { hint: resolve(msg("Answer the open request first")), action: null };
      }
      return {
        hint: resolve(msg("Continue the thread first")),
        action: { ...step, label: resolve(msg("Continue thread")) },
      };
    }
    case "retry_worktree":
      return {
        hint: resolve(msg("The worktree has to be set up first")),
        action: { ...step, label: resolve(msg("Retry worktree setup")) },
      };
    case "restore_workspace":
      return { hint: resolve(msg("The workspace folder has to be found first")), action: null };
    case "enable_provider":
      return {
        hint: resolve(msg("Enable the provider, or edit the message to choose another model")),
        action: {
          kind: "open_provider_settings",
          label: resolve(msg("Open provider settings")),
        },
      };
    case "end_background_work":
      return {
        hint: resolve(msg("Stop the background work or wait for it to finish")),
        action: null,
      };
  }
}

/**
 * The held queue of a thread that has nothing running: why, how many messages wait and the way on.
 * Null while something runs or no message waits for a person. A server that records no hold causes
 * shows no cause, only the hold.
 */
export function queueHoldNotice(
  projection: ThreadStructure,
  config: Pick<ServerConfig, "environment" | "settings"> | null,
  workspaceMissing: boolean,
  resolve: M = mSource,
): QueueHoldNotice | null {
  const hold = describeQueueHold(projection, {
    now: DateTime.nowUnsafe(),
    workspaceMissing,
    ...(config === null
      ? {}
      : {
          isProviderDisabled: (instanceId) =>
            instanceDisabledForProject(config.settings, projection.thread.projectId, instanceId),
        }),
    // A watched pull request keeps no provider session busy, so it does not hold the queue.
    hasBackgroundWork: () =>
      deriveThreadPendingBackgroundTasks(projection).some((task) => !isPullRequestWatchTask(task)),
  });
  if (hold === null) return null;
  const reason = holdReason(
    hold,
    config?.environment.capabilities.queueWaitReasons === true,
    resolve,
  );
  const count = hold.messageCount;
  const waiting = resolve(
    msg`${plural(
      { count },
      {
        one: part`${{ count }} message waiting`,
        other: part`${{ count }} messages waiting`,
      },
    )}`,
  );
  return {
    title: count === 0 ? reason : `${reason} · ${waiting}`,
    ...presentStep(projection, hold.step, resolve),
  };
}

/**
 * Runs the command behind a hold's button. `continueThread` also releases the queue after it, and
 * gives nothing when it shows its own failure.
 */
export function releaseQueueHold<E>(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly action: Exclude<QueueHoldAction, { kind: "open_provider_settings" }>;
  readonly resumeQueue: Command<ResumeThreadQueueInput, E>;
  readonly retryWorkspacePreparation: Command<RetryWorkspacePreparationInput, E>;
  readonly continueThread: () => Promise<AtomCommandResult<unknown, E> | void>;
}): Promise<AtomCommandResult<unknown, E> | void> {
  const { action, environmentId, threadId } = input;
  switch (action.kind) {
    case "resume":
      return input.resumeQueue({ environmentId, input: { threadId } });
    case "retry_worktree":
      return input.retryWorkspacePreparation({
        environmentId,
        input: { threadId, runId: action.runId },
      });
    case "continue_limited_run":
      return input.continueThread();
  }
}

/** The held messages that the next message from the composer starts too. Automatic notices are not messages. */
export function heldRunIdsReleasedBySend(
  projection: Pick<ThreadStructure, "thread" | "runs" | "messages">,
): ReadonlyArray<RunId> {
  return heldRunsReleasedBySend(projection)
    .filter((run) => !isAutomaticCompletionRun(projection, run))
    .map((run) => run.id);
}

export function heldSendNotice(count: number, resolve: M = mSource) {
  return {
    text: resolve(
      msg`${plural(
        { count },
        {
          one: part`Sending also runs ${{ count }} held message`,
          other: part`Sending also runs ${{ count }} held messages`,
        },
      )}`,
    ),
    cancelLabel: resolve(msg("Cancel held messages")),
  };
}

/** Cancels every given message, also after one fails, and gives the first failure. */
export async function cancelHeldRuns<E>(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly runIds: ReadonlyArray<RunId>;
  readonly cancel: Command<CancelQueuedRunInput, E>;
}): Promise<AtomCommandResult<unknown, E> | null> {
  const { environmentId, threadId } = input;
  let failure: AtomCommandResult<unknown, E> | null = null;
  for (const runId of input.runIds) {
    const result = await input.cancel({ environmentId, input: { threadId, runId } });
    if (result._tag === "Failure") failure ??= result;
  }
  return failure;
}
