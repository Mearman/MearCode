import { useAtomValue } from "@effect/atom-react";
import {
  type ClosedOutboxNotice,
  type OutboxNotice,
  type OutboxNoticeAnswer,
  outboxNoticeButtons,
} from "@t3tools/client-runtime/state/outbox-notices";
import { useMessages } from "gt-react";
import { useEffect, useRef } from "react";

import { threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { toastManager } from "./ui/toast";
import { stackedThreadToast } from "./ui/toastHelpers";

/** Shows each change stored in this browser that will not be sent, until it is dismissed. */
export function OutboxNoticeToasts() {
  const notices = useAtomValue(threadEnvironment.outboxNoticesAtom);
  const closeNotice = useAtomCommand(threadEnvironment.closeOutboxNotice);
  return <OutboxNoticeToastList notices={notices} onAnswer={closeNotice} />;
}

export function OutboxNoticeToastList(props: {
  readonly notices: ReadonlyArray<OutboxNotice>;
  readonly onAnswer: (notice: ClosedOutboxNotice) => unknown;
}) {
  const m = useMessages();
  const { notices, onAnswer } = props;
  // Null once answered here, until the notice is gone.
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
    for (const { id, title, description, about } of notices) {
      if (toasts.current.has(id)) continue;
      const answer = (given: OutboxNoticeAnswer) => {
        // Closed by this component, or answered already.
        if (toasts.current.get(id) !== toastId) return;
        toasts.current.set(id, null);
        toastManager.close(toastId);
        onAnswer({ about, answer: given });
      };
      const deletes = outboxNoticeButtons(about).find((button) => button.answer === "delete");
      const toastId = toastManager.add({
        ...stackedThreadToast({
          type: "warning",
          title: m(title),
          description: m(description),
          timeout: 0,
          ...(deletes === undefined
            ? {}
            : {
                actionProps: {
                  children: m(deletes.title),
                  onClick: () => answer(deletes.answer),
                },
              }),
        }),
        onClose: () => answer("dismiss"),
      });
      toasts.current.set(id, toastId);
    }
  }, [notices, m, onAnswer]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the toasts outlive this component, and the next mount would add them again
  useEffect(() => {
    const open = toasts.current;
    return () => {
      const ids = [...open.values()];
      open.clear();
      for (const toastId of ids) if (toastId !== null) toastManager.close(toastId);
    };
  }, []);

  return null;
}
