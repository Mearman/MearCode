import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  chatPaneOf,
  chatPanes,
  chatPanesFit,
  isHomePaneId,
  maximizeChatPane,
  maximizedPane,
  type PaneEdge,
  showPageInLayout,
  threadArrangement,
  threadTabs,
  WORKSPACE_PANES,
  type WorkspaceLayout,
  workspaceTabId,
  workspaceTabsets,
  type WorkspaceThread,
} from "@t3tools/client-runtime/workspace-layout";
import {
  collapseTabPanes,
  paneOfTab,
  paneTakesTabsOf,
  placeTabAt,
  placeTabs,
  selectTab,
  splitTabs,
  stepTabInPane,
  stepTabs,
  type TabPlace,
  tabPlace,
} from "@t3tools/client-runtime/workspace-tabs";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import {
  activeSurfaceOnScreen,
  provideOpensAway,
  type RightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "./rightPanelStore";
import {
  drawerTerminalSurfaces,
  selectThreadTerminalUiState,
  useTerminalUiStateStore,
} from "./terminalUiStateStore";
import { isThreadPoppedOut } from "./threadPopoutStore";
import {
  mainWorkspaceWindowId,
  popoutWorkspaceWindowId,
  readClosedPlaces,
  readShownLayout,
  saveArrangement,
  saveClosedPlace,
  saveRoomForTabPanes,
  saveWindowLayout,
  useWorkspaceLayoutStore,
} from "./workspaceLayoutStore";
import {
  isDrawerTerminal,
  type PaneTabs,
  panelTabId,
  readPaneTabs,
  readShownPage,
} from "./workspaceSurfaces";

// What the user can do with the tabs of a chat, wherever they are. The thread's stores say which tabs
// are open, and the layout of the window that shows the chat says where each one is.

/** The window that draws a thread's tabs. */
export const tabWindowOf = (threadRef: ScopedThreadRef): string =>
  isThreadPoppedOut(threadRef)
    ? popoutWorkspaceWindowId(scopedThreadKey(threadRef))
    : mainWorkspaceWindowId();

/** The layout of the window that shows a thread's chat. Undefined before one has drawn it. */
function layoutWith(threadRef: ScopedThreadRef): WorkspaceLayout | undefined {
  const { layouts } = useWorkspaceLayoutStore.getState();
  const tabId = workspaceTabId(threadRef);
  const isDrawn = Object.values(layouts).some((layout) =>
    chatPanes(layout).some(({ tab }) => tab?.id === tabId),
  );
  const layout = isDrawn ? layouts[tabWindowOf(threadRef)] : undefined;
  return layout !== undefined && chatPaneOf(layout, threadRef) !== undefined ? layout : undefined;
}

/** Whether the window that shows a chat has room for panes of tabs beside it. */
const hasRoomForPanes = (threadRef: ScopedThreadRef): boolean =>
  useWorkspaceLayoutStore.getState().withoutTabPanes[tabWindowOf(threadRef)] !== true;

/** The pixels a window's chats and their panes of tabs share, and those the panel and the drawer take. */
export interface ChatsRoom {
  readonly width: number;
  readonly height: number;
  readonly panelWidth: number;
  readonly drawerHeight: number;
}
const chatsRooms = new Map<string, ChatsRoom>();
export const saveChatsRoom = (windowId: string, room: ChatsRoom): void => {
  chatsRooms.set(windowId, room);
};

/** Whether every pane is usable in a layout that tabs were moved in. Unmeasured windows have room. */
function fitsWindow(
  threadRef: ScopedThreadRef,
  last: WorkspaceLayout,
  next: WorkspaceLayout,
): boolean {
  const room = chatsRooms.get(tabWindowOf(threadRef));
  if (room === undefined) return true;
  // The panel and the drawer close when their last tab leaves.
  const leaves = (paneId: string) =>
    tabIdsIn(last, threadRef, paneId).length > 0 && tabIdsIn(next, threadRef, paneId).length === 0;
  return chatPanesFit(next, {
    width: room.width + (leaves(WORKSPACE_PANES.panel) ? room.panelWidth : 0),
    height: room.height + (leaves(WORKSPACE_PANES.terminal) ? room.drawerHeight : 0),
  });
}

/** The pane of tabs the user is in, by window. A chat is none, so what it opens goes to the panel. */
const userPanes = new Map<string, { readonly threadKey: string; readonly paneId: string }>();
const userWindowOf = (threadRef: ScopedThreadRef): string =>
  isThreadPoppedOut(threadRef) ? scopedThreadKey(threadRef) : "main";

const readPanel = (threadRef: ScopedThreadRef) =>
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef);
const readDrawer = (threadRef: ScopedThreadRef) =>
  selectThreadTerminalUiState(
    useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
    threadRef,
  );
const terminalsOf = (threadRef: ScopedThreadRef) => drawerTerminalSurfaces(readDrawer(threadRef));

/** A window's layout with what its chats have open now, or undefined where it does not show the chat. */
function readLayout(
  threadRef: ScopedThreadRef,
  /** Leaves out which tab the thread's stores used last, for when they only fell back to it. */
  forgetsLastUsed = false,
): WorkspaceLayout | undefined {
  const layout = layoutWith(threadRef);
  if (layout === undefined) return undefined;
  const { focus } = useWorkspaceLayoutStore.getState();
  const chats = chatPanes(layout);
  const focused = chats.find(({ id }) => id === focus[tabWindowOf(threadRef)]?.paneId) ?? chats[0];
  const pageOf = (thread: WorkspaceThread) => {
    const page = readShownPage(thread);
    return forgetsLastUsed && workspaceTabId(thread) === workspaceTabId(threadRef)
      ? {
          ...page,
          panel: { ...page.panel, selected: undefined },
          terminal: { ...page.terminal, selected: undefined },
        }
      : page;
  };
  const pages = chats.flatMap(({ id, tab }) =>
    tab === undefined || id === focused?.id ? [] : [pageOf(tab.data)],
  );
  return focused?.tab === undefined
    ? undefined
    : showPageInLayout(layout, pageOf(focused.tab.data), focused.id, pages);
}

/** Saves a layout, and tells the panel's store which tabs it has elsewhere. */
function saveLayout(threadRef: ScopedThreadRef, layout: WorkspaceLayout): void {
  saveWindowLayout(tabWindowOf(threadRef), layout);
  recordTabPlaces(threadRef);
}

/** Tells a thread's stores where its tabs are, and remembers that for the next time it opens. */
export function recordTabPlaces(threadRef: ScopedThreadRef): void {
  const layout = layoutWith(threadRef);
  if (layout === undefined) return;
  const panel = panesOf(threadRef).find(({ paneId }) => paneId === WORKSPACE_PANES.panel);
  const inPanel = new Set(panel?.surfaces.map(({ id }) => id));
  useRightPanelStore.getState().setSurfacePlaces(threadRef, {
    away: readPanel(threadRef).surfaces.flatMap(({ id }) => (inPanel.has(id) ? [] : [id])),
    guests: terminalsOf(threadRef).flatMap(({ id }) => (inPanel.has(id) ? [id] : [])),
  });
  saveArrangement(threadRef, threadArrangement(layout, readShownPage(threadRef)));
}

/**
 * Records whether a window has room for panes of tabs. The panel shows their tabs while it has not,
 * so it opens for those that were on screen, and closes when it has none of its own.
 */
export function followRoom(
  windowId: string,
  threadRef: ScopedThreadRef,
  { hasRoom, opensPanel }: { readonly hasRoom: boolean; readonly opensPanel: boolean },
): void {
  const inPanelOf = () =>
    panesOf(threadRef).find(({ paneId }) => paneId === WORKSPACE_PANES.panel)?.surfaces.length ?? 0;
  const before = inPanelOf();
  if (!saveRoomForTabPanes(windowId, hasRoom)) return;
  const panels = useRightPanelStore.getState();
  const { isOpen } = readPanel(threadRef);
  if (!hasRoom && opensPanel && !isOpen && inPanelOf() > before) panels.show(threadRef);
  const layout = layoutWith(threadRef);
  if (hasRoom && isOpen && layout !== undefined && panelEmptiesInto(layout, threadRef)) {
    panels.close(threadRef);
  }
}

/** Whether all the tabs that the panel of a small window has go back to panes of their own. */
const panelEmptiesInto = (layout: WorkspaceLayout, threadRef: ScopedThreadRef): boolean =>
  tabIdsIn(layout, threadRef, WORKSPACE_PANES.panel).length === 0 &&
  tabIdsIn(collapseTabPanes(layout), threadRef, WORKSPACE_PANES.panel).length > 0;

/**
 * Whether the panel is closed once every pane of a layout is on screen, so that they have its room. It
 * can still be wide then: it closes only after the tabs that a small window put in it have left.
 */
export function leavesPanelClosed(
  windowId: string,
  layout: WorkspaceLayout,
  threadRef: ScopedThreadRef,
): boolean {
  const isFolded = useWorkspaceLayoutStore.getState().withoutTabPanes[windowId] === true;
  return !readPanel(threadRef).isOpen || (isFolded && panelEmptiesInto(layout, threadRef));
}

/** The panes that have tabs of a chat, as they are on screen. */
export const panesOf = (threadRef: ScopedThreadRef): ReadonlyArray<PaneTabs> =>
  readPaneTabs(layoutWith(threadRef) && readShownLayout(tabWindowOf(threadRef)), threadRef);

/** The pane that has a tab of a chat. */
export const paneOfSurface = (
  threadRef: ScopedThreadRef,
  surfaceId: string,
): PaneTabs | undefined =>
  panesOf(threadRef).find(({ surfaces }) => surfaces.some(({ id }) => id === surfaceId));

// Where tabs open.

/** Tabs a thread has one of. They open where they last were. */
const ONE_OF_A_KIND: ReadonlySet<RightPanelSurface["kind"]> = new Set([
  "diff",
  "files",
  "pull-requests",
  "subagents",
]);

let reopening = false;
/**
 * Runs an open that puts a closed tab back, so it goes where it was. `as` names a tab that comes back
 * under another id, such as a browser page in a new session.
 */
export function reopenInPlace<Result>(
  threadRef: ScopedThreadRef,
  open: () => Result,
  as?: { readonly closed: RightPanelSurface; readonly opened: RightPanelSurface },
): Result {
  if (as !== undefined) {
    const closedId = panelTabId(threadRef, as.closed);
    saveClosedPlace(
      threadRef,
      panelTabId(threadRef, as.opened),
      readClosedPlaces(threadRef)[closedId],
    );
    saveClosedPlace(threadRef, closedId, undefined);
  }
  reopening = true;
  try {
    return open();
  } finally {
    reopening = false;
  }
}

type Target = TabPlace | { readonly paneId: string };

/** Where a tab that opens now goes, or undefined for the panel or the drawer. */
function targetOf(
  threadRef: ScopedThreadRef,
  surface: RightPanelSurface,
  byUser: boolean,
): Target | undefined {
  const layout = layoutWith(threadRef);
  if (layout === undefined) return undefined;
  if (!hasRoomForPanes(threadRef)) return undefined;
  const place =
    reopening || ONE_OF_A_KIND.has(surface.kind)
      ? readClosedPlaces(threadRef)[panelTabId(threadRef, surface)]
      : undefined;
  if (place !== undefined) return place;
  const user = userPanes.get(userWindowOf(threadRef));
  return byUser &&
    user !== undefined &&
    user.threadKey === scopedThreadKey(threadRef) &&
    user.paneId !== WORKSPACE_PANES.panel &&
    paneTakesTabsOf(layout, user.paneId, threadRef)
    ? { paneId: user.paneId }
    : undefined;
}

provideOpensAway((threadKey, surface, byUser) => {
  const threadRef = parseScopedThreadKey(threadKey);
  return threadRef !== null && targetOf(threadRef, surface, byUser) !== undefined;
});

/** Brings the layout up to date with the tabs a thread opened, closed or asked for. */
function followTabs(
  threadRef: ScopedThreadRef,
  {
    before,
    after,
    homeId,
    asked,
    lastUsed,
    byUser,
    isFound = false,
  }: {
    readonly before: ReadonlyArray<RightPanelSurface>;
    readonly after: ReadonlyArray<RightPanelSurface>;
    readonly homeId: string;
    /** A tab that was asked for, which its pane shows. */
    readonly asked: string | undefined;
    /** The tab that was used last before. */
    readonly lastUsed: string | null;
    readonly byUser: boolean;
    /** The tab used last now is one that nobody chose. */
    readonly isFound?: boolean;
  },
): void {
  const last = layoutWith(threadRef);
  if (last === undefined) return;
  const added = after.filter(({ id }) => !before.some((surface) => surface.id === id));
  const removed = before.filter(({ id }) => !after.some((surface) => surface.id === id));
  if (added.length + removed.length === 0 && asked === undefined) return;
  const idOf = (surface: RightPanelSurface) => panelTabId(threadRef, surface);
  const closed = removed.find(({ id }) => id === lastUsed);
  const closedIn = closed && paneOfTab(last, idOf(closed));
  // The stores fall back to any other tab. The one the user sees now is beside the closed one.
  const fellBack = closed !== undefined && asked === undefined;
  let layout = readLayout(threadRef, fellBack || isFound);
  if (layout === undefined) return;
  for (const surface of removed) {
    const id = idOf(surface);
    const place = tabPlace(last, id);
    saveClosedPlace(threadRef, id, place?.paneId === homeId ? undefined : place);
  }
  for (const surface of added) {
    const id = idOf(surface);
    const target = targetOf(threadRef, surface, byUser);
    if (target === undefined) continue;
    layout =
      ("index" in target
        ? placeTabAt(layout, id, target)
        : placeTabs(layout, [id], target.paneId)) ?? layout;
    saveClosedPlace(threadRef, id, undefined);
  }
  const askedFor = asked === undefined ? undefined : after.find(({ id }) => id === asked);
  if (askedFor !== undefined) layout = selectTab(layout, idOf(askedFor)) ?? layout;
  saveLayout(threadRef, layout);
  settleHomes(threadRef, last, layout);
  if (!fellBack) return;
  const panes = panesOf(threadRef);
  const next =
    panes.find(({ paneId }) => paneId === closedIn)?.selected ??
    panes.find(({ paneId }) => paneId === WORKSPACE_PANES.panel)?.selected;
  if (next) makeActive(threadRef, next);
}

/** Opens the panel or the drawer when tabs come to it, and closes it when its last one leaves. */
function settleHomes(
  threadRef: ScopedThreadRef,
  last: WorkspaceLayout | undefined,
  next: WorkspaceLayout,
  opensFor: ReadonlyArray<string> = [],
): void {
  const panels = useRightPanelStore.getState();
  const drawers = useTerminalUiStateStore.getState();
  const [inPanel, inDrawer] = [WORKSPACE_PANES.panel, WORKSPACE_PANES.terminal].map((paneId) => ({
    before: tabIdsIn(last, threadRef, paneId).length,
    after: tabIdsIn(next, threadRef, paneId).length,
    isOpenedFor: tabIdsIn(next, threadRef, paneId).some((id) => opensFor.includes(id)),
  })) as [PaneChange, PaneChange];
  const panel = readPanel(threadRef);
  if (inPanel.isOpenedFor && !panel.isOpen) panels.show(threadRef);
  else if (panel.isOpen && inPanel.before > 0 && inPanel.after === 0) panels.close(threadRef);
  const { terminalOpen } = readDrawer(threadRef);
  if (inDrawer.isOpenedFor && !terminalOpen) drawers.setDrawerOpen(threadRef, true);
  else if (terminalOpen && inDrawer.before > 0 && inDrawer.after === 0) {
    drawers.setDrawerOpen(threadRef, false);
  }
}

interface PaneChange {
  readonly before: number;
  readonly after: number;
  readonly isOpenedFor: boolean;
}

const tabIdsIn = (
  layout: WorkspaceLayout | undefined,
  threadRef: ScopedThreadRef,
  paneId: string,
): ReadonlyArray<string> => {
  const pane = layout && workspaceTabsets(layout).find(({ id }) => id === paneId);
  return pane === undefined ? [] : threadTabs(pane, threadRef).map(({ id }) => id);
};

useRightPanelStore.subscribe((next, last) => {
  if (next.byThreadKey === last.byThreadKey && next.lastActivation === last.lastActivation) return;
  const asked = next.lastActivation === last.lastActivation ? null : next.lastActivation;
  const threadKeys = [...Object.keys(next.byThreadKey), ...Object.keys(last.byThreadKey)];
  for (const threadKey of new Set(threadKeys)) {
    const isAsked = asked?.threadKey === threadKey;
    if (next.byThreadKey[threadKey] === last.byThreadKey[threadKey] && !isAsked) continue;
    const threadRef = parseScopedThreadKey(threadKey);
    if (threadRef === null) continue;
    const before = selectThreadRightPanelState(last.byThreadKey, threadRef);
    const after = selectThreadRightPanelState(next.byThreadKey, threadRef);
    if (before.surfaces === after.surfaces && !isAsked) continue;
    followTabs(threadRef, {
      before: before.surfaces,
      after: after.surfaces,
      homeId: WORKSPACE_PANES.panel,
      asked: isAsked ? asked.surfaceId : undefined,
      lastUsed: before.activeSurfaceId,
      byUser:
        next.userActionRevisionByThreadKey[threadKey] !==
        last.userActionRevisionByThreadKey[threadKey],
    });
  }
});

useTerminalUiStateStore.subscribe((next, last) => {
  const [states, lastStates] = [next.terminalUiStateByThreadKey, last.terminalUiStateByThreadKey];
  if (states === lastStates) return;
  for (const threadKey of new Set([...Object.keys(states), ...Object.keys(lastStates)])) {
    if (states[threadKey] === lastStates[threadKey]) continue;
    const threadRef = parseScopedThreadKey(threadKey);
    if (threadRef === null) continue;
    const before = selectThreadTerminalUiState(lastStates, threadRef);
    const after = selectThreadTerminalUiState(states, threadRef);
    const surfaceOf = (state: typeof after) =>
      drawerTerminalSurfaces(state).find(({ terminalIds }) =>
        terminalIds.includes(state.activeTerminalId),
      )?.id;
    const [lastUsed, used] = [surfaceOf(before), surfaceOf(after)];
    const wasClosed =
      lastUsed !== undefined && !drawerTerminalSurfaces(after).some(({ id }) => id === lastUsed);
    // A terminal that the server already had is not one that anybody asked for now.
    const isOnServer = (state: typeof next) =>
      state.serverObservationsByThreadKey[threadKey]?.ids.includes(after.activeTerminalId) === true;
    const isFound = isOnServer(next) && !isOnServer(last);
    followTabs(threadRef, {
      before: drawerTerminalSurfaces(before),
      after: drawerTerminalSurfaces(after),
      homeId: WORKSPACE_PANES.terminal,
      asked: used === lastUsed || wasClosed || isFound ? undefined : used,
      lastUsed: lastUsed ?? null,
      byUser: false,
      isFound,
    });
    // The drawer's last terminal takes it along, but not while it has other tabs.
    if (before.terminalOpen && !after.terminalOpen && after.terminalIds.length === 0) {
      const drawer = WORKSPACE_PANES.terminal;
      if (tabIdsIn(layoutWith(threadRef), threadRef, drawer).length > 0) {
        next.setDrawerOpen(threadRef, true);
      }
    }
  }
});

// What the user does.

/** Makes a tab the one that shortcuts are for. */
function makeActive(threadRef: ScopedThreadRef, surface: RightPanelSurface): void {
  if (surface.kind === "terminal" && isDrawerTerminal(threadRef, surface)) {
    useTerminalUiStateStore.getState().setActiveTerminal(threadRef, surface.activeTerminalId);
  } else useRightPanelStore.getState().enterSurface(threadRef, surface.id);
}

/** Says that the user went to a pane of tabs, or with undefined to the chat. */
export function enterPane(threadRef: ScopedThreadRef, paneId: string | undefined): void {
  if (paneId === undefined) {
    userPanes.delete(userWindowOf(threadRef));
    return;
  }
  userPanes.set(userWindowOf(threadRef), { threadKey: scopedThreadKey(threadRef), paneId });
  const selected = panesOf(threadRef).find((pane) => pane.paneId === paneId)?.selected;
  if (!selected) return;
  const active = activeSurfaceOnScreen(readPanel(threadRef));
  const isActive = isDrawerTerminal(threadRef, selected)
    ? selected.kind === "terminal" &&
      selected.terminalIds.includes(readDrawer(threadRef).activeTerminalId)
    : active?.id === selected.id;
  if (!isActive) makeActive(threadRef, selected);
}

/** Whether a pane is the one that the shortcut for a new tab opens one in. */
export function takesNewTabs(threadRef: ScopedThreadRef, paneId: string): boolean {
  const user = userPanes.get(userWindowOf(threadRef));
  const userPaneId = user?.threadKey === scopedThreadKey(threadRef) ? user.paneId : undefined;
  return paneId === (userPaneId ?? WORKSPACE_PANES.panel);
}

/** The tab the user is in, or undefined while they are in a chat or elsewhere. */
export function readUserTab(
  threadRef: ScopedThreadRef,
): { readonly paneId: string; readonly surface: RightPanelSurface } | undefined {
  const user = userPanes.get(userWindowOf(threadRef));
  if (user?.threadKey !== scopedThreadKey(threadRef)) return undefined;
  const isClosed =
    user.paneId === WORKSPACE_PANES.panel
      ? !readPanel(threadRef).isOpen
      : user.paneId === WORKSPACE_PANES.terminal && !readDrawer(threadRef).terminalOpen;
  const pane = panesOf(threadRef).find(({ paneId }) => paneId === user.paneId && !isClosed);
  return pane?.selected ? { paneId: pane.paneId, surface: pane.selected } : undefined;
}

/** The tab the user was in last, if it is on screen. */
export const readLastTab = (threadRef: ScopedThreadRef): RightPanelSurface | undefined => {
  const last = activeSurfaceOnScreen(readPanel(threadRef));
  if (last !== null) return last;
  const { terminalOpen } = readDrawer(threadRef);
  const drawer = panesOf(threadRef).find(({ paneId }) => paneId === WORKSPACE_PANES.terminal);
  return terminalOpen ? (drawer?.selected ?? undefined) : undefined;
};

/** What closes the tabs selected in a strip, and says whether there were any. */
const stripSelections = new Map<string, () => boolean>();
export function registerStripSelection(
  threadRef: ScopedThreadRef,
  paneId: string,
  close: () => boolean,
): () => void {
  const key = `${scopedThreadKey(threadRef)} ${paneId}`;
  stripSelections.set(key, close);
  return () => {
    if (stripSelections.get(key) === close) stripSelections.delete(key);
  };
}

export const closeStripSelection = (threadRef: ScopedThreadRef, paneId: string): boolean =>
  stripSelections.get(`${scopedThreadKey(threadRef)} ${paneId}`)?.() === true;

/** Shows a tab in its pane, which opens if it is the panel or the drawer. */
export function showTab(threadRef: ScopedThreadRef, surface: RightPanelSurface): void {
  const pane = paneOfSurface(threadRef, surface.id);
  if (surface.kind === "terminal" && isDrawerTerminal(threadRef, surface)) {
    useTerminalUiStateStore.getState().setActiveTerminal(threadRef, surface.activeTerminalId);
    if (pane?.paneId === WORKSPACE_PANES.panel) useRightPanelStore.getState().show(threadRef);
  } else useRightPanelStore.getState().activateSurface(threadRef, surface.id);
  if (pane?.paneId === WORKSPACE_PANES.terminal) {
    useTerminalUiStateStore.getState().setDrawerOpen(threadRef, true);
  }
  // Asking again for the tab that was used last changes no store, and another one may be in front.
  const layout = readLayout(threadRef);
  const next = layout && selectTab(layout, panelTabId(threadRef, surface));
  if (next !== undefined) saveLayout(threadRef, next);
}

/** Shows the chat again in a pane where one of its tabs is in front of it. */
export function showChatInPane(threadRef: ScopedThreadRef): void {
  const layout = readLayout(threadRef);
  const next = layout && selectTab(layout, workspaceTabId(threadRef));
  if (next !== undefined) saveLayout(threadRef, next);
  enterPane(threadRef, undefined);
}

/** Where tabs can be moved to. */
export type TabMove =
  | { readonly to: "pane"; readonly paneId: string; readonly index?: number }
  | { readonly to: "edge"; readonly paneId: string; readonly edge: PaneEdge }
  | { readonly to: "step"; readonly edge: PaneEdge }
  | { readonly to: "place"; readonly step: 1 | -1 };

function movedLayout(
  layout: WorkspaceLayout,
  threadRef: ScopedThreadRef,
  surfaces: ReadonlyArray<RightPanelSurface>,
  move: TabMove,
): WorkspaceLayout | undefined {
  const [first] = surfaces;
  const moved = applyMove(layout, threadRef, surfaces, move);
  if (moved === undefined || first === undefined) return moved;
  const paneId = paneOfTab(moved, panelTabId(threadRef, first));
  if (paneId !== undefined && isHomePaneId(paneId)) return moved;
  // Without room for a pane more, every pane of tabs would go to the panel.
  return hasRoomForPanes(threadRef) && fitsWindow(threadRef, layout, moved) ? moved : undefined;
}

function applyMove(
  layout: WorkspaceLayout,
  threadRef: ScopedThreadRef,
  surfaces: ReadonlyArray<RightPanelSurface>,
  move: TabMove,
): WorkspaceLayout | undefined {
  const ids = surfaces.map((surface) => panelTabId(threadRef, surface));
  switch (move.to) {
    case "pane":
      return placeTabs(layout, ids, move.paneId, move.index);
    case "edge":
      return splitTabs(layout, ids, move.paneId, move.edge);
    case "step":
      return stepTabs(layout, ids, move.edge);
    case "place":
      return ids.length === 1 ? stepTabInPane(layout, ids[0]!, move.step) : undefined;
  }
}

/** Whether a move would change anything, for menus that offer it. */
export function canMoveTabs(
  threadRef: ScopedThreadRef,
  surfaces: ReadonlyArray<RightPanelSurface>,
  move: TabMove,
): boolean {
  const layout = readLayout(threadRef);
  return layout !== undefined && movedLayout(layout, threadRef, surfaces, move) !== undefined;
}

/** Moves tabs of one chat. The panel or the drawer opens for tabs that come to it. */
export function moveTabs(
  threadRef: ScopedThreadRef,
  surfaces: ReadonlyArray<RightPanelSurface>,
  move: TabMove,
): boolean {
  const layout = readLayout(threadRef);
  const moved = layout && movedLayout(layout, threadRef, surfaces, move);
  const [first] = surfaces;
  if (moved === undefined || first === undefined) return false;
  const ids = surfaces.map((surface) => panelTabId(threadRef, surface));
  const paneId = paneOfTab(moved, ids[0]!);
  // A maximized pane would cover where the tab went.
  const maximized = maximizedPane(moved);
  const next =
    maximized !== undefined && maximized !== paneId ? maximizeChatPane(moved, undefined) : moved;
  const panel = useRightPanelStore.getState();
  if (paneId !== WORKSPACE_PANES.panel && readPanel(threadRef).maximized === true) {
    panel.setMaximized(threadRef, false);
  }
  saveLayout(threadRef, next);
  settleHomes(threadRef, layout, next, ids);
  saveLayout(threadRef, readLayout(threadRef) ?? next);
  for (const surface of surfaces) {
    // Moving a previewed file keeps it, as moving it among the panel's tabs does.
    if (surface.kind === "file" && surface.tabMode === "preview") {
      panel.keepFile(threadRef, surface.relativePath);
    }
  }
  if (paneId !== undefined) enterPane(threadRef, paneId);
  return true;
}

/** Puts every tab of a chat back in the panel, and its terminals in the drawer. */
export function resetTabs(threadRef: ScopedThreadRef): boolean {
  const layout = readLayout(threadRef);
  if (layout === undefined) return false;
  const idsOf = (surfaces: ReadonlyArray<RightPanelSurface>) =>
    surfaces.map((surface) => panelTabId(threadRef, surface));
  const { surfaces } = readPanel(threadRef);
  const back = [
    [WORKSPACE_PANES.panel, idsOf(surfaces)],
    [WORKSPACE_PANES.terminal, idsOf(terminalsOf(threadRef))],
  ] as const;
  const next = back.reduce<WorkspaceLayout>(
    (arranged, [paneId, ids]) => placeTabs(arranged, ids, paneId) ?? arranged,
    layout,
  );
  if (next === layout) return false;
  saveLayout(threadRef, maximizeChatPane(next, undefined));
  settleHomes(threadRef, layout, next);
  return true;
}

/** Whether any of a chat's tabs is not where it opens by itself. */
export function readHasMovedTabs(threadRef: ScopedThreadRef): boolean {
  const layout = readLayout(threadRef);
  return layout !== undefined && threadArrangement(layout, readShownPage(threadRef)) !== undefined;
}

/** Gives a pane of tabs all the room of the chats, or gives every pane its room back. */
export function toggleTabPaneMaximized(threadRef: ScopedThreadRef, paneId: string): boolean {
  const layout = readLayout(threadRef);
  if (layout === undefined || isHomePaneId(paneId)) return false;
  const isMaximized = maximizedPane(layout) !== undefined;
  saveLayout(threadRef, maximizeChatPane(layout, isMaximized ? undefined : paneId));
  return true;
}

export const threadRefOf = ({ environmentId, threadId }: WorkspaceThread): ScopedThreadRef =>
  scopeThreadRef(environmentId, threadId);
