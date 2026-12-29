import type {
  ResumeThreadQueueInput,
  SetThreadInteractionModeInput,
  SetThreadRuntimeModeInput,
  StartThreadTurnInput,
} from "../operations/index.ts";
import type { AtomCommandResult } from "./runtime.ts";
import { threadModeNeedsSaving } from "./unreadableThread.ts";
import type { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";

type Command<Input, E> = (request: {
  readonly environmentId: EnvironmentId;
  readonly input: Input;
}) => Promise<AtomCommandResult<unknown, E>>;

/**
 * Saves the modes that the composer shows on an existing thread, before a turn that has to run with
 * them. Resolves to the first failure, the last success, or null when there was nothing to save.
 */
export async function saveThreadModes<E>(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly thread: {
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: ProviderInteractionMode;
    readonly unreadableFields?: ReadonlyArray<string> | undefined;
  };
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly createdAt: string;
  /** For a send that may wait for a reconnect. */
  readonly waitForSession?: boolean;
  readonly setRuntimeMode: Command<SetThreadRuntimeModeInput, E>;
  readonly setInteractionMode: Command<SetThreadInteractionModeInput, E>;
}): Promise<AtomCommandResult<unknown, E> | null> {
  const { environmentId, threadId, thread, runtimeMode, interactionMode } = input;
  const shared = {
    threadId,
    createdAt: input.createdAt,
    ...(input.waitForSession ? { waitForSession: true } : {}),
  };
  let saved: AtomCommandResult<unknown, E> | null = null;
  if (threadModeNeedsSaving(thread, "runtimeMode", runtimeMode)) {
    saved = await input.setRuntimeMode({
      environmentId,
      input: { ...shared, runtimeMode },
    });
    if (saved._tag === "Failure") return saved;
  }
  if (threadModeNeedsSaving(thread, "interactionMode", interactionMode)) {
    saved = await input.setInteractionMode({
      environmentId,
      input: { ...shared, interactionMode },
    });
  }
  return saved;
}

/** Resolves to the first failed command's result, or the last successful one. */
export async function resumeThread<E>(input: {
  readonly thread: {
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: ProviderInteractionMode;
    readonly unreadableFields?: ReadonlyArray<string> | undefined;
  };
  readonly resumableRunId: RunId | null;
  readonly queueHeld: boolean;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly modelSelection: ModelSelection | null;
  readonly messageId: MessageId;
  readonly createdAt: string;
  readonly creationSource?: StartThreadTurnInput["creationSource"];
  readonly setRuntimeMode: Command<SetThreadRuntimeModeInput, E>;
  readonly setInteractionMode: Command<SetThreadInteractionModeInput, E>;
  readonly startTurn: Command<StartThreadTurnInput, E>;
  readonly resumeQueue: Command<ResumeThreadQueueInput, E>;
}): Promise<AtomCommandResult<unknown, E>> {
  const { thread, runtimeMode, interactionMode } = input;
  const environmentId = thread.environmentId;
  // The server holds the queue behind a stopped or usage-limited run until that run is continued.
  if (input.resumableRunId !== null) {
    // A turn on an existing thread runs with the thread's saved modes, not the turn's.
    const saved = await saveThreadModes({ ...input, environmentId, threadId: thread.id });
    if (saved?._tag === "Failure") return saved;
    const continued = await input.startTurn({
      environmentId,
      input: {
        creationSource: input.creationSource ?? "mobile",
        threadId: thread.id,
        manualContinuationOfRunId: input.resumableRunId,
        ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
        message: {
          messageId: input.messageId,
          role: "user",
          text: "",
          attachments: [],
        },
        runtimeMode,
        interactionMode,
        dispatchMode: "start",
      },
    });
    if (continued._tag === "Failure" || !input.queueHeld) return continued;
  }
  return input.resumeQueue({ environmentId, input: { threadId: thread.id } });
}
