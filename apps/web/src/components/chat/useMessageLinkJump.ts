import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import { useLocation } from "@tanstack/react-router";
import { useEffect } from "react";

/** Asks this thread's timeline for the message the address names (`?message=`). */
export function useMessageLinkJump(threadKey: string) {
  const messageId = useLocation({
    select: (location) => new URLSearchParams(location.searchStr).get("message"),
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the address's message to the jump store the timeline reads
  useEffect(() => {
    if (messageId) requestThreadMessageJump(threadKey, MessageId.make(messageId));
  }, [messageId, threadKey]);
}
