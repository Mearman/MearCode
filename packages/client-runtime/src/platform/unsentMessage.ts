import type { CommandId, EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { CommandOutboxEntry } from "./storedAction.ts";

/** What both mobile queues know of a message before anything is uploaded or checked out for it. */
export interface UnsentMessage {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly commandId: CommandId;
  readonly text: string;
  readonly context?: OrchestrationMessageContext | undefined;
  readonly modelSelection?: ModelSelection | undefined;
  readonly runtimeMode?: RuntimeMode | undefined;
  readonly interactionMode?: ProviderInteractionMode | undefined;
  readonly createdAt: string;
  /** Why it was refused. It is not sent again before the person asks for that. */
  readonly failure?: string | undefined;
}

export interface StoredUnsentMessage {
  readonly type: "message" | "queued-message" | "new-thread-draft";
  readonly message: UnsentMessage;
  /** The rest of the message, as JSON that only the app itself reads. */
  readonly local: unknown;
}

/**
 * The entry of a message that its app still has to prepare. Throws if `createdAt` is no time. It has
 * no way to hold "send it as the server sees fit": whoever reads it back does so after the message
 * waited, when that could change a run the person never saw.
 */
export const unsentMessageEntry = ({
  type,
  message,
  local,
}: StoredUnsentMessage): CommandOutboxEntry => {
  const { context, modelSelection, runtimeMode, interactionMode, failure } = message;
  const written = {
    messageId: message.messageId,
    text: message.text,
    ...(context === undefined ? {} : { context }),
    ...(modelSelection === undefined ? {} : { modelSelection }),
    ...(runtimeMode === undefined ? {} : { runtimeMode }),
    ...(interactionMode === undefined ? {} : { interactionMode }),
    creationSource: "mobile" as const,
  };
  return {
    commandId: message.commandId,
    environmentId: message.environmentId,
    threadId: message.threadId,
    action:
      type === "new-thread-draft" ? { type, ...written } : { type, ...written, attachments: [] },
    queuedAt: DateTime.makeUnsafe(message.createdAt),
    shown: { thread: null, latestRunId: null },
    ...(failure === undefined
      ? { state: "waiting" as const }
      : { state: "failed" as const, failure: { reason: "refused", detail: failure } }),
    cursors: [],
    local,
  };
};

const encodeEntry = Schema.encodeSync(CommandOutboxEntry);
/** The entry as `importEntries` takes it, or none for a message that no entry can hold. */
export const encodeUnsentMessage: (message: StoredUnsentMessage) => Option.Option<unknown> =
  Option.liftThrowable((message) => encodeEntry(unsentMessageEntry(message)));

/** The message of an entry that `unsentMessageEntry` made, and undefined for any other entry. */
export const unsentMessageOf = (entry: CommandOutboxEntry): StoredUnsentMessage | undefined => {
  const { action, local, failure } = entry;
  if (
    local === undefined ||
    (action.type !== "message" &&
      action.type !== "queued-message" &&
      action.type !== "new-thread-draft")
  ) {
    return undefined;
  }
  const { messageId, text, context, modelSelection, runtimeMode, interactionMode } = action;
  return {
    type: action.type,
    message: {
      environmentId: entry.environmentId,
      threadId: entry.threadId,
      messageId,
      commandId: entry.commandId,
      text,
      ...(context === undefined ? {} : { context }),
      ...(modelSelection === undefined ? {} : { modelSelection }),
      ...(runtimeMode === undefined ? {} : { runtimeMode }),
      ...(interactionMode === undefined ? {} : { interactionMode }),
      createdAt: DateTime.formatIso(entry.queuedAt),
      ...(failure?.detail === undefined ? {} : { failure: failure.detail }),
    },
    local,
  };
};
