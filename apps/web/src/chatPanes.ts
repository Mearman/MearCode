import {
  chatPaneOf,
  chatPanes,
  type ChatPane,
  chatTabPlace,
  type ChatTabPlace,
  closeChatPane,
  closeChatTab,
  keepChatTab,
  nextChatTab,
  openChatTab,
  paneWithChat,
  stepChatTab,
  stepChatTabInPane,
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

import { useClosedViewStore } from "./closedViewStore";
import { useComposerDraftStore } from "./composerDraftStore";
import { getClientSettings } from "./hooks/useSettings";
import { requestWorkspaceFocus } from "./lib/workspaceFocus";
import {
  forgetThreadPopoutCitation,
  isThreadPoppedOut,
  revealPopout,
  useThreadPopoutStore,
  workingThreadPopout,
} from "./threadPopoutStore";
import { readUserTab, tabWindowOf, threadRefOf } from "./threadTabs";
import { selectTab } from "@t3tools/client-runtime/workspace-tabs";
import {
  EMPTY_WINDOW_LAYOUT,
  giveChat,
  takeChat,
  type WindowPlace,
} from "@t3tools/client-runtime/workspace-windows";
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
  saveWindowLayouts,
  useWorkspaceLayoutStore,
} from "./workspaceLayoutStore";

/** How much of a pane, from each side, opens a dropped thread at that side. */
const EDGE_SHARE = 0.3;

// What the user can do with the chats of a window. Without a window or a thread that names it, the
// functions are about the main window, which the app's menus and the command palette are for.

interface Chats {
  readonly windowId: string;
  readonly layout: WorkspaceLayout;
  readonly focusedPaneId: string;
  /** False while the window shows a page without chats, which come back as they were. */
  readonly onScreen: boolean;
}

/** The window that has a thread's chat, or the main one. */
const windowOf = (threadRef: ScopedThreadRef | undefined): string =>
  threadRef === undefined ? mainWorkspaceWindowId() : tabWindowOf(threadRef);

const isMain = (windowId: string): boolean => windowId === mainWorkspaceWindowId();

const popoutOf = (windowId: string) =>
  useThreadPopoutStore.getState().popouts.find(({ key }) => key === windowId);

/** Brings the window to the front that the user goes to, unless they are in it. */
export function raiseWindow(windowId: string): void {
  const popout = popoutOf(windowId);
  if (workingThreadPopout() === popout) return;
  if (popout !== undefined) void revealPopout(popout);
  else void window.desktopBridge?.revealWindow();
}

/** Puts the keyboard in the composer of the chat the user goes to, and its window in front. */
function focusComposer(windowId: string): void {
  requestWorkspaceFocus({ area: "composer" }, popoutOf(windowId)?.window.document);
  raiseWindow(windowId);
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
  const isAway = isMain(chats.windowId) && isThreadPoppedOut(data);
  if (isAway && getClientSettings().focusPoppedOutThreads) return;
  saveChatFocus(chats.windowId, focusOn(chats, paneId, data));
  if (takeFocus) focusComposer(chats.windowId);
}

/** Puts the user in the pane that shows a thread's chat. */
export function goToChat(threadRef: ScopedThreadRef): void {
  const windowId = windowOf(threadRef);
  const chats = readChats(windowId);
  const pane = chats && chatPaneOf(chats.layout, threadRef);
  if (pane !== undefined) goToChatPane(pane.id, { windowId, takeFocus: true });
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
  if (isThreadPoppedOut(threadRef)) {
    returnChat(threadRef, { paneId: besidePaneId ?? chats?.focusedPaneId ?? "", edge });
    return;
  }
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
  focusComposer(chats.windowId);
}

// Chats as tabs of a pane. A pane shows one of its chats, and the others wait as tabs.

/** Saves a layout in which the user goes to a chat, which the window's link then follows. */
function goToChatIn(chats: Chats, layout: WorkspaceLayout, threadRef: ScopedThreadRef): void {
  const pane = chatPaneOf(layout, threadRef);
  if (pane === undefined) return;
  if (!chats.onScreen && isMain(chats.windowId)) {
    saveWindowLayout(chats.windowId, layout);
    navigate(threadRef);
    return;
  }
  saveWindowLayout(chats.windowId, layout, {
    ...focusOn(chats, pane.id, threadRef),
    opened: true,
  });
  focusComposer(chats.windowId);
}

/** Shows a chat that waits as a tab in its pane, and puts the user there. */
export function showChatTab(threadRef: ScopedThreadRef): void {
  const chats = readChats(windowOf(threadRef));
  const pane = chats && paneWithChat(chats.layout, threadRef);
  if (chats === undefined || pane === undefined) {
    navigate(threadRef);
    return;
  }
  const next = selectTab(chats.layout, workspaceTabId(threadRef)) ?? chats.layout;
  goToChatIn(chats, next, threadRef);
}

/**
 * Opens a thread as a tab it keeps, in a pane or else the one the user is in, at an index among the
 * chats there or after the one it shows. A thread open in another tab moves there.
 */
export function openChatInNewTab(
  threadRef: ScopedThreadRef,
  paneId?: string,
  index?: number,
): void {
  const chats = readChats();
  // The user asks for it here.
  if (isThreadPoppedOut(threadRef)) {
    returnChat(threadRef, { paneId: paneId ?? chats?.focusedPaneId ?? "", index });
    return;
  }
  const next = chats && openChatTab(chats.layout, paneId ?? chats.focusedPaneId, threadRef, index);
  if (chats === undefined || next === undefined) {
    if (chats !== undefined && paneWithChat(chats.layout, threadRef) !== undefined) {
      showChatTab(threadRef);
    } else navigate(threadRef);
    return;
  }
  goToChatIn(chats, next, threadRef);
}

/**
 * Opens a closed chat tab again where it was, or in the pane the user is in where that pane is
 * gone. Leaves the user where they are: going there is the caller's. Says whether it opened.
 */
export function reopenChatTab(
  threadRef: ScopedThreadRef,
  { paneId, index, windowId }: ChatTabPlace & { readonly windowId?: string | undefined },
): boolean {
  const isOpen = useThreadPopoutStore.getState().popouts.some(({ key }) => key === windowId);
  const chats = readChats(isOpen ? windowId : undefined);
  if (chats === undefined) return false;
  const hasPane = chatPanes(chats.layout).some(({ id }) => id === paneId);
  const next = openChatTab(
    chats.layout,
    hasPane ? paneId : chats.focusedPaneId,
    threadRef,
    hasPane ? index : undefined,
  );
  if (next === undefined) return paneWithChat(chats.layout, threadRef) !== undefined;
  saveWindowLayout(chats.windowId, next);
  return true;
}

/** Where a thread's chat tab is, to open it there again after it closes. */
export function readChatTabPlace(
  threadRef: ScopedThreadRef,
): (ChatTabPlace & { readonly windowId: string }) | undefined {
  const chats = readChats(windowOf(threadRef));
  const place = chats && chatTabPlace(chats.layout, threadRef);
  return place && { ...place, windowId: chats.windowId };
}

/** Whether the main window has a thread's chat as a tab, shown or waiting. */
export function readHasChatTab(threadRef: ScopedThreadRef): boolean {
  const chats = readChats();
  return chats !== undefined && paneWithChat(chats.layout, threadRef) !== undefined;
}

/**
 * Closes a thread's chat tab, by default the one the user is in. The pane shows the chat shown before it,
 * or closes when it had no other. The main window's last chat stays. An extra window closes with its last
 * tab. The thread runs on.
 */
export function closeChatTabOf(threadRef?: ScopedThreadRef): boolean {
  const target = threadRef ?? readFocusedChat();
  const chats = readChats(windowOf(target));
  if (chats === undefined || !chats.onScreen || target === undefined) return false;
  const place = chatTabPlace(chats.layout, target);
  const closed = isMain(chats.windowId)
    ? closeChatTab(chats.layout, target)
    : takeChat(chats.layout, target);
  if (closed === undefined || place === undefined) return false;
  useClosedViewStore
    .getState()
    .remember({ kind: "chat", threadRef: target, ...place, ...windowField(chats.windowId) });
  const wasFocused =
    chatPanes(chats.layout).find(({ id }) => id === chats.focusedPaneId)?.tab?.id ===
    workspaceTabId(target);
  const next = chatPanes(closed.layout).find(({ id }) => id === closed.nextPaneId)?.tab;
  saveWindowLayout(
    chats.windowId,
    closed.layout,
    wasFocused && next !== undefined && closed.nextPaneId !== undefined
      ? focusOn(chats, closed.nextPaneId, next.data)
      : undefined,
  );
  if (wasFocused && next !== undefined) focusComposer(chats.windowId);
  return true;
}

/** The main window goes by another id each time it opens in a browser, so none is remembered for it. */
const windowField = (windowId: string) => (isMain(windowId) ? {} : { windowId });

/** The other chats of the pane a thread's chat tab is in. */
export function readOtherChatsOf(threadRef: ScopedThreadRef): ReadonlyArray<ScopedThreadRef> {
  const chats = readChats(windowOf(threadRef));
  const tabId = workspaceTabId(threadRef);
  const pane = chats && paneWithChat(chats.layout, threadRef);
  return (pane?.chats ?? []).flatMap(({ id, data }) => (id === tabId ? [] : [threadRefOf(data)]));
}

/** Keeps a chat tab that opened as a preview, so the next thread opens beside it. */
export function keepChatTabOf(threadRef?: ScopedThreadRef): boolean {
  const chats = readChats(windowOf(threadRef));
  const target = threadRef ?? readFocusedChat();
  const next = chats && target && keepChatTab(chats.layout, target);
  if (chats === undefined || next === undefined) return false;
  saveWindowLayout(chats.windowId, next);
  return true;
}

/** Whether a chat tab opened as a preview, which the next thread opened in its pane replaces. */
export function readIsChatTabPreview(threadRef: ScopedThreadRef): boolean {
  const chats = readChats(windowOf(threadRef));
  const pane = chats && paneWithChat(chats.layout, threadRef);
  const tab = pane?.chats.find(({ id }) => id === workspaceTabId(threadRef));
  return tab !== undefined && tab.data.kept !== true;
}

/** Shows the next or previous chat of the pane the user is in. */
export function goToNextChatTab(step: 1 | -1, windowId?: string): boolean {
  const chats = readChats(windowId);
  const next = chats?.onScreen ? nextChatTab(chats.layout, chats.focusedPaneId, step) : undefined;
  if (next === undefined) return false;
  showChatTab(threadRefOf(next));
  return true;
}

/** Where a chat tab can be moved to, as the moves of other tabs. */
export type ChatTabMove =
  | {
      readonly to: "pane";
      readonly paneId: string;
      readonly index?: number;
      readonly windowId?: string;
    }
  | {
      readonly to: "edge";
      readonly paneId: string;
      readonly edge: PaneEdge;
      readonly windowId?: string;
    }
  | { readonly to: "step"; readonly edge: PaneEdge }
  | { readonly to: "place"; readonly step: 1 | -1 }
  /** To a new tab of the pane the user is in there. */
  | { readonly to: "window"; readonly windowId: string };

function chatTabMoved(
  layout: WorkspaceLayout,
  threadRef: ScopedThreadRef,
  move: ChatTabMove,
): WorkspaceLayout | undefined {
  switch (move.to) {
    case "pane":
      return openChatTab(layout, move.paneId, threadRef, move.index);
    case "edge":
      return splitChatPane(layout, move.paneId, move.edge, threadRef)?.layout;
    case "step":
      return stepChatTab(layout, threadRef, move.edge);
    case "place":
      return stepChatTabInPane(layout, threadRef, move.step);
    case "window":
      return undefined;
  }
}

const placeOf = (move: ChatTabMove): WindowPlace | undefined =>
  move.to === "pane"
    ? { paneId: move.paneId, index: move.index }
    : move.to === "edge"
      ? { paneId: move.paneId, edge: move.edge }
      : undefined;

/** What a chat's move to another window leaves of both, or undefined where that one does not take it. */
function chatMovedBetween(
  threadRef: ScopedThreadRef,
  targetId: string,
  place: WindowPlace | undefined,
):
  | { readonly source: Chats; readonly left: ReturnType<typeof takeChat>; readonly target: Chats }
  | undefined {
  const source = readChats(windowOf(threadRef));
  if (source === undefined || source.windowId === targetId) return undefined;
  const last = readWindowLayout(targetId) ?? EMPTY_WINDOW_LAYOUT;
  const into = readChats(targetId);
  // The main window can still have the place of a chat that has a window of its own.
  const has = paneWithChat(last, threadRef) !== undefined;
  const given = !has
    ? giveChat(last, threadRef, place, into?.focusedPaneId)
    : place === undefined
      ? (selectTab(last, workspaceTabId(threadRef)) ?? last)
      : (("edge" in place
          ? splitChatPane(last, place.paneId, place.edge, threadRef)?.layout
          : openChatTab(last, place.paneId, threadRef, place.index)) ?? last);
  const pane = given && chatPaneOf(given, threadRef);
  if (given === undefined || pane === undefined) return undefined;
  // The main window keeps a place for its last chat, from where the chat can be brought back.
  const isLastOfMain =
    isMain(source.windowId) && closeChatTab(source.layout, threadRef) === undefined;
  return {
    source,
    left: isLastOfMain ? undefined : takeChat(source.layout, threadRef),
    target: {
      windowId: targetId,
      layout: maximizeChatPane(given, undefined),
      focusedPaneId: pane.id,
      onScreen: into?.onScreen ?? !isMain(targetId),
    },
  };
}

/** Moves a chat and its tabs to another window, where the user is in it then. */
export function moveChatToWindow(
  threadRef: ScopedThreadRef,
  targetId: string,
  place?: WindowPlace,
): boolean {
  const moved = chatMovedBetween(threadRef, targetId, place);
  if (moved === undefined) return false;
  const { source, left, target } = moved;
  const wasFocused =
    chatPanes(source.layout).find(({ id }) => id === source.focusedPaneId)?.tab?.id ===
    workspaceTabId(threadRef);
  const next = left && chatPanes(left.layout).find(({ id }) => id === left.nextPaneId)?.tab?.data;
  const before = readChats(targetId);
  saveWindowLayouts({
    ...(left === undefined
      ? {}
      : {
          [source.windowId]: {
            layout: left.layout,
            focus:
              wasFocused && next !== undefined && left.nextPaneId !== undefined
                ? focusOn(source, left.nextPaneId, next)
                : undefined,
          },
        }),
    [targetId]: {
      layout: target.layout,
      focus: {
        ...(before === undefined
          ? { paneId: target.focusedPaneId }
          : focusOn(before, target.focusedPaneId, threadRef)),
        opened: true,
      },
    },
  });
  forgetThreadPopoutCitation(threadRef);
  if (!target.onScreen) navigate(threadRef);
  focusComposer(targetId);
  return true;
}

/** Brings a chat that has a window of its own back to the main one, as the user asked for it there. */
function returnChat(threadRef: ScopedThreadRef, place?: WindowPlace): void {
  const main = mainWorkspaceWindowId();
  if (!moveChatToWindow(threadRef, main, place)) moveChatToWindow(threadRef, main);
}

const targetWindowOf = (move: ChatTabMove): string | undefined =>
  "windowId" in move ? move.windowId : undefined;

/** Whether a move of a chat tab would change anything, for menus that offer it. */
export function canMoveChatTab(threadRef: ScopedThreadRef, move: ChatTabMove): boolean {
  const chats = readChats(windowOf(threadRef));
  const targetId = targetWindowOf(move) ?? chats?.windowId;
  if (chats === undefined || targetId === undefined) return false;
  return targetId === chats.windowId
    ? chats.onScreen && chatTabMoved(chats.layout, threadRef, move) !== undefined
    : chatMovedBetween(threadRef, targetId, placeOf(move)) !== undefined;
}

/** Moves a chat tab, and puts the user in it. */
export function moveChatTab(threadRef: ScopedThreadRef, move: ChatTabMove): boolean {
  const chats = readChats(windowOf(threadRef));
  const targetId = targetWindowOf(move);
  if (chats !== undefined && targetId !== undefined && targetId !== chats.windowId) {
    return moveChatToWindow(threadRef, targetId, placeOf(move));
  }
  const next = chats?.onScreen ? chatTabMoved(chats.layout, threadRef, move) : undefined;
  if (chats === undefined || next === undefined) return false;
  goToChatIn(chats, maximizeChatPane(next, undefined), threadRef);
  return true;
}

/** Where a thread picked for the chat the user is in opens: at an edge of it, or in a new tab. */
export type ChatPlace = PaneEdge | "tab";

/**
 * Runs what goes to a thread, such as starting a new one, so that the thread opens in a pane of its
 * own beside the chat the user is in, or in a new tab of its pane. The thread is known only once it
 * is on its way.
 */
export async function runBesideChat(place: ChatPlace, run: () => Promise<void>): Promise<void> {
  // Not onBeforeNavigate: the router skips it while a past redirect is still recorded.
  const stop = router?.subscribe("onBeforeLoad", ({ toLocation }) => {
    const target = resolveThreadRouteTarget(router?.matchRoutes(toLocation).at(-1)?.params ?? {});
    const session =
      target?.kind === "draft"
        ? useComposerDraftStore.getState().getDraftSession(target.draftId)
        : undefined;
    const threadRef = target?.kind === "server" ? target.threadRef : session;
    const chats = readChats();
    if (!threadRef || chats === undefined) return;
    stop?.();
    const next =
      place === "tab"
        ? openChatTab(chats.layout, chats.focusedPaneId, threadRef)
        : splitChatPane(chats.layout, chats.focusedPaneId, place, threadRef)?.layout;
    if (next !== undefined) saveWindowLayout(chats.windowId, next);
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
export function closeChat(paneId?: string, windowId?: string): boolean {
  const chats = readChats(windowId);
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
  if (moves) focusComposer(chats.windowId);
  return true;
}

/** Closes every pane but one. */
export function keepOnlyChat(paneId: string, windowId?: string): void {
  const chats = readChats(windowId);
  const kept = chats && chatPanes(chats.layout).find(({ id }) => id === paneId)?.tab;
  if (!chats || !kept) return;
  saveWindowLayout(
    chats.windowId,
    keepChatPane(chats.layout, paneId),
    focusOn(chats, paneId, kept.data),
  );
}

const readSplitChats = (windowId?: string): Chats | undefined => {
  const chats = readChats(windowId);
  return chats?.onScreen === true && chatPanes(chats.layout).length > 1 ? chats : undefined;
};

/** Gives a pane all the room, by default the one the user is in, or gives every pane its room back. */
export function toggleChatMaximized(paneId?: string, windowId?: string): boolean {
  const chats = readMaximizable(windowId);
  if (chats === undefined) return false;
  const maximized = maximizedPane(chats.layout) !== undefined;
  const target = paneId ?? readUserTabPane(chats) ?? chats.focusedPaneId;
  saveWindowLayout(chats.windowId, maximizeChatPane(chats.layout, maximized ? undefined : target));
  if (paneId !== undefined && !maximized) goToChatPane(paneId, { windowId: chats.windowId });
  return true;
}

/** The window's chats, if they share their room with other chats or with panes of tabs. */
const readMaximizable = (ofWindow?: string): Chats | undefined => {
  const chats = readChats(ofWindow);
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

export function goToNextChat(step: 1 | -1, windowId?: string): boolean {
  const chats = readSplitChats(windowId);
  const next = chats && nextChatPane(chats.layout, chats.focusedPaneId, step);
  if (chats === undefined || next === undefined) return false;
  goToChatPane(next.id, { windowId: chats.windowId, takeFocus: true });
  return true;
}

/** Moves a chat's pane one step towards an edge, as dragging it there would. */
export function moveChat(edge: PaneEdge, paneId?: string, windowId?: string): boolean {
  const chats = readSplitChats(windowId);
  const next = chats && stepChatPane(chats.layout, paneId ?? chats.focusedPaneId, edge);
  if (chats === undefined || next === undefined) return false;
  saveWindowLayout(chats.windowId, next);
  return true;
}

/** The edges a chat's pane can still move towards. */
export function readChatMoves(paneId?: string, windowId?: string): ReadonlyArray<PaneEdge> {
  const chats = readSplitChats(windowId);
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

/** The thread of the chat the user is in. */
export function readFocusedChat(windowId?: string): ScopedThreadRef | undefined {
  const chats = readChats(windowId);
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
