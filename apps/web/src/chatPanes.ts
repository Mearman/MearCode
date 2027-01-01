import {
  chatPaneOf,
  chatPanes,
  type ChatPane,
  closeChatPane,
  keepChatPane,
  maximizeChatPane,
  maximizedPane,
  MIN_CHAT_HEIGHT,
  MIN_CHAT_WIDTH,
  moveDivider,
  nextChatPane,
  type PaneEdge,
  splitChatPane,
  stepChatPane,
  type WorkspaceLayout,
  workspaceTabId,
  type WorkspaceThread,
  isHomePaneId,
  workspaceTabsets,
} from "@t3tools/client-runtime/workspace-layout";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { AnyRouter } from "@tanstack/react-router";

import { useComposerDraftStore } from "./composerDraftStore";
import { getClientSettings } from "./hooks/useSettings";
import { requestWorkspaceFocus } from "./lib/workspaceFocus";
import { closeThreadPopout, isThreadPoppedOut } from "./threadPopoutStore";
import { readUserTab, threadRefOf } from "./threadTabs";
import {
  buildDraftThreadRouteParams,
  buildThreadRouteParams,
  resolveThreadRouteTarget,
} from "./threadRoutes";
import {
  mainWorkspaceWindowId,
  readShownLayout,
  readWindowLayout,
  saveChatFocus,
  saveWindowLayout,
  useWorkspaceLayoutStore,
} from "./workspaceLayoutStore";

/** How much of a pane, from each side, opens a dropped thread at that side. */
const EDGE_SHARE = 0.3;

// What the user can do with the chats of the main window. A thread's own window has one chat.

interface Chats {
  readonly windowId: string;
  readonly layout: WorkspaceLayout;
  readonly focusedPaneId: string;
  /** False while the window shows a page without chats, which come back as they were. */
  readonly onScreen: boolean;
}

function readChats(windowId = mainWorkspaceWindowId()): Chats | undefined {
  const layout = readWindowLayout(windowId);
  if (layout === undefined) return undefined;
  const { focus, shownChats } = useWorkspaceLayoutStore.getState();
  const chats = chatPanes(layout);
  const focused = chats.find(({ id }) => id === focus[windowId]?.paneId) ?? chats[0];
  if (focused?.tab === undefined) return undefined;
  return {
    windowId,
    layout,
    focusedPaneId: focused.id,
    onScreen: shownChats[windowId] !== undefined,
  };
}

/** Where the window's link still is while the user goes to another chat. */
function focusOn(
  { windowId, layout, focusedPaneId }: Chats,
  paneId: string,
  target: WorkspaceThread,
) {
  const from =
    useWorkspaceLayoutStore.getState().focus[windowId]?.leaving ??
    chatPanes(layout).find(({ id }) => id === focusedPaneId)?.tab?.id;
  return { paneId, leaving: from === workspaceTabId(target) ? undefined : from };
}

/** Puts the user in a chat of the window. `takeFocus` also puts the keyboard in its composer. */
export function goToChatPane(
  paneId: string,
  {
    windowId,
    takeFocus = false,
  }: { readonly windowId?: string; readonly takeFocus?: boolean } = {},
): void {
  const chats = readChats(windowId);
  const target = chats && chatPanes(chats.layout).find(({ id }) => id === paneId);
  if (chats === undefined || target?.tab === undefined) return;
  // Its link would bring the thread's own window forward instead of leading here.
  const { data } = target.tab;
  if (getClientSettings().focusPoppedOutThreads && isThreadPoppedOut(data)) return;
  saveChatFocus(chats.windowId, focusOn(chats, paneId, data));
  if (takeFocus) requestWorkspaceFocus({ area: "composer" });
}

/** Puts the user in the pane that shows a thread's chat. */
export function goToChat(threadRef: ScopedThreadRef): void {
  const chats = readChats();
  const pane = chats && chatPaneOf(chats.layout, threadRef);
  if (pane !== undefined) goToChatPane(pane.id, { takeFocus: true });
}

/** The link to a chat, which for a thread that has not started is its draft's. */
export function chatRoute({ environmentId, threadId }: WorkspaceThread) {
  const threadRef = scopeThreadRef(environmentId, threadId);
  const draftId = readUnstartedDraftId(threadRef);
  return draftId === null
    ? ({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(threadRef) } as const)
    : ({ to: "/draft/$draftId", params: buildDraftThreadRouteParams(draftId) } as const);
}

/** The draft of a thread that has not started. Null once the server has the thread. */
export function readUnstartedDraftId(threadRef: ScopedThreadRef) {
  const drafts = useComposerDraftStore.getState();
  const draftId = drafts.getDraftIdByRef(threadRef);
  const session = draftId === null ? null : drafts.getDraftSession(draftId);
  return session === null || session.promotedTo ? null : draftId;
}

let router: AnyRouter | undefined;
const navigate = (threadRef: ScopedThreadRef) => void router?.navigate(chatRoute(threadRef));

/** The app's router, which a drag from the sidebar or the command palette has no component to get from. */
export function provideChatRouter(next: AnyRouter): void {
  router = next;
}

/** Opens a thread in a pane of its own beside another chat, by default the one the user is in. */
export function openChatBeside(
  threadRef: ScopedThreadRef,
  edge: PaneEdge,
  besidePaneId?: string,
): void {
  const chats = readChats();
  // The user asks for it here.
  if (isThreadPoppedOut(threadRef)) closeThreadPopout(threadRef);
  const next =
    chats && splitChatPane(chats.layout, besidePaneId ?? chats.focusedPaneId, edge, threadRef);
  if (chats === undefined || next === undefined) {
    navigate(threadRef);
    return;
  }
  if (!chats.onScreen) {
    saveWindowLayout(chats.windowId, next.layout);
    navigate(threadRef);
    return;
  }
  saveWindowLayout(chats.windowId, next.layout, {
    ...focusOn(chats, next.paneId, threadRef),
    opened: true,
  });
  requestWorkspaceFocus({ area: "composer" });
}

/** Opens a thread in the place of the chat in a pane. */
export function openChatInPane(threadRef: ScopedThreadRef, paneId: string): void {
  const chats = readChats();
  const shown = chats && chatPaneOf(chats.layout, threadRef);
  if (shown === undefined) goToChatPane(paneId);
  navigate(threadRef);
}

/**
 * Runs what goes to a thread, such as starting a new one, so that the thread opens in a pane of its
 * own beside the chat the user is in. The thread is known only once it is on its way.
 */
export async function runBesideChat(edge: PaneEdge, run: () => Promise<void>): Promise<void> {
  const stop = router?.subscribe("onBeforeNavigate", ({ toLocation }) => {
    const target = resolveThreadRouteTarget(router?.matchRoutes(toLocation).at(-1)?.params ?? {});
    const session =
      target?.kind === "draft"
        ? useComposerDraftStore.getState().getDraftSession(target.draftId)
        : undefined;
    const threadRef = target?.kind === "server" ? target.threadRef : session;
    const chats = readChats();
    if (!threadRef || chats === undefined) return;
    stop?.();
    const next = splitChatPane(chats.layout, chats.focusedPaneId, edge, threadRef);
    if (next !== undefined) saveWindowLayout(chats.windowId, next.layout);
  });
  try {
    await run();
  } finally {
    stop?.();
  }
}

/**
 * The edge of a pane that a thread would open at, dropped at a point of it, or "center" to open in
 * the chat's place. An edge counts only if both chats have room to be used then.
 */
export function chatDropEdge(
  point: { readonly x: number; readonly y: number },
  pane: DOMRect,
): PaneEdge | "center" {
  const across = (point.x - pane.left) / pane.width;
  const down = (point.y - pane.top) / pane.height;
  const edges = [
    { edge: "left", distance: across, fits: pane.width >= 2 * MIN_CHAT_WIDTH },
    { edge: "right", distance: 1 - across, fits: pane.width >= 2 * MIN_CHAT_WIDTH },
    { edge: "top", distance: down, fits: pane.height >= 2 * MIN_CHAT_HEIGHT },
    { edge: "bottom", distance: 1 - down, fits: pane.height >= 2 * MIN_CHAT_HEIGHT },
  ] as const;
  const [nearest] = edges
    .filter(({ distance, fits }) => fits && distance < EDGE_SHARE)
    .toSorted((left, right) => left.distance - right.distance);
  return nearest?.edge ?? "center";
}

/** Closes a chat's pane, by default the one the user is in. The last one stays. */
export function closeChat(paneId?: string): boolean {
  const chats = readChats();
  if (chats === undefined || !chats.onScreen) return false;
  const closing = paneId ?? chats.focusedPaneId;
  const closed = closeChatPane(chats.layout, closing);
  if (closed === undefined) return false;
  const next = chatPanes(closed.layout).find(({ id }) => id === closed.nextPaneId)?.tab;
  const moves = closing === chats.focusedPaneId && next !== undefined;
  saveWindowLayout(
    chats.windowId,
    closed.layout,
    moves ? focusOn(chats, closed.nextPaneId, next.data) : undefined,
  );
  if (moves) requestWorkspaceFocus({ area: "composer" });
  return true;
}

/** Closes every pane but one. */
export function keepOnlyChat(paneId: string): void {
  const chats = readChats();
  const kept = chats && chatPanes(chats.layout).find(({ id }) => id === paneId)?.tab;
  if (!chats || !kept) return;
  saveWindowLayout(
    chats.windowId,
    keepChatPane(chats.layout, paneId),
    focusOn(chats, paneId, kept.data),
  );
}

const readSplitChats = (): Chats | undefined => {
  const chats = readChats();
  return chats?.onScreen === true && chatPanes(chats.layout).length > 1 ? chats : undefined;
};

/** Gives a pane all the room, by default the one the user is in, or gives every pane its room back. */
export function toggleChatMaximized(paneId?: string): boolean {
  const chats = readMaximizable();
  if (chats === undefined) return false;
  const maximized = maximizedPane(chats.layout) !== undefined;
  const target = paneId ?? readUserTabPane(chats) ?? chats.focusedPaneId;
  saveWindowLayout(chats.windowId, maximizeChatPane(chats.layout, maximized ? undefined : target));
  if (paneId !== undefined && !maximized) goToChatPane(paneId);
  return true;
}

/** The window's chats, if they share their room with other chats or with panes of tabs. */
const readMaximizable = (): Chats | undefined => {
  const chats = readChats();
  const shown = chats?.onScreen === true ? readShownLayout(chats.windowId) : undefined;
  const panes = shown && workspaceTabsets(shown).filter(({ id }) => !isHomePaneId(id));
  return panes !== undefined && panes.length > 1 ? chats : undefined;
};

/** The pane of tabs the user is in, if it is one that can have all the room. */
function readUserTabPane({ windowId, layout, focusedPaneId }: Chats): string | undefined {
  const chat = chatPanes(layout).find(({ id }) => id === focusedPaneId)?.tab?.data;
  const paneId = chat && readUserTab(threadRefOf(chat))?.paneId;
  const shown = readShownLayout(windowId);
  return paneId !== undefined &&
    !isHomePaneId(paneId) &&
    shown !== undefined &&
    workspaceTabsets(shown).some(({ id }) => id === paneId)
    ? paneId
    : undefined;
}

export function goToNextChat(step: 1 | -1): boolean {
  const chats = readSplitChats();
  const next = chats && nextChatPane(chats.layout, chats.focusedPaneId, step);
  if (next === undefined) return false;
  goToChatPane(next.id, { takeFocus: true });
  return true;
}

/** Moves a chat's pane one step towards an edge, as dragging it there would. */
export function moveChat(edge: PaneEdge, paneId?: string): boolean {
  const chats = readSplitChats();
  const next = chats && stepChatPane(chats.layout, paneId ?? chats.focusedPaneId, edge);
  if (chats === undefined || next === undefined) return false;
  saveWindowLayout(chats.windowId, next);
  return true;
}

/** The edges a chat's pane can still move towards. */
export function readChatMoves(paneId?: string): ReadonlyArray<PaneEdge> {
  const chats = readSplitChats();
  if (chats === undefined) return [];
  const { layout, focusedPaneId } = chats;
  return (["left", "right", "top", "bottom"] as const).filter(
    (edge) => stepChatPane(layout, paneId ?? focusedPaneId, edge) !== undefined,
  );
}

/** Whether a pane of the main window can take the room of others. */
export const readCanMaximize = (): boolean => readMaximizable() !== undefined;

export const readIsChatMaximized = (): boolean => {
  const chats = readMaximizable();
  return chats !== undefined && maximizedPane(chats.layout) !== undefined;
};

/** Moves the line between two panes, and says how the two share their room then. */
export function resizeChats(windowId: string, splitId: string, firstIndex: number, share: number) {
  const layout = readWindowLayout(windowId);
  // The panes a small window shows are not all of its layout's, whose sizes stay for a larger one.
  if (layout === undefined || (readShownLayout(windowId) ?? layout) !== layout) return;
  saveWindowLayout(windowId, moveDivider(layout, splitId, firstIndex, share));
}

/** The thread of the chat the user is in, in the main window. */
export function readFocusedChat(): ScopedThreadRef | undefined {
  const chats = readChats();
  const tab = chats?.onScreen
    ? chatPanes(chats.layout).find(({ id }) => id === chats.focusedPaneId)?.tab
    : undefined;
  return tab && scopeThreadRef(tab.data.environmentId, tab.data.threadId);
}

/** Whether the main window shows a chat now. */
export const readHasChats = (): boolean => readChats()?.onScreen === true;

/** Whether the main window shows several chats, or one of several. */
export const readIsSplit = (): boolean => readSplitChats() !== undefined;

/** The chats of a window in the order a switcher lists them. */
export function useChatPanes(windowId: string): ReadonlyArray<ChatPane> {
  const layout = useWorkspaceLayoutStore((state) => state.layouts[windowId]);
  return layout === undefined ? [] : chatPanes(layout);
}
