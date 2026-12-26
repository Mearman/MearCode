import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2GetSendPointInput,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import { messageSenderReference, threadReferenceRef } from "./threadOrigin.ts";

/**
 * What to ask, and of which environment, to find where `message` was sent from. Null when no
 * thread sent it. `environmentId` and `threadId` are the receiving thread's.
 */
export function sendPointRequest(
  message: Pick<OrchestrationV2ConversationMessage, "id" | "senderThreadId" | "linkedSender"> & {
    readonly createdAt: string | DateTime.Utc;
  },
  environmentId: EnvironmentId,
  threadId: ThreadId,
): { readonly sender: ScopedThreadRef; readonly input: OrchestrationV2GetSendPointInput } | null {
  const reference = messageSenderReference(message);
  if (reference === null) return null;
  const sender = threadReferenceRef(reference, environmentId);
  return {
    sender,
    input: {
      threadId: sender.threadId,
      messageId: message.id,
      targetThreadId: threadId,
      sentAt:
        typeof message.createdAt === "string"
          ? DateTime.makeUnsafe(message.createdAt)
          : message.createdAt,
    },
  };
}
