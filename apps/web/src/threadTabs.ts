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
  mapTabsets,
  maximizeChatPane,
  maximizedPane,
  NO_THREAD_PAGE,
  type PaneEdge,
  replaces,
  resolveWindowFocus,
  showPageInLayout,
  threadArrangement,
  threadTabs,
  WORKSPACE_PANES,
  type WorkspaceLayout,
  type WorkspaceTab,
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
import {
  giveTabs,
  guestTabIds,
  guestThreads,
  takeTabs,
  type WindowPlace,
} from "@t3tools/client-runtime/workspace-windows";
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
import {
  findThreadPopout,
  revealPopout,
  type ThreadPopout,
  useThreadPopoutStore,
  workingThreadPopout,
} from "./threadPopoutStore";
import {
  mainWorkspaceWindowId,
  readClosedPlaces,
  readShownLayout,
  readWindowLayout,
  saveArrangement,
  saveClosedPlace,
  saveRoomForTabPanes,
  saveWindowLayout,
  saveWindowLayouts,
  useWorkspaceLayoutStore,
} from "./workspaceLayoutStore";
import {
  isDrawerTerminal,
  pageInWindow,
  type PaneTabs,
  panelTabId,
  readPaneTabs,
  readShownPage,
  workspaceSurface,
} from "./workspaceSurfaces";

// What the user can do with the tabs of a chat, wherever they are. The thread's stores say which tabs
// are open, and the layouts of the windows say where each one is: most in the window that shows the
// chat, and some perhaps in other windows, as guests.

/** The window that has a thread's chat. */
export const tabWindowOf = (threadRef: ScopedThreadRef): string =>
  findThreadPopout(threadRef)?.key ?? mainWorkspaceWindowId();

const readLayouts = () => useWorkspaceLayoutStore.getState().layouts;
const isAnyDrawn = (): boolean => Object.keys(readLayouts()).length > 0;

/** The windows that have tabs of a thread while its chat is not on screen there. */
const guestWindowsOf = (threadRef: ScopedThreadRef): ReadonlyArray<string> =>
  Object.entries(readLayouts()).flatMap(([windowId, layout]) =>
    guestTabIds(layout, threadRef).length > 0 ? [windowId] : [],
  );

/** The window that has a tab of a thread. */
export const windowOfSurface = (threadRef: ScopedThreadRef, surface: RightPanelSurface): string => {
  const id = panelTabId(threadRef, surface);
  const guest = guestWindowsOf(threadRef).find((windowId) =>
    guestTabIds(readLayouts()[windowId]!, threadRef).includes(id),
  );
  return guest ?? tabWindowOf(threadRef);
};

/** The layout of the window that shows a thread's chat. Undefined before one has drawn it. */
function layoutWith(threadRef: ScopedThreadRef): WorkspaceLayout | undefined {
  const layout = readLayouts()[tabWindowOf(threadRef)];
  return layout !== undefined && chatPaneOf(layout, threadRef) !== undefined ? layout : undefined;
}

/** Whether a window has room for panes of tabs beside its chats. */
const hasRoomForPanes = (windowId: string): boolean =>
  useWorkspaceLayoutStore.getState().withoutTabPanes[windowId] !== true;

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
  windowId: string,
  threadRef: ScopedThreadRef,
  last: WorkspaceLayout,
  next: WorkspaceLayout,
): boolean {
  const room = chatsRooms.get(windowId);
  if (room === undefined) return true;
  // The panel and the drawer close when their last tab leaves.
  const leaves = (paneId: string) =>
    tabIdsIn(last, threadRef, paneId).length > 0 && tabIdsIn(next, threadRef, paneId).length === 0;
  const isGuest = chatPaneOf(next, threadRef) === undefined;
  // The panel takes the tabs of the chats beside it, and never a guest's.
  return chatPanesFit(isGuest ? collapseTabPanes(next) : next, {
    width: room.width + (leaves(WORKSPACE_PANES.panel) ? room.panelWidth : 0),
    height: room.height + (leaves(WORKSPACE_PANES.terminal) ? room.drawerHeight : 0),
  });
}

/** The pane of tabs the user is in, by window. A chat is none, so what it opens goes to the panel. */
const userPanes = new Map<string, { readonly threadKey: string; readonly paneId: string }>();

/** The pane of a thread's tabs that the user is in, in the window they used last of those that have any. */
function userPaneOf(
  threadRef: ScopedThreadRef,
): { readonly windowId: string; readonly paneId: string } | undefined {
  const threadKey = scopedThreadKey(threadRef);
  const windowIds = [tabWindowOf(threadRef), ...guestWindowsOf(threadRef)];
  const working = workingWindowId();
  return windowIds
    .toSorted((left, right) => Number(right === working) - Number(left === working))
    .flatMap((windowId) => {
      const user = userPanes.get(windowId);
      return user?.threadKey === threadKey ? [{ windowId, paneId: user.paneId }] : [];
    })[0];
}

/** The window the user is in. */
const workingWindowId = (): string => workingThreadPopout()?.key ?? mainWorkspaceWindowId();

/** The pane of tabs the user is in, in a window, and the thread they are of, whose chat need not be there. */
export function readUserTabPane(
  windowId: string,
): { readonly threadRef: ScopedThreadRef; readonly paneId: string } | undefined {
  const user = userPanes.get(windowId);
  const threadRef = user && parseScopedThreadKey(user.threadKey);
  return user && threadRef ? { threadRef, paneId: user.paneId } : undefined;
}

const readPanel = (threadRef: ScopedThreadRef) =>
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef);
const readDrawer = (threadRef: ScopedThreadRef) =>
  selectThreadTerminalUiState(
    useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
    threadRef,
  );
const terminalsOf = (threadRef: ScopedThreadRef) => drawerTerminalSurfaces(readDrawer(threadRef));

/** A window's layout with what its chats and their guests have open now. */
function readLayout(
  windowId: string,
  /** A thread of which it does not count which tab its stores used last, for when they fell back to it. */
  forgetsLastUsed?: ScopedThreadRef,
): WorkspaceLayout | undefined {
  const { focus, layouts } = useWorkspaceLayoutStore.getState();
  const layout = layouts[windowId];
  if (layout === undefined) return undefined;
  const pageOf = (thread: WorkspaceThread, role: "chat" | "guest") => {
    const page = pageInWindow(readShownPage(thread), windowId, role, layouts, (shown) =>
      tabWindowOf(threadRefOf(shown)),
    );
    return forgetsLastUsed && workspaceTabId(thread) === workspaceTabId(forgetsLastUsed)
      ? {
          ...page,
          panel: { ...page.panel, selected: undefined },
          terminal: { ...page.terminal, selected: undefined },
        }
      : page;
  };
  const focused = resolveWindowFocus(layout, focus[windowId]);
  return showPageInLayout(
    layout,
    focused === undefined ? NO_THREAD_PAGE : pageOf(focused.thread, "chat"),
    focused?.paneId,
    chatPanes(layout).flatMap(({ id, tab }) =>
      tab === undefined || id === focused?.paneId ? [] : [pageOf(tab.data, "chat")],
    ),
    guestThreads(layout).map((thread) => pageOf(thread, "guest")),
  );
}

/** Saves a layout, and tells the panel's store which tabs it has elsewhere. */
function saveLayout(threadRef: ScopedThreadRef, windowId: string, layout: WorkspaceLayout): void {
  saveWindowLayout(windowId, layout);
  recordTabPlaces(threadRef);
}

/** Tells a thread's stores where its tabs are, and remembers that for the next time it opens. */
export function recordTabPlaces(threadRef: ScopedThreadRef): void {
  const layout = layoutWith(threadRef);
  if (layout === undefined && guestWindowsOf(threadRef).length === 0) return;
  const panel = panesOf(threadRef).find(({ paneId }) => paneId === WORKSPACE_PANES.panel);
  const inPanel = new Set(panel?.surfaces.map(({ id }) => id));
  useRightPanelStore.getState().setSurfacePlaces(threadRef, {
    away: readPanel(threadRef).surfaces.flatMap(({ id }) => (inPanel.has(id) ? [] : [id])),
    guests: terminalsOf(threadRef).flatMap(({ id }) => (inPanel.has(id) ? [id] : [])),
  });
  if (layout === undefined) return;
  const page = pageInWindow(
    readShownPage(threadRef),
    tabWindowOf(threadRef),
    "chat",
    readLayouts(),
    () => tabWindowOf(threadRef),
  );
  saveArrangement(threadRef, threadArrangement(layout, page));
}

/**
 * Records whether a window has room for panes of tabs. The panel shows their tabs while it has not,
 * so it opens for those that were on screen, and closes when it has none of its own.
 */
export function followRoom(
  windowId: string,
  /** The chat the user is in, if the window has one. */
  threadRef: ScopedThreadRef | undefined,
  { hasRoom, opensPanel }: { readonly hasRoom: boolean; readonly opensPanel: boolean },
): void {
  if (threadRef === undefined) {
    saveRoomForTabPanes(windowId, hasRoom);
    return;
  }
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

/** The panes that have tabs of a chat, as they are on screen, in every window. */
export function panesOf(threadRef: ScopedThreadRef): ReadonlyArray<PaneTabs> {
  const home = tabWindowOf(threadRef);
  const guests = guestWindowsOf(threadRef).flatMap((windowId) => {
    const layout = readShownLayout(windowId);
    return layout === undefined ? [] : [{ windowId, layout }];
  });
  const layout = layoutWith(threadRef) && readShownLayout(home);
  return readPaneTabs({ windowId: home, layout }, guests, threadRef);
}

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

type Target = (TabPlace | { readonly paneId: string }) & { readonly windowId: string };

/** Where a tab that opens now goes, or undefined for the panel or the drawer. */
function targetOf(
  threadRef: ScopedThreadRef,
  surface: RightPanelSurface,
  byUser: boolean,
): Target | undefined {
  const layouts = readLayouts();
  if (!isAnyDrawn()) return undefined;
  const home = tabWindowOf(threadRef);
  const place =
    reopening || ONE_OF_A_KIND.has(surface.kind)
      ? readClosedPlaces(threadRef)[panelTabId(threadRef, surface)]
      : undefined;
  if (place !== undefined) {
    const windowId =
      place.windowId !== undefined && layouts[place.windowId] !== undefined ? place.windowId : home;
    const isGuests = windowId !== home;
    if (isGuests || (layoutWith(threadRef) !== undefined && hasRoomForPanes(home))) {
      return { ...place, windowId };
    }
    return undefined;
  }
  const user = byUser ? userPaneOf(threadRef) : undefined;
  const layout = user && layouts[user.windowId];
  return user !== undefined &&
    layout !== undefined &&
    hasRoomForPanes(user.windowId) &&
    user.paneId !== WORKSPACE_PANES.panel &&
    paneTakesTabsOf(layout, user.paneId, threadRef)
    ? user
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
  const added = after.filter(({ id }) => !before.some((surface) => surface.id === id));
  const removed = before.filter(({ id }) => !after.some((surface) => surface.id === id));
  if ((added.length + removed.length === 0 && asked === undefined) || !isAnyDrawn()) return;
  const home = tabWindowOf(threadRef);
  const guestWindows = guestWindowsOf(threadRef);
  const lastHome = layoutWith(threadRef);
  if (lastHome === undefined && guestWindows.length === 0) return;
  const idOf = (surface: RightPanelSurface) => panelTabId(threadRef, surface);
  const windowOf = (tabId: string) =>
    guestWindows.find((windowId) =>
      guestTabIds(readLayouts()[windowId]!, threadRef).includes(tabId),
    );
  swapGuestTabs(threadRef, added, removed);
  const closed = removed.find(({ id }) => id === lastUsed);
  const closedIn = closed && panePlaceOf(threadRef, idOf(closed));
  // The stores fall back to any other tab. The one the user sees now is beside the closed one.
  const fellBack = closed !== undefined && asked === undefined;
  for (const surface of removed) {
    const id = idOf(surface);
    const windowId = windowOf(id);
    const last = windowId === undefined ? lastHome : readLayouts()[windowId];
    const place = last && tabPlace(last, id);
    saveClosedPlace(
      threadRef,
      id,
      place === undefined || (windowId === undefined && place.paneId === homeId)
        ? undefined
        : { ...place, windowId },
    );
  }
  const targets = added.flatMap((surface) => {
    const target = targetOf(threadRef, surface, byUser);
    return target === undefined || windowOf(idOf(surface)) !== undefined
      ? []
      : [{ id: idOf(surface), surface, target }];
  });
  const askedFor = asked === undefined ? undefined : after.find(({ id }) => id === asked);
  // Guests first, so that the chat's window does not take their tabs for its own.
  for (const windowId of new Set([
    ...guestWindows,
    ...targets.map(({ target }) => target.windowId),
  ])) {
    if (windowId === home) continue;
    let layout = readLayout(windowId, fellBack || isFound ? threadRef : undefined);
    if (layout === undefined) continue;
    for (const { id, surface, target } of targets) {
      if (target.windowId !== windowId) continue;
      const given = giveTabs(layout, [workspaceTab(threadRef, surface)], placeIn(target));
      if (given === undefined) continue;
      layout = given;
      saveClosedPlace(threadRef, id, undefined);
    }
    if (askedFor !== undefined) layout = selectTab(layout, idOf(askedFor)) ?? layout;
    saveWindowLayout(windowId, layout);
  }
  if (lastHome !== undefined) {
    let layout = readLayout(home, fellBack || isFound ? threadRef : undefined) ?? lastHome;
    for (const { id, target } of targets) {
      if (target.windowId !== home) continue;
      layout =
        ("index" in target
          ? placeTabAt(layout, id, target)
          : placeTabs(layout, [id], target.paneId)) ?? layout;
      saveClosedPlace(threadRef, id, undefined);
    }
    if (askedFor !== undefined) layout = selectTab(layout, idOf(askedFor)) ?? layout;
    saveWindowLayout(home, layout);
    settleHomes(threadRef, lastHome, layout);
  }
  recordTabPlaces(threadRef);
  if (!fellBack) return;
  const panes = panesOf(threadRef);
  const next =
    panes.find(
      ({ paneId, windowId }) => paneId === closedIn?.paneId && windowId === closedIn.windowId,
    )?.selected ?? panes.find(({ paneId }) => paneId === WORKSPACE_PANES.panel)?.selected;
  if (next) makeActive(threadRef, next);
}

const panePlaceOf = (
  threadRef: ScopedThreadRef,
  tabId: string,
): { readonly windowId: string; readonly paneId: string } | undefined =>
  Object.entries(readLayouts()).flatMap(([windowId, layout]) => {
    const paneId = paneOfTab(layout, tabId);
    const isItsWindow =
      windowId === tabWindowOf(threadRef) || guestTabIds(layout, threadRef).includes(tabId);
    return paneId === undefined || !isItsWindow ? [] : [{ windowId, paneId }];
  })[0];

const placeIn = (target: Target): WindowPlace => ({
  paneId: target.paneId,
  ...("index" in target ? { index: target.index } : {}),
});

const workspaceTab = (threadRef: ScopedThreadRef, surface: RightPanelSurface): WorkspaceTab => ({
  id: panelTabId(threadRef, surface),
  data: {
    environmentId: threadRef.environmentId,
    threadId: threadRef.threadId,
    surface: workspaceSurface(surface),
  },
});

/**
 * Puts a tab that took the place of another where that one was, in a window without the chat: the next
 * previewed file, or the page that a new browser tab opened. The chat's own window does this by itself.
 */
function swapGuestTabs(
  threadRef: ScopedThreadRef,
  added: ReadonlyArray<RightPanelSurface>,
  removed: ReadonlyArray<RightPanelSurface>,
): void {
  for (const surface of removed) {
    const last = workspaceTab(threadRef, surface);
    const nexts = added.map((next) => workspaceTab(threadRef, next));
    const [next, ...others] = nexts.filter((candidate) => replaces(candidate, last));
    if (next === undefined || others.length > 0) continue;
    for (const windowId of guestWindowsOf(threadRef)) {
      const layout = readLayouts()[windowId]!;
      if (!guestTabIds(layout, threadRef).includes(last.id)) continue;
      saveWindowLayout(windowId, {
        ...layout,
        root: mapTabsets(layout.root, (tabset) => ({
          ...tabset,
          tabs: tabset.tabs.map((tab) => (tab.id === last.id ? next : tab)),
          selectedId: tabset.selectedId === last.id ? next.id : tabset.selectedId,
        })),
      });
    }
  }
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

/** Says that the user went to a pane of tabs in a window, or with undefined to the chat. */
export function enterPane(
  threadRef: ScopedThreadRef,
  paneId: string | undefined,
  windowId = tabWindowOf(threadRef),
): void {
  if (paneId === undefined) {
    userPanes.delete(windowId);
    return;
  }
  userPanes.set(windowId, { threadKey: scopedThreadKey(threadRef), paneId });
  const selected = panesOf(threadRef).find(
    (pane) => pane.paneId === paneId && pane.windowId === windowId,
  )?.selected;
  if (!selected) return;
  const active = activeSurfaceOnScreen(readPanel(threadRef));
  const isActive = isDrawerTerminal(threadRef, selected)
    ? selected.kind === "terminal" &&
      selected.terminalIds.includes(readDrawer(threadRef).activeTerminalId)
    : active?.id === selected.id;
  if (!isActive) makeActive(threadRef, selected);
}

/** Whether a pane is the one that the shortcut for a new tab opens one in. */
export function takesNewTabs(
  threadRef: ScopedThreadRef,
  paneId: string,
  windowId: string,
): boolean {
  const user = userPaneOf(threadRef) ?? {
    windowId: tabWindowOf(threadRef),
    paneId: WORKSPACE_PANES.panel,
  };
  return paneId === user.paneId && windowId === user.windowId;
}

/** The tab the user is in, or undefined while they are in a chat or elsewhere. */
export function readUserTab(
  threadRef: ScopedThreadRef,
):
  | { readonly windowId: string; readonly paneId: string; readonly surface: RightPanelSurface }
  | undefined {
  const user = userPaneOf(threadRef);
  if (user === undefined) return undefined;
  const isClosed =
    user.paneId === WORKSPACE_PANES.panel
      ? !readPanel(threadRef).isOpen
      : user.paneId === WORKSPACE_PANES.terminal && !readDrawer(threadRef).terminalOpen;
  const pane = panesOf(threadRef).find(
    ({ paneId, windowId }) => paneId === user.paneId && windowId === user.windowId && !isClosed,
  );
  return pane?.selected
    ? { windowId: pane.windowId, paneId: pane.paneId, surface: pane.selected }
    : undefined;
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
  { windowId, paneId }: Pick<PaneTabs, "windowId" | "paneId">,
  close: () => boolean,
): () => void {
  const key = `${scopedThreadKey(threadRef)} ${windowId} ${paneId}`;
  stripSelections.set(key, close);
  return () => {
    if (stripSelections.get(key) === close) stripSelections.delete(key);
  };
}

export const closeStripSelection = (
  threadRef: ScopedThreadRef,
  { windowId, paneId }: Pick<PaneTabs, "windowId" | "paneId">,
): boolean =>
  stripSelections.get(`${scopedThreadKey(threadRef)} ${windowId} ${paneId}`)?.() === true;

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
  const windowId = windowOfSurface(threadRef, surface);
  const layout = readLayout(windowId);
  const next = layout && selectTab(layout, panelTabId(threadRef, surface));
  if (next !== undefined) saveLayout(threadRef, windowId, next);
  const popout = openPopoutOf(windowId);
  if (popout !== undefined && workingWindowId() !== windowId) void revealPopout(popout);
}

const openPopoutOf = (windowId: string): ThreadPopout | undefined =>
  useThreadPopoutStore.getState().popouts.find(({ key }) => key === windowId);

/** Shows the chat again in a pane where one of its tabs is in front of it. */
export function showChatInPane(threadRef: ScopedThreadRef): void {
  const windowId = tabWindowOf(threadRef);
  const layout = readLayout(windowId);
  const next = layout && selectTab(layout, workspaceTabId(threadRef));
  if (next !== undefined) saveLayout(threadRef, windowId, next);
  enterPane(threadRef, undefined);
}

/** Where tabs can be moved to. Without a `windowId` it is a place of the window they are in. */
export type TabMove =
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
  /** To where the window has room for them, or to their own places where it has their chat. */
  | { readonly to: "window"; readonly windowId: string };

/** The layouts that a move leaves, by window: one, or the one the tabs leave and the one they go to. */
type MovedLayouts = Readonly<Record<string, WorkspaceLayout>>;

const targetWindowOf = (move: TabMove): string | undefined =>
  "windowId" in move ? move.windowId : undefined;

function movedLayouts(
  threadRef: ScopedThreadRef,
  surfaces: ReadonlyArray<RightPanelSurface>,
  move: TabMove,
): MovedLayouts | undefined {
  const [first] = surfaces;
  if (first === undefined) return undefined;
  const ids = surfaces.map((surface) => panelTabId(threadRef, surface));
  const source = windowOfSurface(threadRef, first);
  const target = targetWindowOf(move) ?? source;
  const from = readLayout(source);
  const into = target === source ? from : (readLayout(target) ?? readWindowLayout(target));
  if (into === undefined) return undefined;
  const isGuest = chatPaneOf(into, threadRef) === undefined;
  const fits = (moved: WorkspaceLayout): boolean => {
    const paneId = paneOfTab(moved, ids[0]!);
    if (paneId === undefined || isHomePaneId(paneId)) return true;
    // Without room for a pane more, every pane of a chat's tabs would go to the panel.
    return (isGuest || hasRoomForPanes(target)) && fitsWindow(target, threadRef, into, moved);
  };
  if (target === source) {
    const moved = applyMove(into, ids, move);
    return moved !== undefined && fits(moved) ? { [target]: moved } : undefined;
  }
  // Of a chat that is not on screen anywhere, the stores alone say that it has these tabs.
  const taken = from && takeTabs(from, ids);
  const tabs = taken?.tabs ?? surfaces.map((surface) => workspaceTab(threadRef, surface));
  const given = giveTabs(into, tabs, placeOf(move));
  if (given === undefined) return undefined;
  const hasRoom = fits(given);
  if (!hasRoom && !isGuest) return undefined;
  return {
    ...(taken ? { [source]: taken.layout } : {}),
    // No window is too small for a guest. It has all of one that cannot show it beside the others.
    [target]: hasRoom ? given : maximizeChatPane(given, paneOfTab(given, ids[0]!)),
  };
}

const placeOf = (move: TabMove): WindowPlace | undefined =>
  move.to === "pane"
    ? { paneId: move.paneId, index: move.index }
    : move.to === "edge"
      ? { paneId: move.paneId, edge: move.edge }
      : undefined;

function applyMove(
  layout: WorkspaceLayout,
  ids: ReadonlyArray<string>,
  move: TabMove,
): WorkspaceLayout | undefined {
  switch (move.to) {
    case "pane":
      return placeTabs(layout, ids, move.paneId, move.index);
    case "edge":
      return splitTabs(layout, ids, move.paneId, move.edge);
    case "step":
      return stepTabs(layout, ids, move.edge);
    case "place":
      return ids.length === 1 ? stepTabInPane(layout, ids[0]!, move.step) : undefined;
    case "window":
      return undefined;
  }
}

/** Whether a move would change anything, for menus that offer it. */
export const canMoveTabs = (
  threadRef: ScopedThreadRef,
  surfaces: ReadonlyArray<RightPanelSurface>,
  move: TabMove,
): boolean => movedLayouts(threadRef, surfaces, move) !== undefined;

/** Moves tabs of one chat. The panel or the drawer opens for tabs that come to it. */
export function moveTabs(
  threadRef: ScopedThreadRef,
  surfaces: ReadonlyArray<RightPanelSurface>,
  move: TabMove,
): boolean {
  const moved = movedLayouts(threadRef, surfaces, move);
  const [first] = surfaces;
  if (moved === undefined || first === undefined) return false;
  const ids = surfaces.map((surface) => panelTabId(threadRef, surface));
  const source = windowOfSurface(threadRef, first);
  const target = targetWindowOf(move) ?? source;
  const home = tabWindowOf(threadRef);
  const lastHome = readLayout(home);
  const paneId = paneOfTab(moved[target]!, ids[0]!);
  const panel = useRightPanelStore.getState();
  if (
    (paneId !== WORKSPACE_PANES.panel || target !== source) &&
    readPanel(threadRef).maximized === true
  ) {
    panel.setMaximized(threadRef, false);
  }
  saveWindowLayouts(
    Object.fromEntries(
      Object.entries(moved).map(([windowId, layout]) => {
        // A maximized pane would cover where the tab went.
        const maximized = windowId === target ? maximizedPane(layout) : undefined;
        const isCovered = maximized !== undefined && maximized !== paneId;
        return [windowId, { layout: isCovered ? maximizeChatPane(layout, undefined) : layout }];
      }),
    ),
  );
  recordTabPlaces(threadRef);
  const nextHome = layoutWith(threadRef);
  if (nextHome !== undefined) {
    settleHomes(threadRef, lastHome, nextHome, target === home ? ids : []);
    saveLayout(threadRef, home, readLayout(home) ?? nextHome);
  }
  for (const surface of surfaces) {
    // Moving a previewed file keeps it, as moving it among the panel's tabs does.
    if (surface.kind === "file" && surface.tabMode === "preview") {
      panel.keepFile(threadRef, surface.relativePath);
    }
  }
  if (source !== target && userPanes.get(source)?.threadKey === scopedThreadKey(threadRef)) {
    userPanes.delete(source);
  }
  if (paneId !== undefined) enterPane(threadRef, paneId, target);
  return true;
}

/** Puts every tab of a chat back in the panel, and its terminals in the drawer, from every window. */
export function resetTabs(threadRef: ScopedThreadRef): boolean {
  const home = tabWindowOf(threadRef);
  if (layoutWith(threadRef) === undefined) return false;
  const last = readLayout(home);
  const away = guestWindowsOf(threadRef).flatMap((windowId) => {
    const layout = readLayouts()[windowId]!;
    const taken = takeTabs(layout, guestTabIds(layout, threadRef));
    return taken === undefined ? [] : [[windowId, { layout: taken.layout }] as const];
  });
  saveWindowLayouts(Object.fromEntries(away));
  const layout = readLayout(home);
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
  if (next === last) return false;
  saveLayout(threadRef, home, maximizeChatPane(next, undefined));
  settleHomes(threadRef, last, next);
  return true;
}

/** Takes the tabs of a thread out of the windows that do not show its chat. */
export function dropGuestTabs(threadRef: ScopedThreadRef): void {
  for (const windowId of guestWindowsOf(threadRef)) {
    const layout = readLayouts()[windowId]!;
    const taken = takeTabs(layout, guestTabIds(layout, threadRef));
    if (taken !== undefined) saveWindowLayout(windowId, taken.layout);
  }
}

/** Whether any of a chat's tabs is not where it opens by itself. */
export function readHasMovedTabs(threadRef: ScopedThreadRef): boolean {
  if (layoutWith(threadRef) === undefined) return false;
  if (guestWindowsOf(threadRef).length > 0) return true;
  const layout = readLayout(tabWindowOf(threadRef));
  return layout !== undefined && threadArrangement(layout, readShownPage(threadRef)) !== undefined;
}

/** Shows a pane of tabs where the window shows one pane at a time. */
export function showTabPaneAlone(
  threadRef: ScopedThreadRef,
  { windowId, paneId }: Pick<PaneTabs, "windowId" | "paneId">,
): void {
  const layout = readLayout(windowId);
  if (layout === undefined) return;
  saveLayout(threadRef, windowId, maximizeChatPane(layout, paneId));
  enterPane(threadRef, paneId, windowId);
}

/** Gives a pane of tabs all the room of the chats, or gives every pane its room back. */
export function toggleTabPaneMaximized(
  threadRef: ScopedThreadRef,
  { windowId, paneId }: Pick<PaneTabs, "windowId" | "paneId">,
): boolean {
  const layout = readLayout(windowId);
  if (layout === undefined || isHomePaneId(paneId)) return false;
  const isMaximized = maximizedPane(layout) !== undefined;
  saveLayout(threadRef, windowId, maximizeChatPane(layout, isMaximized ? undefined : paneId));
  return true;
}

export const threadRefOf = ({ environmentId, threadId }: WorkspaceThread): ScopedThreadRef =>
  scopeThreadRef(environmentId, threadId);
