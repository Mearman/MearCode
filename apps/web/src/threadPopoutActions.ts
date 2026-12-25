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

type LoadThreadPopoutChat = Parameters<typeof openThreadPopout>[1];
let loadChat: LoadThreadPopoutChat | undefined;

/**
 * The host that draws pop-outs supplies the import(). The EPUB preview page reaches this module
 * through thread links, and an import() here makes Rolldown split the main bundle into extra
 * startup chunks.
 */
export function provideThreadPopoutChat(load: LoadThreadPopoutChat): void {
  loadChat = load;
}

/** Opens the thread in its own window. A failure leaves the thread where it is and says so. */
export function popOutThread(threadRef: ScopedThreadRef, m: M, linked?: LinkedThreadTarget): void {
  const reportFailure = (error?: unknown) => {
    toastManager.add({
      type: "error",
      title: m(msg("Could not open the thread window")),
      ...(error instanceof Error ? { description: error.message } : {}),
    });
  };
  // The EPUB preview page has no host, and its links never pop a thread out.
  if (loadChat === undefined) return reportFailure();
  void openThreadPopout(threadRef, loadChat, linked).then((opened) => {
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
 * For the chat a thread pop-out shows: closes the window and shows its thread in the main window,
 * which comes to the front. Null in the main window, which has nowhere to return to.
 */
export function useReturnToMainWindow(): (() => void) | null {
  const view = useOwnerWindow();
  // In a pop-out this is the pop-out's router, which brings the main window forward.
  const navigate = useNavigate();
  const threadRef = useThreadPopoutStore(
    (state) => state.popouts.find((popout) => popout.window === view)?.threadRef,
  );
  if (threadRef === undefined) return null;
  return () => {
    closeThreadPopout(threadRef);
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(threadRef) });
  };
}
