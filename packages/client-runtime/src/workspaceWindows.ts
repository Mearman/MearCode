import {
  besideNode,
  chatAreaOf,
  chatPaneOf,
  chatPanes,
  freeId,
  isChatPaneId,
  isChatTab,
  isTabPaneId,
  mapTabsets,
  ONE_PAGE_LAYOUT,
  openChatTab,
  ownerOf,
  paneWithChat,
  type PaneEdge,
  splitChatPane,
  tabsetsOf,
  TAB_PANE,
  threadOf,
  tidyLayout,
  withChatArea,
  withoutChat,
  withSelected,
  closeChatTab,
  WORKSPACE_PANES,
  type WorkspaceLayout,
  type WorkspaceTab,
  workspaceTabId,
  workspaceTabsets,
  type WorkspaceThread,
} from "./workspaceLayout.ts";
import { paneTakesTabsOf, placeTabs, splitTabs, tabPanes } from "./workspaceTabs.ts";

/**
 * Moving tabs between the layouts of two windows. One window lets go of them and the other takes them,
 * each as a whole layout. A chat takes its own tabs along. Another tab can go to a window that does not
 * have its chat, as a guest in a pane of its own there, while the chat stays where it is.
 */

/** Where tabs go in a window. Without one they go where that window has room for them. */
export type WindowPlace =
  | { readonly paneId: string; readonly index?: number | undefined }
  | { readonly paneId: string; readonly edge: PaneEdge };

/** The layout of a window that has no tabs yet. */
export const EMPTY_WINDOW_LAYOUT: WorkspaceLayout = ONE_PAGE_LAYOUT;

/** Whether a window has nothing left to show. */
export const isEmptyWindow = (layout: WorkspaceLayout): boolean =>
  workspaceTabsets(layout).every(({ tabs }) => tabs.length === 0);

/** The threads that have tabs in a window while their chat is not on screen there. */
export function guestThreads(layout: WorkspaceLayout): ReadonlyArray<WorkspaceThread> {
  const chats = new Set(chatPanes(layout).map(({ tab }) => tab?.id));
  const guests = new Map<string, WorkspaceThread>();
  for (const { id, tabs } of tabsetsOf(layout.root)) {
    if (!isTabPaneId(id)) continue;
    for (const tab of tabs) {
      if (!isChatTab(tab) && !chats.has(ownerOf(tab))) guests.set(ownerOf(tab), threadOf(tab.data));
    }
  }
  return [...guests.values()];
}

/** The ids of a thread's own tabs that a window has as a guest. */
export const guestTabIds = (
  layout: WorkspaceLayout,
  thread: WorkspaceThread,
): ReadonlyArray<string> =>
  chatPaneOf(layout, thread) !== undefined
    ? []
    : tabPanes(layout, thread).flatMap(({ tabs }) =>
        tabs.flatMap((tab) =>
          !isChatTab(tab) && ownerOf(tab) === workspaceTabId(thread) ? [tab.id] : [],
        ),
      );

/** Takes tabs of one chat out of a window. Undefined where it has none of them. */
export function takeTabs(
  layout: WorkspaceLayout,
  tabIds: ReadonlyArray<string>,
): { readonly layout: WorkspaceLayout; readonly tabs: ReadonlyArray<WorkspaceTab> } | undefined {
  const ids = new Set(tabIds);
  const all = workspaceTabsets(layout).flatMap(({ tabs }) => tabs);
  const tabs = tabIds.flatMap((id) => all.find((tab) => tab.id === id && !isChatTab(tab)) ?? []);
  if (tabs.length === 0) return undefined;
  const left = tidyLayout({
    ...layout,
    root: mapTabsets(layout.root, (tabset) => {
      if (!tabset.tabs.some(({ id }) => ids.has(id))) return tabset;
      const rest = tabset.tabs.filter(({ id }) => !ids.has(id));
      if (tabset.selectedId === undefined || !ids.has(tabset.selectedId)) {
        return { ...tabset, tabs: rest };
      }
      const at = tabset.tabs.findIndex(({ id }) => id === tabset.selectedId);
      const next = tabset.tabs.slice(at).find(({ id }) => !ids.has(id)) ?? rest.at(-1);
      return next === undefined
        ? { ...tabset, tabs: rest }
        : withSelected({ ...tabset, tabs: rest }, next.id);
    }),
  });
  return { layout: left, tabs };
}

/** The layout without an empty chat pane beside other panes, which only a window without tabs keeps. */
function withoutEmptyChats(layout: WorkspaceLayout): WorkspaceLayout {
  const area = chatAreaOf(layout);
  if (area === undefined || tabsetsOf(area).every(({ tabs }) => tabs.length === 0)) return layout;
  return tidyLayout({
    ...layout,
    root: mapTabsets(layout.root, (tabset) =>
      isChatPaneId(tabset.id) && tabset.tabs.length === 0
        ? { ...tabset, keepWhenEmpty: undefined }
        : tabset,
    ),
  });
}

/** The pane that tabs which were sent to a window go beside, at which edge: its last one. */
const lastPlace = (
  layout: WorkspaceLayout,
): { readonly paneId: string; readonly edge: PaneEdge } | undefined => {
  const area = chatAreaOf(layout);
  const last = area && tabsetsOf(area).at(-1);
  return last && { paneId: last.id, edge: "right" };
};

/**
 * Puts tabs of one chat in a window that does not have them, and shows the first. Where their place does
 * not take them they stay out, and it is undefined. Without a place they go to the panes that the chat's
 * other tabs are in: the panel where the window shows the chat, or else a pane of their own.
 */
export function giveTabs(
  layout: WorkspaceLayout,
  tabs: ReadonlyArray<WorkspaceTab>,
  place?: WindowPlace,
): WorkspaceLayout | undefined {
  const [first] = tabs;
  const area = chatAreaOf(layout);
  if (first === undefined || area === undefined) return undefined;
  const thread = threadOf(first.data);
  const ids = tabs.map(({ id }) => id);
  const present = new Set(
    workspaceTabsets(layout).flatMap((tabset) => tabset.tabs.map((tab) => tab.id)),
  );
  if (ids.some((id) => present.has(id))) return undefined;
  const isEmpty = tabsetsOf(area).every((tabset) => tabset.tabs.length === 0);
  if (isEmpty) {
    const pane = {
      type: "tabset" as const,
      id: freeId(layout, TAB_PANE),
      tabs,
      selectedId: first.id,
    };
    return withoutEmptyChats(
      withChatArea(layout, besideNode(area, area.id, "right", pane, freeId(layout, "split"))),
    );
  }
  const guestPane = tabPanes(layout, thread)[0]?.id;
  const to =
    place ??
    (chatPaneOf(layout, thread) !== undefined
      ? { paneId: WORKSPACE_PANES.panel }
      : guestPane !== undefined
        ? { paneId: guestPane }
        : lastPlace(layout));
  if (to === undefined) return undefined;
  // The panel holds them for the moment, and the moves within one window take them from there.
  const held = tidyLayout({
    ...layout,
    root: mapTabsets(layout.root, (tabset) =>
      tabset.id === WORKSPACE_PANES.panel ? { ...tabset, tabs: [...tabset.tabs, ...tabs] } : tabset,
    ),
  });
  if ("edge" in to) return splitTabs(held, ids, to.paneId, to.edge);
  if (!paneTakesTabsOf(layout, to.paneId, thread)) return undefined;
  if (to.paneId !== WORKSPACE_PANES.panel) return placeTabs(held, ids, to.paneId, to.index);
  const shown = tidyLayout({
    ...held,
    root: mapTabsets(held.root, (tabset) =>
      tabset.id === WORKSPACE_PANES.panel ? withSelected(tabset, first.id) : tabset,
    ),
  });
  return to.index === undefined ? shown : (placeTabs(shown, ids, to.paneId, to.index) ?? shown);
}

/**
 * Takes a chat and its tabs out of a window, also the last one, which `closeChatTab` leaves. Says which
 * pane the user is in then, if the window still has a chat. Undefined where it does not have this one.
 */
export function takeChat(
  layout: WorkspaceLayout,
  thread: WorkspaceThread,
): { readonly layout: WorkspaceLayout; readonly nextPaneId: string | undefined } | undefined {
  const closed = closeChatTab(layout, thread);
  if (closed !== undefined) return closed;
  const pane = paneWithChat(layout, thread);
  if (pane === undefined) return undefined;
  const left = withoutChat(layout, pane.id);
  // The pane of the last chat is what an empty window opens its next one in.
  return {
    layout: chatAreaOf(left) === undefined ? EMPTY_WINDOW_LAYOUT : left,
    nextPaneId: undefined,
  };
}

/**
 * Puts a thread's chat in a window that does not have it, and shows it. Its tabs follow as they do when
 * it opens there. Without a place it becomes a tab of the pane `focusedPaneId`, or of the first chat's.
 */
export function giveChat(
  layout: WorkspaceLayout,
  thread: WorkspaceThread,
  place?: WindowPlace,
  focusedPaneId?: string,
): WorkspaceLayout | undefined {
  if (paneWithChat(layout, thread) !== undefined) return undefined;
  if (place !== undefined && "edge" in place) {
    return splitChatPane(layout, place.paneId, place.edge, thread)?.layout;
  }
  const chats = chatPanes(layout);
  const pane = chats.find(({ id }) => id === (place?.paneId ?? focusedPaneId));
  if (pane !== undefined) return openChatTab(layout, pane.id, thread, place?.index);
  // A pane of another chat's tabs takes no chat.
  if (place !== undefined) return undefined;
  const [first] = chats;
  if (first !== undefined) return openChatTab(layout, first.id, thread);
  const beside = chatAreaOf(layout);
  const firstPane = beside && tabsetsOf(beside)[0];
  return firstPane && splitChatPane(layout, firstPane.id, "left", thread)?.layout;
}

/** What a pane holds, which moves as one when the user moves the whole pane. */
export type PaneGroup =
  | {
      readonly kind: "chats";
      readonly chats: ReadonlyArray<WorkspaceThread>;
      /** The one the pane shows. */
      readonly shown: WorkspaceThread;
    }
  | {
      readonly kind: "tabs";
      readonly thread: WorkspaceThread;
      readonly tabIds: ReadonlyArray<string>;
      readonly selectedId: string;
    };

/**
 * The tabs of a pane as one group. The panel and the drawer hold the tabs of several chats, and their
 * group is the one of `thread`. Undefined for an empty pane.
 */
export function paneGroup(
  layout: WorkspaceLayout,
  paneId: string,
  thread?: WorkspaceThread,
): PaneGroup | undefined {
  const chatPane = chatPanes(layout).find(({ id }) => id === paneId);
  if (chatPane !== undefined) {
    return (
      chatPane.tab && {
        kind: "chats",
        chats: chatPane.chats.map(({ data }) => threadOf(data)),
        shown: threadOf(chatPane.tab.data),
      }
    );
  }
  const tabset = tabsetsOf(layout.root).find(({ id }) => id === paneId);
  const tabs =
    tabset?.tabs.filter((tab) => thread === undefined || ownerOf(tab) === workspaceTabId(thread)) ??
    [];
  const [first] = tabs;
  if (first === undefined) return undefined;
  return {
    kind: "tabs",
    thread: threadOf(first.data),
    tabIds: tabs.map(({ id }) => id),
    selectedId: tabs.find(({ id }) => id === tabset?.selectedId)?.id ?? first.id,
  };
}

/** Where the chats of a pane that moved as a group are, after the first one has its place. */
export function giveRestOfGroup(
  layout: WorkspaceLayout,
  group: Extract<PaneGroup, { kind: "chats" }>,
  paneId: string,
): WorkspaceLayout {
  const all = group.chats.reduce(
    (next, thread, index) => openChatTab(next, paneId, thread, index) ?? next,
    layout,
  );
  const shownId = workspaceTabId(group.shown);
  return tidyLayout({
    ...all,
    root: mapTabsets(all.root, (tabset) =>
      tabset.id === paneId ? withSelected(tabset, shownId) : tabset,
    ),
  });
}

/**
 * Adds the chats of a window that closes to another one, as tabs behind the chat that its pane shows, so
 * the user stays where they are. A window without a chat shows the first.
 */
export function returnChats(
  layout: WorkspaceLayout,
  chats: ReadonlyArray<WorkspaceThread>,
  focusedPaneId?: string,
): WorkspaceLayout {
  return chats.reduce((last, thread) => {
    const shown = new Map(chatPanes(last).map(({ id, tab }) => [id, tab?.id]));
    const next = giveChat(last, thread, undefined, focusedPaneId);
    if (next === undefined) return last;
    const pane = paneWithChat(next, thread);
    const before = pane && shown.get(pane.id);
    if (pane === undefined || before === undefined) return next;
    return tidyLayout({
      ...next,
      root: mapTabsets(next.root, (tabset) =>
        tabset.id === pane.id ? withSelected(tabset, before) : tabset,
      ),
    });
  }, layout);
}
