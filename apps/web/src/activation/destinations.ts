import { type Destination, defineDestination } from "@t3tools/client-runtime/activation";
import {
  CHAT_COLUMN,
  chatPanes,
  chatPanesFit,
  paneWithChat,
  splitChatPane,
  openChatTab,
  tabsetsOf,
} from "@t3tools/client-runtime/workspace-layout";
import { selectTab } from "@t3tools/client-runtime/workspace-tabs";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { openChatBeside, openChatInNewTab } from "../chatPanes";
import { activationHandlers } from "./activation";
import { closeThreadPopout, isThreadPoppedOut } from "../threadPopoutStore";
import {
  mainWorkspaceWindowId,
  readWindowLayout,
  saveWindowLayout,
  useWorkspaceLayoutStore,
} from "../workspaceLayoutStore";

/** The main window's chats and the pane the user is in, or undefined before it has any. */
function readFocusedPane() {
  const windowId = mainWorkspaceWindowId();
  const layout = readWindowLayout(windowId);
  if (layout === undefined) return undefined;
  const panes = chatPanes(layout);
  const focusedId = useWorkspaceLayoutStore.getState().focus[windowId]?.paneId;
  const pane = panes.find(({ id }) => id === focusedId) ?? panes[0];
  return pane?.tab === undefined ? undefined : { windowId, layout, pane, tab: pane.tab };
}

/** Adds the thread as a chat tab of the pane the user is in, and leaves them on what they were. */
export function openThreadInBackgroundTab(threadRef: ScopedThreadRef): void {
  if (isThreadPoppedOut(threadRef)) closeThreadPopout(threadRef);
  const focused = readFocusedPane();
  // With no chats there is nothing to stay on.
  if (focused === undefined) return openChatInNewTab(threadRef);
  const { windowId, layout, pane, tab } = focused;
  if (paneWithChat(layout, threadRef) !== undefined) return;
  const next = openChatTab(layout, pane.id, threadRef);
  if (next === undefined) return;
  const shownId = tabsetsOf(layout.root).find(({ id }) => id === pane.id)?.selectedId ?? tab.id;
  saveWindowLayout(windowId, selectTab(next, shownId) ?? next);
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

/** A thread or draft: `open` is what a plain click on this item already does. */
export function threadDestination(
  threadRef: ScopedThreadRef,
  openers: { readonly open: () => void; readonly window?: (() => void) | undefined },
): Destination {
  return defineDestination({
    ...openers,
    background: () => openThreadInBackgroundTab(threadRef),
    beside: () => openThreadInSplit(threadRef),
  });
}
