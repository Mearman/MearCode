import type { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { blockingUnreadableFields } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import { providersShareNativeThread } from "@t3tools/shared/model";
import { isPullRequestWatchTask } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import {
  describeQueueHold,
  heldRunsStartedBySend,
  type QueueHold,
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

/** The settings page where a disabled provider can be enabled for the held thread. */
export interface HeldProviderSettings {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  /** Null for the machine's settings. Set when the project turned the provider off itself. */
  readonly projectId: ProjectId | null;
}

export interface QueueHoldCommands<E> {
  readonly resumeQueue: Command<ResumeThreadQueueInput, E>;
  readonly retryWorkspacePreparation: Command<RetryWorkspacePreparationInput, E>;
  /** Continues the limited run, then releases the queue. Gives nothing when it shows its own failure. */
  readonly continueThread: (runId: RunId) => Promise<AtomCommandResult<unknown, E> | void>;
  readonly openProviderSettings: (settings: HeldProviderSettings) => void;
}

export interface QueueHoldCard<E> {
  /** Why the queue stopped and how many messages wait. */
  readonly title: string;
  /** What has to come before the queue can go on. */
  readonly hint: string | null;
  /** Null when the step is not one press, such as ending background work, or not allowed here. */
  readonly button: {
    readonly label: string;
    readonly press: () => Promise<AtomCommandResult<unknown, E> | void>;
  } | null;
}

type HoldConfig = Pick<ServerConfig, "environment" | "providers" | "settings"> | null;

function holdFacts(projection: ThreadStructure, config: HoldConfig) {
  return {
    ...(config === null
      ? {}
      : {
          isProviderDisabled: (instanceId: ProviderInstanceId) =>
            instanceDisabledForProject(config.settings, projection.thread.projectId, instanceId),
          sharesNativeThread: (from: ProviderInstanceId, to: ProviderInstanceId) =>
            providersShareNativeThread(config.providers, from, to),
        }),
    // A watched pull request keeps no provider session busy, so it does not hold the queue.
    hasBackgroundWork: () =>
      deriveThreadPendingBackgroundTasks(projection).some((task) => !isPullRequestWatchTask(task)),
  };
}

function holdReason(hold: QueueHold, recordsCauses: boolean, resolve: M): string {
  if (hold.reason === "usage_limit") return resolve(msg("Queue waiting for the usage limit"));
  return hold.cause === null || !recordsCauses
    ? resolve(msg("Queue paused"))
    : resolve(HELD_BY[hold.cause]);
}

/**
 * The held queue of a thread that has nothing running: why, how many messages wait and the way on.
 * Null while something runs or no message waits for a person. A server that records no hold causes
 * shows no cause, only the hold.
 */
export function queueHoldCard<E>(input: {
  readonly environmentId: EnvironmentId;
  readonly projection: ThreadStructure;
  readonly config: HoldConfig;
  readonly workspaceMissing: boolean;
  /** Whether this connection may change the thread. Without it the card only says why. */
  readonly canOperate: boolean;
  readonly commands: QueueHoldCommands<E>;
  readonly resolve?: M;
}): QueueHoldCard<E> | null {
  const { environmentId, projection, config, commands, resolve = mSource } = input;
  const { id: threadId, projectId } = projection.thread;
  const hold = describeQueueHold(projection, {
    now: DateTime.nowUnsafe(),
    workspaceMissing: input.workspaceMissing,
    ...holdFacts(projection, config),
  });
  if (hold === null) return null;
  const { step } = hold;
  const present = (): Pick<QueueHoldCard<E>, "hint" | "button"> => {
    // The server refuses each step then, except that Continue saves the thread's modes first.
    const blocking = blockingUnreadableFields(projection.thread).filter(
      (field) =>
        step.kind !== "continue_limited_run" ||
        (field !== "runtimeMode" && field !== "interactionMode"),
    );
    if (blocking.length > 0) {
      return { hint: resolve(msg("Some settings of this thread cannot be read")), button: null };
    }
    switch (step.kind) {
      case "resume":
        return {
          hint: null,
          button: {
            label: resolve(msg("Resume queue")),
            press: () => commands.resumeQueue({ environmentId, input: { threadId } }),
          },
        };
      case "continue_limited_run": {
        const resumableRunId = deriveResumableRunId(
          projection,
          deriveThreadStructureRuntime(projection),
        );
        if (resumableRunId !== step.runId) {
          return { hint: resolve(msg("Send a message to continue the thread")), button: null };
        }
        if (!canResumeThread(projection, resumableRunId, true)) {
          return { hint: resolve(msg("Answer the open request first")), button: null };
        }
        return {
          hint: resolve(msg("Continue the thread first")),
          button: {
            label: resolve(msg("Continue thread")),
            press: () => commands.continueThread(step.runId),
          },
        };
      }
      case "retry_worktree":
        return {
          hint: resolve(msg("The worktree has to be set up first")),
          button: {
            label: resolve(msg("Retry worktree setup")),
            press: () =>
              commands.retryWorkspacePreparation({
                environmentId,
                input: { threadId, runId: step.runId },
              }),
          },
        };
      case "restore_workspace":
        return { hint: resolve(msg("The workspace folder has to be found first")), button: null };
      case "enable_provider": {
        const instanceId = step.providerInstanceId;
        const override =
          config?.settings.projectSettingsOverrides[projectId]?.providerInstances?.[instanceId];
        return {
          hint: resolve(msg("Enable the provider, or edit the message to choose another model")),
          button: {
            label: resolve(msg("Open provider settings")),
            press: async () =>
              commands.openProviderSettings({
                environmentId,
                instanceId,
                projectId: override?.enabled === false ? projectId : null,
              }),
          },
        };
      }
      case "end_background_work":
        return {
          hint: resolve(msg("Stop the background work or wait for it to finish")),
          button: null,
        };
    }
  };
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
  const { hint, button } = present();
  return {
    title: count === 0 ? reason : `${reason} · ${waiting}`,
    hint,
    button: input.canOperate ? button : null,
  };
}

/**
 * The held messages that run with the next message from the composer. One that the server would
 * hold again, such as for a disabled provider, is not among them. Automatic notices are not messages.
 */
export function heldRunIdsStartedBySend(
  projection: ThreadStructure,
  config: HoldConfig,
): ReadonlyArray<RunId> {
  return heldRunsStartedBySend(projection, holdFacts(projection, config))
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
