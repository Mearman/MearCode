import { useAtomValue } from "@effect/atom-react";
import { useMessages } from "gt-react";
import { useEffect, useRef } from "react";

import { threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { toastManager } from "./ui/toast";
import { stackedThreadToast } from "./ui/toastHelpers";

/** Shows each change stored in this browser that will not be sent, until it is dismissed. */
export function OutboxNoticeToasts() {
  const m = useMessages();
  const notices = useAtomValue(threadEnvironment.outboxNoticesAtom);
  const discard = useAtomCommand(threadEnvironment.discardStored);
  // Null once closed here: what cannot be read stays stored and is shown again after a reload.
  const toasts = useRef(new Map<string, ReturnType<typeof toastManager.add> | null>());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens and closes imperative toastManager toasts to match the stored notices
  useEffect(() => {
    const listed = new Set(notices.map(({ id }) => id));
    for (const [id, toastId] of toasts.current) {
      if (listed.has(id)) continue;
      toasts.current.delete(id);
      // Dismissed in another tab.
      if (toastId !== null) toastManager.close(toastId);
    }
    for (const { id, commandId, title, description } of notices) {
      if (toasts.current.has(id)) continue;
      const toastId = toastManager.add({
        ...stackedThreadToast({
          type: "warning",
          title: m(title),
          description: m(description),
          timeout: 0,
        }),
        onClose: () => {
          if (!toasts.current.has(id)) return;
          toasts.current.set(id, null);
          if (commandId !== undefined) void discard(commandId);
        },
      });
      toasts.current.set(id, toastId);
    }
  }, [notices, m, discard]);

  return null;
}
