import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  resolveSideThreadOpenTarget,
  type SideThreadOpenIntent,
} from "@t3tools/client-runtime/side-thread";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { SideThreadOpenTarget } from "@t3tools/contracts/settings";

import type { ToolCallDiffTarget } from "../diffPanelStore";
import type { LinkedThreadTarget } from "@t3tools/client-runtime/linked-thread";
import type { useNavigate } from "@tanstack/react-router";

import { openThreadInBackgroundTab, openThreadInSplit } from "../activation/destinations";
import { getClientSettings } from "../hooks/useSettings";
import { linkedThreadRouteParams } from "../linkedThreadSurface";
import { isElementOfAnyWindow } from "./ownerWindow";
import { openPanelInPlace, rightPanelHostRef, useRightPanelStore } from "../rightPanelStore";
import { isThreadPoppedOut } from "../threadPopoutStore";

/** Whether an event started in the side chat pane (`data-side-chat-pane`), which the main chat ignores. */
export function isInSideChatPane(target: EventTarget | null): boolean {
  return isElementOfAnyWindow(target) && target.closest("[data-side-chat-pane]") !== null;
}

/**
 * Opens an embedded side thread's tool diffs in its parent's diff panel and runs its shell commands
 * in the parent's terminal drawer, since the embedded view hides its own. Other panel actions reach
 * the parent through `hostRightPanel`; diff selection and the drawer are not panel state.
 */
export interface SideChatParentPanel {
  /** The thread whose panel shows the embedded one. */
  readonly hostRef: ScopedThreadRef;
  readonly openToolDiff: (target: ToolCallDiffTarget) => void;
  readonly runShellCommand: (command: string) => void;
}

/**
 * Selects the side chat tab of a popped-out parent and navigates to that parent.
 * The router decides whether to focus the pop-out or show its placeholder.
 */
export function openSideChatInPopout(
  threadRef: ScopedThreadRef,
  parentThreadId: ThreadId,
  navigate: (ref: ScopedThreadRef) => void,
): boolean {
  if (isThreadPoppedOut(threadRef)) return false;
  const parentRef = scopeThreadRef(threadRef.environmentId, parentThreadId);
  if (!isThreadPoppedOut(parentRef)) return false;
  openPanelInPlace(() => useRightPanelStore.getState().openThread(parentRef, threadRef.threadId));
  navigate(parentRef);
  return true;
}

/** Resolves an open to the side chat's parent or to the thread's own route. */
export function resolveThreadOpenRoute(
  threadRef: ScopedThreadRef,
  thread: {
    readonly lineage: Pick<OrchestrationV2ThreadShell["lineage"], "sideChat" | "parentThreadId">;
  } | null,
  fromPopout: boolean,
): ScopedThreadRef {
  const parentThreadId = thread?.lineage.sideChat === true ? thread.lineage.parentThreadId : null;
  if (parentThreadId === null) return threadRef;
  const parentRef = scopeThreadRef(threadRef.environmentId, parentThreadId);
  if ((fromPopout || getClientSettings().focusPoppedOutThreads) && isThreadPoppedOut(threadRef)) {
    return threadRef;
  }
  // The caller goes to the parent itself.
  openPanelInPlace(() => useRightPanelStore.getState().openThread(parentRef, threadRef.threadId));
  return parentRef;
}

/**
 * Whether `panelRef`'s right panel can show `threadRef` as a tab: a thread of the same environment
 * that is not the one the panel belongs to.
 */
function canOpenThreadInPanel(
  threadRef: ScopedThreadRef,
  panelRef: ScopedThreadRef | null,
): panelRef is ScopedThreadRef {
  if (panelRef === null) return false;
  const host = rightPanelHostRef(panelRef);
  return host.environmentId === threadRef.environmentId && host.threadId !== threadRef.threadId;
}

/**
 * Opens a side chat or subagent where the click asked: as a tab beside `panelRef`, the thread the
 * click happened in, or on the main screen through `navigate`. Returns where it went.
 */
export function openSideThread(input: {
  readonly threadRef: ScopedThreadRef;
  readonly panelRef: ScopedThreadRef | null;
  readonly intent: SideThreadOpenIntent;
  readonly navigate: (threadRef: ScopedThreadRef) => void;
}): SideThreadOpenTarget {
  const { threadRef, panelRef } = input;
  if (input.intent === "background") {
    openThreadInBackgroundTab(threadRef);
    return "main";
  }
  if (input.intent === "beside") {
    openThreadInSplit(threadRef);
    return "main";
  }
  const settings = getClientSettings();
  const target = resolveSideThreadOpenTarget({
    preference: settings.sideThreadOpenTarget,
    intent: input.intent,
    panelAvailable:
      !(settings.focusPoppedOutThreads && isThreadPoppedOut(threadRef)) &&
      canOpenThreadInPanel(threadRef, panelRef),
  });
  if (target === "panel" && panelRef !== null) {
    useRightPanelStore.getState().openThread(panelRef, threadRef.threadId);
  } else {
    input.navigate(threadRef);
  }
  return target;
}

/**
 * Opens the read-only view of a linked environment's thread where the click asked: as a tab in
 * `panelRef`'s right panel, or on the main screen, which is also where it goes without a panel.
 */
export function openLinkedThreadRead(input: {
  readonly panelRef: ScopedThreadRef | null;
  readonly target: LinkedThreadTarget;
  readonly intent: SideThreadOpenIntent;
  readonly navigate: ReturnType<typeof useNavigate>;
}) {
  const { panelRef, target } = input;
  const settings = getClientSettings();
  const place = resolveSideThreadOpenTarget({
    preference: settings.sideThreadOpenTarget,
    intent: input.intent,
    panelAvailable:
      panelRef !== null && !(settings.focusPoppedOutThreads && isThreadPoppedOut(target)),
  });
  if (place === "panel" && panelRef !== null) {
    useRightPanelStore.getState().openLinkedThread(panelRef, target);
    return;
  }
  void input.navigate({
    to: "/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId",
    params: linkedThreadRouteParams(target),
  });
}
