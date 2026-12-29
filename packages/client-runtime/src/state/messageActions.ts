import type { OrchestrationV2SeenThread } from "@t3tools/contracts/orchestrationV2";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";

import type { StartThreadTurnInput } from "../operations/commands.ts";
import type { MessageAction, StoredActionOf } from "../platform/storedAction.ts";

/**
 * How the message is stored, or undefined for one that cannot be: the first of a thread, one that
 * goes on with a certain run, and one whose files are not on the server yet. A steer or restart
 * names the run on screen, and without one it is an ordinary message.
 */
export const messageActionOf = (
  input: StartThreadTurnInput,
):
  | ((
      seen: OrchestrationV2SeenThread,
      activeRunId: RunId | null,
    ) => MessageAction | StoredActionOf<"compact">)
  | undefined => {
  const { message, bootstrap, dispatchMode } = input;
  const attachments = message.attachments.filter(
    (attachment): attachment is ChatAttachment => !("dataUrl" in attachment),
  );
  if (
    bootstrap !== undefined ||
    input.manualContinuationOfRunId !== undefined ||
    attachments.length < message.attachments.length
  ) {
    return undefined;
  }
  const creationSource = input.creationSource ?? "web";
  if (message.idleCompaction !== undefined) {
    return (seen) => ({ type: "compact", messageId: message.messageId, creationSource, seen });
  }
  return (seen, activeRunId) => {
    const fields = {
      messageId: message.messageId,
      text: message.text,
      ...(message.context === undefined ? {} : { context: message.context }),
      attachments,
      ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
      creationSource,
      ...(input.runtimeMode === seen.runtimeMode ? {} : { runtimeMode: input.runtimeMode }),
      ...(input.interactionMode === seen.interactionMode
        ? {}
        : { interactionMode: input.interactionMode }),
      ...(input.titleSeed === undefined ? {} : { titleSeed: input.titleSeed }),
      ...(input.freshContext ? { freshContext: true as const } : {}),
      ...(input.sourceProposedPlan === undefined
        ? {}
        : { sourcePlanRef: input.sourceProposedPlan }),
      seen,
    };
    if ((dispatchMode === "steer" || dispatchMode === "restart") && activeRunId !== null) {
      return { type: dispatchMode, targetRunId: activeRunId, ...fields };
    }
    return { type: dispatchMode === "queue" ? "queued-message" : "message", ...fields };
  };
};
