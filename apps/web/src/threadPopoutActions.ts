import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { type M, msg } from "gt-react";

import { toastManager } from "./components/ui/toast";
import type { LinkedThreadTarget } from "@t3tools/client-runtime/linked-thread";
import { useOwnerWindow } from "./lib/ownerWindow";
import {
  closeThreadPopout,
  openThreadPopout,
  threadPopoutsSupported,
  useThreadPopoutStore,
} from "./threadPopoutStore";
import { buildThreadRouteParams } from "./threadRoutes";

/** Opens the thread in its own window. A failure leaves the thread where it is and says so. */
export function popOutThread(threadRef: ScopedThreadRef, m: M, linked?: LinkedThreadTarget): void {
  const reportFailure = (error?: unknown) => {
    toastManager.add({
      type: "error",
      title: m(msg("Could not open the thread window")),
      ...(error instanceof Error ? { description: error.message } : {}),
    });
  };
  void openThreadPopout(threadRef, undefined, linked).then((opened) => {
    if (!opened) reportFailure();
  }, reportFailure);
}

/**
 * What an explicit "new window" click does: a thread window on desktop, whatever the pop-out
 * setting says, and a new tab at `href` in a browser, which has no thread windows.
 */
export function openThreadInNewWindow(input: {
  readonly threadRef: ScopedThreadRef;
  /** Set for a linked environment's thread, which this client only reads. */
  readonly linked?: LinkedThreadTarget | undefined;
  readonly href: string;
  readonly m: M;
}): void {
  if (threadPopoutsSupported) popOutThread(input.threadRef, input.m, input.linked);
  else window.open(input.href, "_blank", "noopener");
}

/**
 * For a chat in an extra window: brings it back to the main window, which comes to the front. Null in the
 * main window, which has nowhere to return to.
 */
export function useReturnToMainWindow(threadRef: ScopedThreadRef | null): (() => void) | null {
  const view = useOwnerWindow();
  // In an extra window this is a router that brings the main window forward.
  const navigate = useNavigate();
  const isExtra = useThreadPopoutStore((state) =>
    state.popouts.some((popout) => popout.window === view),
  );
  if (!isExtra || threadRef === null) return null;
  return () => {
    closeThreadPopout(threadRef);
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(threadRef) });
  };
}
