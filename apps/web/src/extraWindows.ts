import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { LinkedThreadTarget } from "@t3tools/client-runtime/linked-thread";
import {
  chatPaneOf,
  chatPanes,
  chatTabs,
  isChatPaneId,
  maximizeChatPane,
  moveChatPane,
  openChatTab,
  type WorkspaceLayout,
  workspaceTabId,
  workspaceTabsets,
} from "@t3tools/client-runtime/workspace-layout";
import {
  EMPTY_WINDOW_LAYOUT,
  giveChat,
  giveRestOfGroup,
  giveTabs,
  guestTabIds,
  guestThreads,
  isEmptyWindow,
  type PaneGroup,
  paneGroup,
  returnChats,
  takeTabs,
  type WindowPlace,
} from "@t3tools/client-runtime/workspace-windows";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadPopoutPlace } from "@t3tools/contracts/ipc";

import {
  canMoveChatTab,
  goToChatPane,
  readChatTabPlace,
  readFocusedChat,
  moveChatTab,
  moveChatToWindow,
  raiseWindow,
  showChatTab,
} from "./chatPanes";
import type { RightPanelSurface } from "./rightPanelStore";
import {
  cancelOpeningPopouts,
  dropPopout,
  findThreadPopout,
  forgetThreadPopoutCitation,
  type LoadPopoutContent,
  onThreadPopoutReveal,
  openPopout,
  provideExtraWindowActions,
  type ThreadPopout,
  useThreadPopoutStore,
} from "./threadPopoutStore";
import {
  canMoveTabs,
  moveTabs,
  panesOf,
  readUserTabPane,
  showTab,
  tabWindowOf,
  threadRefOf,
  windowOfSurface,
} from "./threadTabs";
import {
  dropWindowLayout,
  mainWorkspaceWindowId,
  newExtraWindowId,
  readExtraWindows,
  readWindowLayout,
  saveExtraWindow,
  saveWindowLayout,
  saveWindowLayouts,
  useWorkspaceLayoutStore,
} from "./workspaceLayoutStore";
import { type PaneTabs, panelTabId } from "./workspaceSurfaces";

// The extra windows of the desktop app. Each holds tabs as the main one does, in a layout of its own,
// and closes with its last one.

/** What a move takes: a chat with its tabs, tabs of one chat, or everything in a pane. */
export type MovedTabs =
  | { readonly kind: "chat"; readonly threadRef: ScopedThreadRef }
  | {
      readonly kind: "tabs";
      readonly threadRef: ScopedThreadRef;
      readonly surfaces: ReadonlyArray<RightPanelSurface>;
    }
  | {
      readonly kind: "pane";
      readonly windowId: string;
      readonly paneId: string;
      /** Whose tabs, in the panel or the drawer, which have the tabs of every chat of the window. */
      readonly threadRef?: ScopedThreadRef | undefined;
    };

let loadContent: LoadPopoutContent | undefined;

/**
 * The host that draws the windows supplies the import(). The EPUB preview page reaches this module
 * through thread links, and an import() here makes Rolldown split the main bundle into extra
 * startup chunks.
 */
export function provideThreadPopoutChat(load: LoadPopoutContent): void {
  loadContent = load;
}

const extraWindows = (): ReadonlyArray<ThreadPopout> =>
  useThreadPopoutStore.getState().popouts.filter(({ linked }) => linked === undefined);

/** The windows that tabs can move to from one: the main one first, then the extra ones as they opened. */
export const otherWindows = (windowId: string): ReadonlyArray<string> =>
  [mainWorkspaceWindowId(), ...extraWindows().map(({ key }) => key)].filter(
    (other) => other !== windowId,
  );

const groupOf = ({
  windowId,
  paneId,
  threadRef,
}: Extract<MovedTabs, { kind: "pane" }>): PaneGroup | undefined => {
  const layout = readWindowLayout(windowId);
  return layout && paneGroup(layout, paneId, threadRef);
};

/** The pane the user is in, in a window: of tabs, or that of the chat. */
export function readUserPane(windowId: string): Extract<MovedTabs, { kind: "pane" }> | undefined {
  const tabs = readUserTabPane(windowId);
  if (tabs !== undefined) return { kind: "pane", windowId, ...tabs };
  const threadRef = readFocusedChat(windowId);
  const place = threadRef && readChatTabPlace(threadRef);
  return place && { kind: "pane", windowId, paneId: place.paneId, threadRef };
}

/** The window that has what a move takes. */
export function windowOfMoved(moved: MovedTabs): string {
  if (moved.kind === "pane") return moved.windowId;
  const [first] = moved.kind === "tabs" ? moved.surfaces : [];
  return first === undefined
    ? tabWindowOf(moved.threadRef)
    : windowOfSurface(moved.threadRef, first);
}

/** Whether there is anything to move. */
export const hasTabs = (moved: MovedTabs): boolean =>
  moved.kind === "pane"
    ? groupOf(moved) !== undefined
    : moved.kind === "chat" || moved.surfaces.length > 0;

/** Whether a move takes all that an extra window has, which then may as well stay as it is. */
export function isWholeWindow(moved: MovedTabs): boolean {
  const windowId = windowOfMoved(moved);
  if (!extraWindows().some(({ key }) => key === windowId)) return false;
  const layout = readWindowLayout(windowId);
  const group = moved.kind === "pane" ? groupOf(moved) : undefined;
  const takes = (tabId: string, ownerId: string): boolean => {
    if (moved.kind === "chat") return ownerId === workspaceTabId(moved.threadRef);
    if (moved.kind === "tabs") {
      return moved.surfaces.some((surface) => panelTabId(moved.threadRef, surface) === tabId);
    }
    return group?.kind === "chats"
      ? group.chats.some((thread) => workspaceTabId(thread) === ownerId)
      : group?.tabIds.includes(tabId) === true;
  };
  return (layout === undefined ? [] : workspaceTabsets(layout)).every(({ tabs }) =>
    tabs.every(({ id, data: { environmentId, threadId } }) =>
      takes(id, workspaceTabId({ environmentId, threadId })),
    ),
  );
}

const placedMove = (windowId: string, place: WindowPlace | undefined) =>
  place === undefined
    ? ({ to: "window", windowId } as const)
    : "edge" in place
      ? ({ to: "edge", paneId: place.paneId, edge: place.edge, windowId } as const)
      : ({
          to: "pane",
          paneId: place.paneId,
          ...(place.index === undefined ? {} : { index: place.index }),
          windowId,
        } as const);

/** Moves a pane's tabs to another window. Its chats keep their order, and the one it showed is shown. */
function movePane(
  moved: Extract<MovedTabs, { kind: "pane" }>,
  targetId: string,
  place?: WindowPlace,
): boolean {
  const group = groupOf(moved);
  if (group === undefined) return false;
  if (group.kind === "tabs") {
    const threadRef = threadRefOf(group.thread);
    const pane = tabsOfPane(moved, threadRef);
    if (!pane || !moveTabs(threadRef, pane.surfaces, placedMove(targetId, place))) return false;
    if (pane.selected !== null) showTab(threadRef, pane.selected);
    raiseWindow(targetId);
    return true;
  }
  const shown = threadRefOf(group.shown);
  if (!moveChatToWindow(shown, targetId, place)) return false;
  if (group.chats.length === 1) return true;
  const paneIdOf = (threadRef: ScopedThreadRef) => {
    const layout = readWindowLayout(targetId);
    return layout && chatPaneOf(layout, threadRef)?.id;
  };
  const paneId = paneIdOf(shown);
  if (paneId === undefined) return true;
  for (const thread of group.chats) {
    if (thread !== group.shown) moveChatToWindow(threadRefOf(thread), targetId, { paneId });
  }
  const layout = readWindowLayout(targetId);
  if (layout !== undefined) saveWindowLayout(targetId, giveRestOfGroup(layout, group, paneId));
  showChatTab(shown);
  return true;
}

/** The layout after a pane with chats moved within its window: to an edge of another, or into it. */
function paneMovedWithin(
  moved: Extract<MovedTabs, { kind: "pane" }>,
  place: WindowPlace,
): WorkspaceLayout | undefined {
  const layout = readWindowLayout(moved.windowId);
  const group = groupOf(moved);
  if (layout === undefined || group?.kind !== "chats" || place.paneId === moved.paneId) {
    return undefined;
  }
  if ("edge" in place) return moveChatPane(layout, moved.paneId, place.paneId, place.edge);
  if (!isChatPaneId(place.paneId)) return undefined;
  const chatsThere = (last: WorkspaceLayout) =>
    chatPanes(last).find(({ id }) => id === place.paneId)?.chats.length;
  return group.chats.reduce<WorkspaceLayout>(
    (last, thread) => openChatTab(last, place.paneId, thread, chatsThere(last)) ?? last,
    layout,
  );
}

const tabsOfPane = (
  moved: Extract<MovedTabs, { kind: "pane" }>,
  threadRef: ScopedThreadRef,
): PaneTabs | undefined =>
  panesOf(threadRef).find(
    ({ windowId, paneId }) => windowId === moved.windowId && paneId === moved.paneId,
  );

/** Whether a window would take tabs at a place, or without one where it has room for them. */
export function canMoveTo(moved: MovedTabs, targetId: string, place?: WindowPlace): boolean {
  if (moved.kind === "chat") return canMoveChatTab(moved.threadRef, placedMove(targetId, place));
  if (moved.kind === "tabs") {
    return canMoveTabs(moved.threadRef, moved.surfaces, placedMove(targetId, place));
  }
  const group = groupOf(moved);
  if (group === undefined) return false;
  if (group.kind === "chats") {
    return targetId === moved.windowId
      ? place !== undefined && paneMovedWithin(moved, place) !== undefined
      : canMoveChatTab(threadRefOf(group.shown), placedMove(targetId, place));
  }
  const threadRef = threadRefOf(group.thread);
  const pane = tabsOfPane(moved, threadRef);
  return pane !== undefined && canMoveTabs(threadRef, pane.surfaces, placedMove(targetId, place));
}

/** Moves tabs to a place of an open window, or without one to where it has room for them. */
export function moveTo(moved: MovedTabs, targetId: string, place?: WindowPlace): boolean {
  switch (moved.kind) {
    case "chat":
      return moveChatTab(moved.threadRef, placedMove(targetId, place));
    case "tabs":
      if (!moveTabs(moved.threadRef, moved.surfaces, placedMove(targetId, place))) return false;
      raiseWindow(targetId);
      return true;
    case "pane": {
      if (targetId !== moved.windowId || groupOf(moved)?.kind !== "chats") {
        return movePane(moved, targetId, place);
      }
      const next = place && paneMovedWithin(moved, place);
      if (next === undefined) return false;
      saveWindowLayout(targetId, maximizeChatPane(next, undefined));
      return true;
    }
  }
}

/**
 * Opens a window with tabs that leave theirs for it. They stay where they are until the window is ready.
 * False when it could not be made.
 */
export async function moveToNewWindow(
  moved: MovedTabs,
  place?: ThreadPopoutPlace,
): Promise<boolean> {
  // The EPUB preview page has no host, and its links never open a window.
  if (loadContent === undefined) return false;
  if (isWholeWindow(moved)) return true;
  const key = newExtraWindowId();
  let isMoved = false;
  const popout = await openPopout({
    key,
    place,
    load: loadContent,
    show: () => {
      saveWindowLayout(key, EMPTY_WINDOW_LAYOUT);
      saveExtraWindow(key, {});
      isMoved = moveTo(moved, key);
    },
  });
  // The tabs closed while the window opened.
  if (popout && !isMoved) closeEmptyWindow(key);
  return popout !== undefined;
}

const opening = new Set<string>();

/** As `openThreadPopout`, for a thread without one. A request that another one overtakes is no failure. */
async function openOwnWindow(
  threadRef: ScopedThreadRef,
  load = loadContent,
  linked?: LinkedThreadTarget,
): Promise<boolean> {
  if (load === undefined) return false;
  const key = scopedThreadKey(threadRef);
  // A second request for the same thread can arrive while the first one waits.
  if (opening.has(key)) return true;
  opening.add(key);
  try {
    if (linked === undefined) {
      provideThreadPopoutChat(load);
      return await moveToNewWindow({ kind: "chat", threadRef });
    }
    return (await openPopout({ key, load, linked: { target: linked, threadRef } })) !== undefined;
  } finally {
    opening.delete(key);
  }
}

function bringBack(threadRef: ScopedThreadRef): void {
  const popout = findThreadPopout(threadRef);
  if (popout === undefined) return;
  if (popout.linked) dropPopout(popout);
  else moveChatToWindow(threadRef, mainWorkspaceWindowId());
  forgetThreadPopoutCitation(threadRef);
}

/** Makes the window of a linked thread one that holds tabs, once this client can show the thread itself. */
export function takeOverLinkedWindow(popout: ThreadPopout): void {
  const layout = popout.linked && giveChat(EMPTY_WINDOW_LAYOUT, popout.linked.threadRef);
  if (layout === undefined) return;
  saveWindowLayout(popout.key, layout);
  saveExtraWindow(popout.key, {});
  useThreadPopoutStore.setState(({ popouts }) => ({
    popouts: popouts.map((open) => (open === popout ? { ...open, linked: undefined } : open)),
  }));
}

/** Closes every extra window. They open again with the app, or with the part of it that draws them. */
export function closeAllThreadPopouts(): void {
  cancelOpeningPopouts();
  for (const popout of useThreadPopoutStore.getState().popouts) {
    dropPopout(popout);
    if (!popout.linked) dropWindowLayout(popout.key, { forget: false });
  }
}

/** Closes an extra window whose last tab left. Its host calls it once nothing is drawn there any more. */
export function closeEmptyWindow(windowId: string): void {
  const popout = extraWindows().find(({ key }) => key === windowId);
  const layout = readWindowLayout(windowId);
  if (popout === undefined || (layout !== undefined && !isEmptyWindow(layout))) return;
  dropPopout(popout);
  dropWindowLayout(windowId, { forget: true });
}

/**
 * Closes a window for the user and returns its tabs: chats to the main window, behind the one shown there,
 * and another tab to its chat, or beside the main window's chats where its own is not open.
 */
export function closeExtraWindow({ key: windowId, linked }: ThreadPopout): void {
  const all = readWindowLayout(windowId);
  if (linked !== undefined || all === undefined) return;
  for (const thread of guestThreads(all)) {
    const threadRef = threadRefOf(thread);
    const home = tabWindowOf(threadRef);
    const homeLayout = useWorkspaceLayoutStore.getState().layouts[home];
    if (home === windowId || !homeLayout || !chatPaneOf(homeLayout, thread)) continue;
    const surfaces = panesOf(threadRef).flatMap((pane) =>
      pane.windowId === windowId ? pane.surfaces : [],
    );
    moveTabs(threadRef, surfaces, { to: "window", windowId: home });
  }
  const layout = readWindowLayout(windowId) ?? EMPTY_WINDOW_LAYOUT;
  const main = mainWorkspaceWindowId();
  const { focus } = useWorkspaceLayoutStore.getState();
  const chats = chatTabs(layout).map(({ data }) => data);
  const returned = returnChats(
    readWindowLayout(main) ?? EMPTY_WINDOW_LAYOUT,
    chats,
    focus[main]?.paneId,
  );
  const next = guestThreads(layout).reduce((last, thread) => {
    const taken = takeTabs(layout, guestTabIds(layout, thread));
    if (taken === undefined || chatPaneOf(last, thread) !== undefined) return last;
    return giveTabs(last, taken.tabs) ?? last;
  }, returned);
  saveWindowLayouts({
    [main]: { layout: next },
    [windowId]: { layout: EMPTY_WINDOW_LAYOUT },
  });
  for (const thread of chats) forgetThreadPopoutCitation(threadRefOf(thread));
}

/** Opens the extra windows that were open when the app was last, where they were. */
export async function restoreExtraWindows(load: LoadPopoutContent): Promise<void> {
  await Promise.all(
    readExtraWindows().map(async ({ windowId, place }) => {
      if (extraWindows().some(({ key }) => key === windowId)) return;
      const layout = readWindowLayout(windowId);
      if (layout === undefined || isEmptyWindow(layout)) {
        dropWindowLayout(windowId, { forget: true });
        return;
      }
      await openPopout({
        key: windowId,
        place,
        load,
        show: () => saveWindowLayout(windowId, layout),
      });
    }),
  );
}

provideExtraWindowActions({ open: openOwnWindow, bringBack, userCloses: closeExtraWindow });

/** Follows what the user does to the extra windows themselves, until the returned function is called. */
export function followExtraWindows(): () => void {
  const stops = [
    onThreadPopoutReveal((threadRef, windowId) => {
      const layout = readWindowLayout(windowId);
      const pane = layout && chatPaneOf(layout, threadRef);
      if (pane === undefined) showChatTab(threadRef);
      else goToChatPane(pane.id, { windowId });
    }),
    window.desktopBridge?.onThreadPopoutEvent?.((name, event) => {
      const popout = useThreadPopoutStore.getState().popouts.find((open) => open.name === name);
      if (popout === undefined) return;
      if (event.type === "close-requested") {
        if (popout.linked) dropPopout(popout);
        else closeExtraWindow(popout);
      } else if (!popout.linked) {
        saveExtraWindow(popout.key, { bounds: event.bounds, isMaximized: event.isMaximized });
      }
    }),
  ];
  return () => {
    for (const stop of stops) stop?.();
  };
}
