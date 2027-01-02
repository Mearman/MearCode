import { type Destination, defineDestination } from "@t3tools/client-runtime/activation";
import {
  CHAT_COLUMN,
  chatPaneOf,
  chatPanes,
  chatPanesFit,
  splitChatPane,
} from "@t3tools/client-runtime/workspace-layout";
import { openChatTabBehind } from "@t3tools/client-runtime/open-chats";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { openChatBeside, openChatInNewTab } from "../chatPanes";
import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { activationHandlers } from "./activation";
import {
  openPanelInPlace,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../rightPanelStore";
import { closeThreadPopout, isThreadPoppedOut } from "../threadPopoutStore";
import { moveTabs, panesOf, showTab, tabWindowOf } from "../threadTabs";
import {
  mainWorkspaceWindowId,
  readWindowLayout,
  saveWindowLayout,
  useWorkspaceLayoutStore,
} from "../workspaceLayoutStore";
import { answerOnce, heldNavigationIntent } from "./modifiedNavigation";

/** The main window's chats and the pane the user is in, or undefined before it has any. */
function readFocusedPane() {
  const windowId = mainWorkspaceWindowId();
  const layout = readWindowLayout(windowId);
  if (layout === undefined) return undefined;
  const panes = chatPanes(layout);
  const focusedId = useWorkspaceLayoutStore.getState().focus[windowId]?.paneId;
  const pane = panes.find(({ id }) => id === focusedId) ?? panes[0];
  return pane?.tab === undefined ? undefined : { windowId, layout, pane };
}

/** Adds the thread as a chat tab of the pane the user is in, and leaves them on what they were. */
export function openThreadInBackgroundTab(threadRef: ScopedThreadRef): void {
  if (isThreadPoppedOut(threadRef)) closeThreadPopout(threadRef);
  const focused = readFocusedPane();
  // With no chats there is nothing to stay on.
  if (focused === undefined) return openChatInNewTab(threadRef);
  const { windowId, layout, pane } = focused;
  const next = openChatTabBehind(layout, pane.id, threadRef);
  if (next !== undefined) saveWindowLayout(windowId, next);
}

/** Opens the thread in a split beside the pane the user is in, or a focused tab with no room. */
export function openThreadInSplit(threadRef: ScopedThreadRef): void {
  const focused = readFocusedPane();
  const next = focused && splitChatPane(focused.layout, focused.pane.id, "right", threadRef);
  const room = document.querySelector(`[data-split-id="${CHAT_COLUMN}"]`)?.getBoundingClientRect();
  if (next && room && room.width > 0 && !chatPanesFit(next.layout, room)) {
    openChatInNewTab(threadRef);
    return;
  }
  openChatBeside(threadRef, "right");
}

/** The handlers of a link to a thread, whose own click still opens it in place. */
export const threadLinkHandlers = (threadRef: ScopedThreadRef) =>
  activationHandlers(threadDestination(threadRef, { open: () => {} }));

/** As `defineDestination`, with what its openers navigate to left to them. */
const defineWebDestination: typeof defineDestination = (openers) => {
  const destination = defineDestination(openers);
  return (intent) => answerOnce(() => destination(intent));
};

/** A thread or draft: `open` is what a plain click on this item already does. */
export function threadDestination(
  threadRef: ScopedThreadRef,
  openers: { readonly open: () => void; readonly window?: (() => void) | undefined },
): Destination {
  return defineWebDestination({
    ...openers,
    background: () => openThreadInBackgroundTab(threadRef),
    beside: () => openThreadInSplit(threadRef),
  });
}

const readPanel = (threadRef: ScopedThreadRef) =>
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef);

/** Runs `open`, which adds a panel tab, and leaves every pane on the tab it was showing. */
function openSurfaceInBackground(threadRef: ScopedThreadRef, open: () => void): void {
  const before = readPanel(threadRef);
  const shown = panesOf(threadRef).flatMap(({ selected }) => (selected ? [selected] : []));
  openPanelInPlace(() => {
    open();
    // With no tabs there is nothing to stay on, and closing the panel would hide the new one.
    if (before.surfaces.length === 0) return;
    for (const surface of shown) showTab(threadRef, surface);
    const panels = useRightPanelStore.getState();
    if (before.activeSurfaceId !== null) {
      panels.activateSurface(threadRef, before.activeSurfaceId);
    }
    if (!before.isOpen) panels.close(threadRef);
  });
}

/** Moves the panel tab just opened into a split beside the chat, where there is room. */
export function splitShownSurface(threadRef: ScopedThreadRef): void {
  const { activeSurfaceId, surfaces } = readPanel(threadRef);
  const surface = surfaces.find(({ id }) => id === activeSurfaceId);
  const layout = readWindowLayout(tabWindowOf(threadRef));
  const pane = layout && chatPaneOf(layout, threadRef);
  // Without room, or on a page with no chat, the tab stays focused where it opened.
  if (surface && pane) {
    moveTabs(threadRef, [surface], { to: "edge", paneId: pane.id, edge: "right" });
  }
}

/** Runs `open` and moves the tab it shows into a split. */
function openSurfaceInSplit(threadRef: ScopedThreadRef, open: () => void): void {
  open();
  splitShownSurface(threadRef);
}

/** A panel tab of `threadRef`'s, such as a file, a pull request or a browser page. */
export function surfaceDestination(threadRef: ScopedThreadRef, open: () => void): Destination {
  return defineWebDestination({
    open,
    background: () => openSurfaceInBackground(threadRef, open),
    beside: () => openSurfaceInSplit(threadRef, open),
  });
}

/**
 * Makes a panel open that happens during a click holding a modifier, and that no handler answered,
 * go where the modifier asks: every button and row that adds a file, page, terminal or browser tab.
 */
export function answerModifiedPanelOpens(): void {
  const asHeld =
    <Args extends [ScopedThreadRef, ...unknown[]]>(open: (...args: Args) => void) =>
    (...args: Args): void => {
      const intent = heldNavigationIntent();
      if (intent === undefined) return open(...args);
      surfaceDestination(args[0], () => open(...args))(intent);
    };
  useRightPanelStore.setState((panels) => ({
    open: asHeld(panels.open),
    openAttachment: asHeld(panels.openAttachment),
    openBrowser: asHeld(panels.openBrowser),
    openDevice: asHeld(panels.openDevice),
    openFile: asHeld(panels.openFile),
    openIssue: asHeld(panels.openIssue),
    openLinkedThread: asHeld(panels.openLinkedThread),
    openPullRequest: asHeld(panels.openPullRequest),
    openTerminal: asHeld(panels.openTerminal),
    openThread: asHeld(panels.openThread),
    openWorkflowRun: asHeld(panels.openWorkflowRun),
  }));
}

/** An unsent draft, which `open` shows. A tab or a split holds it as it does a thread. */
export function openDraftDestination(draftId: DraftId, open: () => void): Destination {
  const draft = useComposerDraftStore.getState().getDraftSession(draftId);
  return draft === null
    ? defineDestination({ open })
    : threadDestination(scopeThreadRef(draft.environmentId, draft.threadId), { open });
}
