import type { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import {
  latestExecutedRun,
  orchestrationV2WorktreePending,
} from "@t3tools/shared/orchestrationV2ThreadError";
import type { ModelListSource } from "@t3tools/shared/listedModels";
import * as DateTime from "effect/DateTime";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { errorDisplayMessage, thrownErrorMessage } from "../errors/index.ts";
import { resumeThread } from "./resumeThread.ts";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "./runtime.ts";
import type { EnvironmentThreadShell, ThreadStructure } from "./models.ts";
import { threadCanMoveNow, threadCanMoveOnceStopped } from "./peerLinks.ts";
import {
  type ProviderChoice,
  otherProviderChoices,
  type RunLivenessPresentation,
} from "./runLiveness.ts";
import { canContinueRun } from "./threadExecution.ts";
import { workspacePreparationRetryRunIds } from "./turnItemPresentation.ts";
import { shownThreadFolder, type UnreadableThread } from "./threadPlace.ts";
import { threadHasUnreadableSettings } from "./unreadableThread.ts";

/** Longer than the server gives a provider to confirm a Stop before it ends the turn itself. */
const STOP_WAIT: Duration.Input = "30 seconds";

type Resume = Parameters<typeof resumeThread<unknown>>[0];
type ThreadRef = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

export type RunRecoveryResult =
  | { readonly status: "done" }
  /** The Stop was accepted, and the provider has not ended the turn. */
  | { readonly status: "not_stopped" }
  | { readonly status: "failed"; readonly error: unknown };

export interface RunRecoveryOptions {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly projectionAtom: (
    ref: ThreadRef,
  ) => Atom.Atom<{ readonly projection: OrchestrationV2ThreadProjection } | null>;
  readonly queueAtom: (ref: ThreadRef) => Atom.Atom<{ readonly isHeld: boolean } | null>;
  readonly interruptTurn: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly threadId: ThreadId; readonly runId: RunId };
  }) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly setRuntimeMode: Resume["setRuntimeMode"];
  readonly setInteractionMode: Resume["setInteractionMode"];
  readonly startTurn: Resume["startTurn"];
  readonly resumeQueue: Resume["resumeQueue"];
  readonly retryWorkspacePreparation: RunRecoveryOptions["interruptTurn"];
  readonly newMessageId: () => MessageId;
  readonly creationSource: NonNullable<Resume["creationSource"]>;
  readonly stopWait?: Duration.Input;
}

/** Silences the person chose to wait out, by `RunLivenessPresentation.key`. */
export const waitedOutRunsAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(
  Atom.keepAlive,
  Atom.withLabel("run-liveness:waited-out"),
);

/**
 * What the thread's records add to its row for `runRecoveryChoices`. Without the worktree a run
 * asked for, its setup is all that can be retried: a message now would wait behind it. Null while a
 * setting cannot be read, since the server would refuse what follows the Stop.
 */
export const selectRunRecovery = (projection: ThreadStructure | null) => {
  const run = projection === null ? null : latestExecutedRun(projection.runs);
  return projection === null || run === null || threadHasUnreadableSettings(projection.thread)
    ? null
    : {
        canContinue:
          !projection.runtimeRequests.some((request) => request.status === "pending") &&
          canContinueRun(projection, run.id),
        needsWorktree: orchestrationV2WorktreePending(
          projection.thread.worktreePath,
          projection.runs,
        ),
        hasQueuedRuns: projection.runs.some((candidate) => candidate.status === "queued"),
      };
};

export interface RunRecoveryChoices {
  /** Stop, if it is still active, and continue on the same provider. */
  readonly canRetry: boolean;
  readonly providers: ReadonlyArray<ProviderChoice>;
  readonly canMove: boolean;
}

/**
 * Whether another turn can start in the thread as far as its records go: none can while a setting,
 * or the folder it runs in, cannot be read. `projectFolder` is null while this client does not
 * have the project.
 */
export const threadCanRunAgain = (
  thread: UnreadableThread & Pick<EnvironmentThreadShell, "worktreePath">,
  projectFolder: string | null,
): boolean =>
  !threadHasUnreadableSettings(thread) &&
  (projectFolder === null || shownThreadFolder(thread, projectFolder) !== null);

/** The ways out that would work now, so a card offers no other. */
export function runRecoveryChoices(input: {
  /** What the card is about: a silent run, or one that stopped on its usage limit. */
  readonly kind: RunLivenessPresentation["kind"] | "limited";
  readonly thread: Parameters<typeof threadCanMoveNow>[0] &
    Pick<
      EnvironmentThreadShell,
      "projectId" | "providerInstanceId" | "worktreePath" | "unreadableFields"
    >;
  /** The folder of the thread's project, or null while this client does not have the project. */
  readonly projectFolder: string | null;
  readonly recovery: ReturnType<typeof selectRunRecovery>;
  readonly config: ModelListSource | null | undefined;
  /** This client may start and stop turns on the machine. */
  readonly canOperate: boolean;
  /** This client may move the machine's threads, and the machine links to another one. */
  readonly canMoveThreads: boolean;
}): RunRecoveryChoices {
  const { thread, recovery } = input;
  // The Stop would work, and nothing after it: neither a turn nor a move can use such a folder.
  if (recovery === null || !input.canOperate || !threadCanRunAgain(thread, input.projectFolder)) {
    return { canRetry: false, providers: [], canMove: false };
  }
  return {
    // What holds these back would hold back a retry too, or be spent against by one.
    canRetry:
      recovery.canContinue &&
      input.kind !== "limited" &&
      input.kind !== "usage_limit" &&
      input.kind !== "waiting_slot",
    providers:
      recovery.canContinue && !recovery.needsWorktree
        ? otherProviderChoices(input.config, thread.projectId, thread.providerInstanceId)
        : [],
    // A Stop holds what is queued, and a thread with a held queue cannot move.
    canMove:
      input.canMoveThreads &&
      (threadCanMoveNow(thread) || (threadCanMoveOnceStopped(thread) && !recovery.hasQueuedRuns)),
  };
}

/** Why a stop or a continuation came to nothing. */
export const runRecoveryFailure = (
  result: Exclude<RunRecoveryResult, { readonly status: "done" }>,
  resolve: M,
): string =>
  result.status === "not_stopped"
    ? resolve(msg("The provider has not ended the turn yet. Try again once it has stopped."))
    : (errorDisplayMessage(result.error, resolve) ?? resolve(msg("An error occurred.")));

/**
 * Starts a move once the run it has to stop, if any, has ended. The screen that asked can be gone by
 * then, so whether it is open is only read at the end.
 */
export async function stopAndMove(input: {
  readonly stop: (() => Promise<RunRecoveryResult>) | null;
  readonly start: () => Promise<AtomCommandResult<unknown, unknown>>;
  readonly isOpen: () => boolean;
  readonly close: () => void;
  /** `reason` is null when the failure says none. */
  readonly showInScreen: (reason: string | null) => void;
  readonly showInApp: (reason: string | null) => void;
  readonly resolve: M;
}): Promise<void> {
  const fail = (reason: string | null) =>
    input.isOpen() ? input.showInScreen(reason) : input.showInApp(reason);
  const stopped = await input.stop?.();
  if (stopped !== undefined && stopped.status !== "done") {
    fail(runRecoveryFailure(stopped, input.resolve));
    return;
  }
  const moved = await input.start();
  if (moved._tag === "Success") {
    if (input.isOpen()) input.close();
    return;
  }
  if (isAtomCommandInterrupted(moved)) return;
  fail(thrownErrorMessage(squashAtomCommandFailure(moved), input.resolve));
}

const isActive = (projection: OrchestrationV2ThreadProjection, runId: RunId) => {
  const status = projection.runs.find((run) => run.id === runId)?.status;
  return status === "preparing" || status === "starting" || status === "running";
};

/** The ways out of a run that is quiet, has not started or is at its provider's limit. */
export function makeRunRecovery(options: RunRecoveryOptions) {
  const { registry } = options;
  const read = (ref: ThreadRef) => registry.get(options.projectionAtom(ref))?.projection ?? null;

  const awaitEnd = (ref: ThreadRef, runId: RunId) =>
    Effect.runPromise(
      AtomRegistry.toStream(registry, options.projectionAtom(ref)).pipe(
        Stream.filter((thread) => thread !== null && !isActive(thread.projection, runId)),
        Stream.runHead,
        Effect.timeoutOption(options.stopWait ?? STOP_WAIT),
        Effect.map(Option.isSome),
      ),
    );

  /** Stops the run and waits until it has ended, which a move and a continuation both need. */
  const stop = async (ref: ThreadRef, runId: RunId): Promise<RunRecoveryResult> => {
    const projection = read(ref);
    if (projection !== null && isActive(projection, runId)) {
      const stopped = await options.interruptTurn({
        environmentId: ref.environmentId,
        input: { threadId: ref.threadId, runId },
      });
      if (stopped._tag === "Failure") {
        return { status: "failed", error: squashAtomCommandFailure(stopped) };
      }
    }
    return { status: (await awaitEnd(ref, runId)) ? "done" : "not_stopped" };
  };

  return {
    stop,
    /** Sends `/compact` as a message, which a provider that offers the command runs itself. */
    compact: async (ref: ThreadRef): Promise<RunRecoveryResult> => {
      const projection = read(ref);
      if (projection === null) {
        return { status: "failed", error: null };
      }
      const { runtimeMode, interactionMode } = projection.thread;
      const sent = await options.startTurn({
        environmentId: ref.environmentId,
        input: {
          creationSource: options.creationSource,
          threadId: ref.threadId,
          message: {
            messageId: options.newMessageId(),
            role: "user",
            text: "/compact",
            attachments: [],
          },
          runtimeMode,
          interactionMode,
          dispatchMode: "start",
        },
      });
      return sent._tag === "Failure"
        ? { status: "failed", error: squashAtomCommandFailure(sent) }
        : { status: "done" };
    },
    /**
     * Continues the run, on `modelSelection` if given, stopping it first while it is active. What
     * was queued behind it goes on after it.
     */
    continueRun: async (
      ref: ThreadRef,
      runId: RunId,
      modelSelection: ModelSelection | null,
    ): Promise<RunRecoveryResult> => {
      const stopped = await stop(ref, runId);
      if (stopped.status !== "done") return stopped;
      const projection = read(ref);
      if (projection === null) return { status: "not_stopped" };
      // The turn finished, or another one ran, between the press and the Stop.
      const ended = latestExecutedRun(projection.runs);
      if (
        ended?.id !== runId ||
        ended.status === "completed" ||
        ended.status === "waiting" ||
        !canContinueRun(projection, runId)
      ) {
        return { status: "done" };
      }
      if (workspacePreparationRetryRunIds(projection.runs, projection.turnItems).has(runId)) {
        const retried = await options.retryWorkspacePreparation({
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId, runId },
        });
        return retried._tag === "Failure"
          ? { status: "failed", error: squashAtomCommandFailure(retried) }
          : { status: "done" };
      }
      const { runtimeMode, interactionMode } = projection.thread;
      const result = await resumeThread({
        thread: {
          environmentId: ref.environmentId,
          id: ref.threadId,
          runtimeMode,
          interactionMode,
        },
        resumableRunId: runId,
        queueHeld: registry.get(options.queueAtom(ref))?.isHeld === true,
        runtimeMode,
        interactionMode,
        modelSelection,
        messageId: options.newMessageId(),
        createdAt: DateTime.formatIso(DateTime.nowUnsafe()),
        creationSource: options.creationSource,
        setRuntimeMode: options.setRuntimeMode,
        setInteractionMode: options.setInteractionMode,
        startTurn: options.startTurn,
        resumeQueue: options.resumeQueue,
      });
      return result._tag === "Failure"
        ? { status: "failed", error: squashAtomCommandFailure(result) }
        : { status: "done" };
    },
  };
}

export type RunRecovery = ReturnType<typeof makeRunRecovery>;
