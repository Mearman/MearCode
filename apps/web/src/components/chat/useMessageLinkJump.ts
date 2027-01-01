import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useLocation } from "@tanstack/react-router";
import { useEffect } from "react";

import { isThreadRoutePathname } from "../../threadRoutes";

/**
 * Asks this thread's timeline for the message the address names (`?message=`). With `onlyIn`, only
 * while the address is that thread's: the other chats of a split window have other messages.
 */
export function useMessageLinkJump(threadKey: string, onlyIn: ScopedThreadRef | null) {
  const messageId = useLocation({
    select: ({ pathname, searchStr }) =>
      onlyIn === null || isThreadRoutePathname(pathname, onlyIn)
        ? new URLSearchParams(searchStr).get("message")
        : null,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the address's message to the jump store the timeline reads
  useEffect(() => {
    if (messageId) requestThreadMessageJump(threadKey, MessageId.make(messageId));
  }, [messageId, threadKey]);
}
