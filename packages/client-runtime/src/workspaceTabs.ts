import {
  besideNode,
  chatAreaOf,
  chatPaneOf,
  chatPanes,
  comesFirst,
  freeId,
  isChatPaneId,
  isChatTab,
  isHomePaneId,
  mapTabsets,
  moveDivider,
  ownerOf,
  type PaneEdge,
  paneAt,
  shownTabId,
  tabsetsOf,
  TAB_PANE,
  threadTabs,
  tidyLayout,
  withChatArea,
  withSelected,
  WORKSPACE_PANES,
  type WorkspaceLayout,
  type WorkspaceNode,
  type WorkspaceTab,
  type WorkspaceTabset,
  workspaceTabId,
  workspaceTabsets,
  type WorkspaceThread,
} from "./workspaceLayout.ts";

/**
 * Arranging a chat's tabs: its diff, files, terminals and so on. They can be in the window's panel or
 * drawer, beside the chat in the chat's own pane, or in panes of their own among the chats. A pane of
 * tabs holds the tabs of one chat, and is on screen for as long as the chat has a pane. Every
 * function takes and returns whole layouts, and says undefined where nothing would change.
 */

const threadOfTab = ({ data: { environmentId, threadId } }: WorkspaceTab): WorkspaceThread => ({
  environmentId,
  threadId,
});

export const paneOfTab = (layout: WorkspaceLayout, tabId: string): string | undefined =>
  workspaceTabsets(layout).find(({ tabs }) => tabs.some(({ id }) => id === tabId))?.id;

const findTab = (layout: WorkspaceLayout, tabId: string): WorkspaceTab | undefined =>
  workspaceTabsets(layout)
    .flatMap(({ tabs }) => tabs)
    .find((tab) => tab.id === tabId && !isChatTab(tab));

/** The panes that hold only tabs of a chat, in reading order. */
export function tabPanes(
  layout: WorkspaceLayout,
  thread?: WorkspaceThread,
): ReadonlyArray<WorkspaceTabset> {
  return tabsetsOf(layout.root).filter(
    (tabset) =>
      !isChatPaneId(tabset.id) &&
      !isHomePaneId(tabset.id) &&
      (thread === undefined || threadTabs(tabset, thread).length > 0),
  );
}

/**
 * Whether a pane takes a chat's tabs: the chat's own pane, its tab panes, and the panel and the drawer.
 * Those two show the tabs of chats in the window only, so they take none of a chat in another one.
 */
export function paneTakesTabsOf(
  layout: WorkspaceLayout,
  paneId: string,
  thread: WorkspaceThread,
): boolean {
  const chat = chatPaneOf(layout, thread);
  return (
    (isHomePaneId(paneId) && chat !== undefined) ||
    chat?.id === paneId ||
    tabPanes(layout, thread).some(({ id }) => id === paneId)
  );
}

/** Shows a tab in the pane it is in. A chat's own id shows the chat again. */
export function selectTab(layout: WorkspaceLayout, tabId: string): WorkspaceLayout | undefined {
  const pane = workspaceTabsets(layout).find(({ tabs }) => tabs.some(({ id }) => id === tabId));
  if (pane === undefined || pane.selectedId === tabId) return undefined;
  const select = <Tabset extends Pick<WorkspaceTabset, "id" | "selectedId" | "recentTabIds">>(
    tabset: Tabset,
  ): Tabset => (tabset.id === pane.id ? withSelected(tabset, tabId) : tabset);
  return tidyLayout({
    ...layout,
    root: mapTabsets(layout.root, select),
    floating: layout.floating?.map(select),
  });
}

/** The tabs of one chat among some ids, in the order the ids have. */
function ownTabs(
  layout: WorkspaceLayout,
  tabIds: ReadonlyArray<string>,
): { readonly tabs: ReadonlyArray<WorkspaceTab>; readonly thread: WorkspaceThread } | undefined {
  const tabs = tabIds.flatMap((id) => findTab(layout, id) ?? []);
  const [first] = tabs;
  if (first === undefined) return undefined;
  const thread = threadOfTab(first);
  const owner = workspaceTabId(thread);
  return { tabs: tabs.filter((tab) => workspaceTabId(threadOfTab(tab)) === owner), thread };
}

/** Takes tabs out of their panes. Each pane they leave shows the tab that takes their place. */
function takeOut(
  tabset: WorkspaceTabset,
  ids: ReadonlySet<string>,
  thread: WorkspaceThread,
): WorkspaceTabset {
  if (!tabset.tabs.some(({ id }) => ids.has(id))) return tabset;
  const shown = shownTabId(tabset, thread);
  const tabs = tabset.tabs.filter(({ id }) => !ids.has(id));
  if (shown === undefined || !ids.has(shown)) return { ...tabset, tabs };
  const own = tabset.tabs.filter(
    (tab) => workspaceTabId(threadOfTab(tab)) === workspaceTabId(thread),
  );
  const index = own
    .slice(
      0,
      own.findIndex(({ id }) => id === shown),
    )
    .filter(({ id }) => !ids.has(id));
  const left = own.filter(({ id }) => !ids.has(id));
  const next = left[Math.min(index.length, left.length - 1)];
  return next === undefined ? { ...tabset, tabs } : withSelected({ ...tabset, tabs }, next.id);
}

/**
 * Puts tabs of one chat in a pane that takes them, at a place among the chat's tabs there or else at
 * the end, and shows the first of them. The same pane with an index reorders them.
 */
export function placeTabs(
  layout: WorkspaceLayout,
  tabIds: ReadonlyArray<string>,
  paneId: string,
  index?: number,
): WorkspaceLayout | undefined {
  const moving = ownTabs(layout, tabIds);
  if (moving === undefined || !paneTakesTabsOf(layout, paneId, moving.thread)) return undefined;
  const { tabs, thread } = moving;
  const ids = new Set(tabs.map(({ id }) => id));
  const target = tabsetsOf(layout.root).find(({ id }) => id === paneId);
  if (target === undefined) return undefined;
  const isReorder = tabs.every(({ id }) => target.tabs.some((tab) => tab.id === id));
  if (isReorder && index === undefined) return undefined;
  const others = threadTabs(target, thread).filter(({ id }) => !ids.has(id));
  const before = index === undefined ? undefined : others[Math.max(index, 0)];
  const place = (tabset: WorkspaceTabset): WorkspaceTabset => {
    if (tabset.id !== paneId) return takeOut(tabset, ids, thread);
    const rest = tabset.tabs.filter(({ id }) => !ids.has(id));
    const last = others.at(-1)?.id;
    const at =
      before !== undefined
        ? rest.findIndex(({ id }) => id === before.id)
        : last !== undefined
          ? rest.findIndex(({ id }) => id === last) + 1
          : rest.length;
    const placed = { ...tabset, tabs: [...rest.slice(0, at), ...tabs, ...rest.slice(at)] };
    const shown = shownTabId(layoutPane(layout, paneId) ?? tabset, thread);
    return isReorder && shown !== undefined ? placed : withSelected(placed, tabs[0]!.id);
  };
  const next = tidyLayout({ ...layout, root: mapTabsets(layout.root, place) });
  return sameTabs(next, layout) ? undefined : next;
}

const layoutPane = (layout: WorkspaceLayout, paneId: string): WorkspaceTabset | undefined =>
  tabsetsOf(layout.root).find(({ id }) => id === paneId);

const sameTabs = (left: WorkspaceLayout, right: WorkspaceLayout): boolean => {
  const tabsIn = (layout: WorkspaceLayout) =>
    JSON.stringify(workspaceTabsets(layout).map(({ id, tabs }) => [id, tabs.map((tab) => tab.id)]));
  return tabsIn(left) === tabsIn(right);
};

/**
 * Puts tabs of one chat in a pane of their own at an edge of a chat's pane or of a pane of tabs,
 * which gives it half its room. The panel and the drawer are not split.
 */
export function splitTabs(
  layout: WorkspaceLayout,
  tabIds: ReadonlyArray<string>,
  targetPaneId: string,
  edge: PaneEdge,
): WorkspaceLayout | undefined {
  const moving = ownTabs(layout, tabIds);
  const area = chatAreaOf(layout);
  if (moving === undefined || area === undefined) return undefined;
  const { tabs, thread } = moving;
  const ids = new Set(tabs.map(({ id }) => id));
  const left = tidyLayout({
    ...layout,
    root: mapTabsets(layout.root, (tabset) => takeOut(tabset, ids, thread)),
  });
  const leftArea = chatAreaOf(left);
  // The pane they leave is gone when they are all it had, and then there is nothing to be beside.
  if (leftArea === undefined || !tabsetsOf(leftArea).some(({ id }) => id === targetPaneId)) {
    return undefined;
  }
  // A whole pane that moves keeps its id, so what draws it stays mounted.
  const whole = tabPanes(layout, thread).find((pane) => pane.tabs.every(({ id }) => ids.has(id)));
  const [first] = tabs;
  const pane: WorkspaceTabset = {
    type: "tabset",
    id: whole?.id ?? freeId(layout, TAB_PANE),
    tabs,
    selectedId: whole?.selectedId ?? first?.id,
  };
  const next = withChatArea(
    left,
    besideNode(leftArea, targetPaneId, edge, pane, freeId(layout, "split")),
  );
  return sameTabs(next, layout) && whole !== undefined && !hasMoved(next, layout, pane.id)
    ? undefined
    : next;
}

/** Whether a pane has other neighbours than before. */
function hasMoved(next: WorkspaceLayout, last: WorkspaceLayout, paneId: string): boolean {
  return (["left", "right", "top", "bottom"] as const).some(
    (edge) => paneAt(next, paneId, edge) !== paneAt(last, paneId, edge),
  );
}

/**
 * Moves tabs one step towards an edge of the window, as the arrow of a keyboard would: into the pane
 * there if it takes them, else past it. At the edge of the chats they go to the panel on the right
 * or the drawer below, and elsewhere they leave the others of their pane for a pane of their own.
 */
export function stepTabs(
  layout: WorkspaceLayout,
  tabIds: ReadonlyArray<string>,
  edge: PaneEdge,
): WorkspaceLayout | undefined {
  const moving = ownTabs(layout, tabIds);
  const [first] = moving?.tabs ?? [];
  const from = first && paneOfTab(layout, first.id);
  if (moving === undefined || from === undefined) return undefined;
  const { thread } = moving;
  const chat = chatPaneOf(layout, thread)?.id;
  if (isHomePaneId(from)) {
    const isPanel = from === WORKSPACE_PANES.panel;
    if (!isPanel && edge === "right") return placeTabs(layout, tabIds, WORKSPACE_PANES.panel);
    if (edge !== (isPanel ? "left" : "top") || chat === undefined) return undefined;
    const facing: PaneEdge = isPanel ? "right" : "bottom";
    const beside = tabPanes(layout, thread).find(
      ({ id }) => paneAt(layout, id, facing) === undefined,
    );
    return beside ? placeTabs(layout, tabIds, beside.id) : splitTabs(layout, tabIds, chat, facing);
  }
  const beside = paneAt(layout, from, edge);
  if (beside !== undefined) {
    return paneTakesTabsOf(layout, beside, thread) && beside !== chat
      ? placeTabs(layout, tabIds, beside)
      : splitTabs(layout, tabIds, beside, edge);
  }
  if (chat !== undefined && edge === "right") {
    return placeTabs(layout, tabIds, WORKSPACE_PANES.panel);
  }
  if (chat !== undefined && edge === "bottom") {
    return placeTabs(layout, tabIds, WORKSPACE_PANES.terminal);
  }
  return splitTabs(layout, tabIds, from, edge);
}

/** Moves a tab past the next or previous one of its chat in the same pane. */
export function stepTabInPane(
  layout: WorkspaceLayout,
  tabId: string,
  step: 1 | -1,
): WorkspaceLayout | undefined {
  const tab = findTab(layout, tabId);
  const pane = tab && layoutPane(layout, paneOfTab(layout, tabId) ?? "");
  if (tab === undefined || pane === undefined) return undefined;
  const tabs = threadTabs(pane, threadOfTab(tab));
  const index = tabs.findIndex(({ id }) => id === tabId) + step;
  return index < 0 || index >= tabs.length ? undefined : placeTabs(layout, [tabId], pane.id, index);
}

/** Where a tab is, to put it back there after it closed, or its whole pane did. */
export interface TabPlace {
  readonly paneId: string;
  /** Among its chat's tabs in the pane. */
  readonly index: number;
  /** For the only tab of a pane: the pane beside it, on which side of that, and their room. */
  readonly beside?: {
    readonly paneId: string;
    readonly edge: PaneEdge;
    /** How much of the room of both was the pane's, from 0 to 1. */
    readonly share: number;
  };
}

export function tabPlace(layout: WorkspaceLayout, tabId: string): TabPlace | undefined {
  const tab = findTab(layout, tabId);
  const pane = tab && layoutPane(layout, paneOfTab(layout, tabId) ?? "");
  if (tab === undefined || pane === undefined) return undefined;
  const index = threadTabs(pane, threadOfTab(tab)).findIndex(({ id }) => id === tabId);
  const area = chatAreaOf(layout);
  const isAlone = !isChatPaneId(pane.id) && !isHomePaneId(pane.id) && pane.tabs.length === 1;
  const neighbour = isAlone && area ? neighbourOf(area, pane.id) : undefined;
  return { paneId: pane.id, index, ...(neighbour ? { beside: neighbour } : {}) };
}

function neighbourOf(node: WorkspaceNode, paneId: string): TabPlace["beside"] {
  if (node.type === "tabset") return undefined;
  const index = node.children.findIndex(({ id }) => id === paneId);
  const pane = node.children[index];
  if (pane === undefined) {
    for (const child of node.children) {
      const found = neighbourOf(child, paneId);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  const isFirst = index === 0;
  const sibling = node.children[isFirst ? 1 : index - 1];
  const beside = sibling && tabsetsOf(sibling)[0];
  if (sibling === undefined || beside === undefined) return undefined;
  const [own, other] = [pane.size, sibling.size].map((size) =>
    typeof size === "number" ? size : 50,
  ) as [number, number];
  const isRow = node.orientation === "horizontal";
  return {
    paneId: beside.id,
    edge: isFirst ? (isRow ? "left" : "top") : isRow ? "right" : "bottom",
    share: own / (own + other),
  };
}

/** Puts an open tab back where a tab was. Where that pane and the one beside it are gone, it stays. */
export function placeTabAt(
  layout: WorkspaceLayout,
  tabId: string,
  { paneId, index, beside }: TabPlace,
): WorkspaceLayout | undefined {
  const tab = findTab(layout, tabId);
  if (tab === undefined) return undefined;
  const thread = threadOfTab(tab);
  if (paneTakesTabsOf(layout, paneId, thread)) return placeTabs(layout, [tabId], paneId, index);
  if (beside === undefined) return undefined;
  const next = splitTabs(layout, [tabId], beside.paneId, beside.edge);
  const area = next && chatAreaOf(next);
  if (next === undefined || area === undefined) return next;
  const added = paneOfTab(next, tabId);
  const find = (node: WorkspaceNode): WorkspaceLayout | undefined => {
    if (node.type === "tabset") return undefined;
    const at = node.children.findIndex(({ id }) => id === added);
    if (at !== -1) {
      const isFirst = comesFirst(beside.edge);
      return moveDivider(
        next,
        node.id,
        isFirst ? at : at - 1,
        isFirst ? beside.share : 1 - beside.share,
      );
    }
    for (const child of node.children) {
      const found = find(child);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return find(next.root) ?? next;
}

/**
 * Every tab beside the chats in the panel, for a window that has no room for more than the chats. The
 * tabs of a chat in another window stay in their panes, since the panel does not show them.
 */
export function collapseTabPanes(layout: WorkspaceLayout): WorkspaceLayout {
  const chats = new Set(chatPanes(layout).map(({ tab }) => tab?.id));
  const panes = new Set(
    tabsetsOf(layout.root).flatMap(({ id, tabs }) =>
      !isHomePaneId(id) && tabs.some((tab) => !isChatTab(tab) && chats.has(ownerOf(tab)))
        ? [id]
        : [],
    ),
  );
  if (panes.size === 0) return layout;
  const moved = tabsetsOf(layout.root).flatMap(({ id, tabs }) =>
    panes.has(id) ? tabs.filter((tab) => !isChatTab(tab)) : [],
  );
  return tidyLayout({
    ...layout,
    root: mapTabsets(layout.root, (tabset) =>
      panes.has(tabset.id)
        ? { ...tabset, tabs: tabset.tabs.filter(isChatTab) }
        : tabset.id === WORKSPACE_PANES.panel
          ? { ...tabset, tabs: [...tabset.tabs, ...moved] }
          : tabset,
    ),
  });
}
