import {
  EnvironmentId,
  ForwardCompatibleArray,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ChatFileAttachment } from "@t3tools/contracts/chatAttachment";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * How a window arranges its tabs. The shape is version 1 of react-resizable-panels' `WorkspaceModel`,
 * so every client reads the layout web's `Workspace` draws. A `WorkspaceModel` is a `WorkspaceLayout`;
 * the other way, pass it through the library's `normalizeWorkspaceModel`, whose arrays are mutable.
 * A decoded layout is plain JSON and can be saved without encoding.
 */

const optionalString = Schema.optional(Schema.String);
const optionalBoolean = Schema.optional(Schema.Boolean);

/** A part of a thread shown beside its chat. The fields name what is shown, not requests to it. */
export const WorkspaceSurface = Schema.Union([
  Schema.Struct({ kind: Schema.Literals(["diff", "pull-requests", "subagents"]) }),
  Schema.Struct({ kind: Schema.Literal("files"), folderTrail: optionalString }),
  Schema.Struct({
    kind: Schema.Literal("file"),
    relativePath: Schema.String,
    /** Set when the tab shows a file attached to a message instead of one in the workspace. */
    attachment: Schema.optional(Schema.toType(ChatFileAttachment)),
    /** A preview tab is replaced by the next file opened. */
    tabMode: Schema.optional(Schema.Literal("preview")),
    folderTrail: optionalString,
  }),
  /** Without a `tabId`, a browser tab that has not opened a page yet. */
  Schema.Struct({ kind: Schema.Literal("preview"), tabId: optionalString }),
  Schema.Struct({
    kind: Schema.Literal("device"),
    /** Unset until a device is chosen. */
    target: Schema.optional(
      Schema.Struct({
        hostId: Schema.String,
        deviceId: Schema.String,
        platform: Schema.Literals(["ios", "android"]),
        name: Schema.String,
      }),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("terminal"), terminalId: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("pull-request"),
    /** Unset for the thread's own environment. */
    environmentId: Schema.optional(EnvironmentId),
    projectId: ProjectId,
    host: optionalString,
    repository: Schema.String,
    number: Schema.Int,
    url: optionalString,
    detailTab: Schema.optional(
      Schema.Literals(["summary", "guide", "timeline", "code", "artifacts"]),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("issue"),
    /** Unset for the thread's own environment. */
    environmentId: Schema.optional(EnvironmentId),
    projectId: ProjectId,
    tracker: Schema.String,
    host: optionalString,
    scope: Schema.String,
    key: Schema.String,
    url: optionalString,
  }),
  /** A side chat or subagent in the thread's environment. */
  Schema.Struct({ kind: Schema.Literal("thread"), threadId: ThreadId }),
  /** A linked environment's thread, read through `viaEnvironmentId`. */
  Schema.Struct({
    kind: Schema.Literal("linked-thread"),
    viaEnvironmentId: EnvironmentId,
    environmentId: EnvironmentId,
    threadId: ThreadId,
    label: Schema.String,
    title: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("workflow-run"),
    environmentId: EnvironmentId,
    runId: RunId,
    title: Schema.String,
  }),
]);
export type WorkspaceSurface = typeof WorkspaceSurface.Type;

/** What a tab shows: a thread's chat, or with `surface` a part of that thread. */
export const WorkspaceTabData = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  surface: Schema.optional(WorkspaceSurface),
  /**
   * A chat tab the user kept open. Opening another thread in the pane replaces a chat tab that is not kept, as a preview, so tabs pile up only when the user asks for them.
   */
  kept: Schema.optional(Schema.Literal(true)),
});
export type WorkspaceTabData = typeof WorkspaceTabData.Type;

const WorkspaceTab = Schema.Struct({
  id: Schema.String,
  title: optionalString,
  data: WorkspaceTabData,
  disableClose: optionalBoolean,
  disableDrag: optionalBoolean,
});
export type WorkspaceTab = typeof WorkspaceTab.Type;

/** A number is a percentage of the parent split; a string can name another unit. */
const Size = Schema.Union([Schema.Finite, Schema.String]);

const tabsetFields = {
  type: Schema.Literal("tabset"),
  id: Schema.String,
  minWidth: optionalString,
  minHeight: optionalString,
  maxWidth: optionalString,
  maxHeight: optionalString,
  snapWidths: Schema.optional(Schema.Array(Size)),
  snapHeights: Schema.optional(Schema.Array(Size)),
  tabPlacement: Schema.optional(Schema.Literals(["bottom", "left", "right", "top"])),
  keepWhenEmpty: optionalBoolean,
  collapsed: optionalBoolean,
  disableDrag: optionalBoolean,
  selectedId: optionalString,
  recentTabIds: Schema.optional(Schema.Array(Schema.String)),
  // One tab this build cannot read, such as a kind a later build added, must not cost the layout.
  tabs: ForwardCompatibleArray(WorkspaceTab),
};

const WorkspaceTabset = Schema.Struct({
  ...tabsetFields,
  size: Schema.optional(Size),
  collapsible: optionalBoolean,
});
export type WorkspaceTabset = typeof WorkspaceTabset.Type;

const WorkspaceFloatingTabset = Schema.Struct({
  ...tabsetFields,
  x: Schema.Finite,
  y: Schema.Finite,
  width: Schema.Finite,
  height: Schema.Finite,
});
export type WorkspaceFloatingTabset = typeof WorkspaceFloatingTabset.Type;

export interface WorkspaceSplit {
  readonly type: "split";
  readonly id: string;
  /** Children are side by side when horizontal, stacked when vertical. */
  readonly orientation: "horizontal" | "vertical";
  readonly size?: number | string | undefined;
  readonly children: ReadonlyArray<WorkspaceNode>;
}
export type WorkspaceNode = WorkspaceSplit | WorkspaceTabset;

const WorkspaceNodeRef = Schema.suspend((): Schema.Codec<WorkspaceNode, unknown> => WorkspaceNode);
const WorkspaceNode = Schema.Union([
  WorkspaceTabset,
  Schema.Struct({
    type: Schema.Literal("split"),
    id: Schema.String,
    orientation: Schema.Literals(["horizontal", "vertical"]),
    size: Schema.optional(Size),
    children: Schema.Array(WorkspaceNodeRef),
  }),
]);

export const WorkspaceLayout = Schema.Struct({
  version: Schema.Literal(1),
  root: WorkspaceNode,
  /** Tabsets above the layout, the last one on top. */
  floating: Schema.optional(Schema.Array(WorkspaceFloatingTabset)),
  maximizedTabsetId: optionalString,
});
export type WorkspaceLayout = typeof WorkspaceLayout.Type;

const decodeLayout = Schema.decodeUnknownOption(WorkspaceLayout);

/**
 * Reads a saved layout. Tabs this build cannot read are dropped, and the panes they leave empty close
 * as they do when the user closes their last tab. None when the value is not a version 1 layout.
 */
export function decodeWorkspaceLayout(value: unknown): Option.Option<WorkspaceLayout> {
  return Option.map(decodeLayout(value), tidyLayout);
}

/** The repairs the web `Workspace` makes when it loads a model, so all clients agree on the result. */
export function tidyLayout(layout: WorkspaceLayout): WorkspaceLayout {
  const kept = tidyNode(layout.root, true) ?? {
    type: "tabset" as const,
    id: layout.root.id,
    tabs: [],
  };
  const root = kept.type === "tabset" ? { ...kept, collapsed: undefined } : kept;
  const floating = (layout.floating ?? []).flatMap((tabset) => {
    const next = tidySelection(tabset);
    return next.tabs.length > 0 || next.keepWhenEmpty ? [next] : [];
  });
  return {
    version: 1,
    root,
    floating: floating.length > 0 ? floating : undefined,
    maximizedTabsetId:
      root.type === "split" && tabsetsOf(root).some(({ id }) => id === layout.maximizedTabsetId)
        ? layout.maximizedTabsetId
        : undefined,
  };
}

function tidySelection<Tabset extends WorkspaceTabset | WorkspaceFloatingTabset>(
  tabset: Tabset,
): Tabset {
  const ids = new Set(tabset.tabs.map(({ id }) => id));
  const recentTabIds = [...new Set(tabset.recentTabIds)].filter((id) => ids.has(id));
  return {
    ...tabset,
    selectedId:
      tabset.selectedId !== undefined && ids.has(tabset.selectedId)
        ? tabset.selectedId
        : tabset.tabs[0]?.id,
    recentTabIds: recentTabIds.length > 0 ? recentTabIds : undefined,
  };
}

const isCollapsed = (node: WorkspaceNode) => node.type === "tabset" && node.collapsed === true;

/**
 * Each chat's tabs in a chat pane follow its own tab, so the strip shows them as one group and moving a chat moves the group. The order of the chats, and of the tabs within a group, is kept.
 */
function groupChats(tabs: ReadonlyArray<WorkspaceTab>): ReadonlyArray<WorkspaceTab> {
  const chats = new Set(tabs.flatMap((tab) => (isChatTab(tab) ? [tab.id] : [])));
  if (chats.size === 0) return tabs;
  const grouped = tabs.flatMap((tab) =>
    isChatTab(tab)
      ? [tab, ...tabs.filter((other) => !isChatTab(other) && ownerOf(other) === tab.id)]
      : [],
  );
  const orphans = tabs.filter((tab) => !isChatTab(tab) && !chats.has(ownerOf(tab)));
  const next = [...grouped, ...orphans];
  return next.every((tab, index) => tab === tabs[index]) ? tabs : next;
}

function tidyNode(node: WorkspaceNode, isRoot: boolean): WorkspaceNode | null {
  if (node.type === "tabset") {
    if (node.tabs.length === 0 && !isRoot && !node.keepWhenEmpty) return null;
    const tabs = isChatPaneId(node.id) ? groupChats(node.tabs) : node.tabs;
    return {
      ...tidySelection({ ...node, tabs }),
      collapsed: node.collapsible ? node.collapsed : undefined,
    };
  }
  let children = node.children.flatMap((child): ReadonlyArray<WorkspaceNode> => {
    const next = tidyNode(child, false);
    if (next === null) return [];
    if (next.type === "tabset" || next.orientation !== node.orientation) return [next];
    // A split left with one child gives way to it, which can put a split inside one of its own kind.
    return next.children.map((grandchild) => ({
      ...grandchild,
      size:
        typeof grandchild.size === "number" && typeof next.size === "number"
          ? (grandchild.size * next.size) / 100
          : undefined,
    }));
  });
  const [only] = children;
  if (only === undefined) return null;
  if (children.length === 1) return { ...only, size: node.size };
  // Collapsed panes show only their tabs, so one has to stay open to fill the split.
  if (children.every(isCollapsed)) {
    children = children.map((child, index) =>
      child.type === "tabset" && index === children.length - 1
        ? { ...child, collapsed: undefined }
        : child,
    );
  }
  return { ...node, children: fillSplit(children) };
}

/** Shares out the space of closed panes. A collapsed pane keeps the size it opens to. */
function fillSplit(children: ReadonlyArray<WorkspaceNode>): ReadonlyArray<WorkspaceNode> {
  let total = 0;
  for (const child of children) {
    if (isCollapsed(child)) continue;
    if (typeof child.size !== "number") return children;
    total += child.size;
  }
  if (total <= 0) return children;
  return children.map((child) =>
    typeof child.size === "number" && !isCollapsed(child)
      ? { ...child, size: (child.size / total) * 100 }
      : child,
  );
}

export function tabsetsOf(node: WorkspaceNode): ReadonlyArray<WorkspaceTabset> {
  return node.type === "tabset" ? [node] : node.children.flatMap(tabsetsOf);
}

/**
 * The panes every window starts with: a thread's chat, its panel and its terminal drawer. A window
 * that is split has more chat panes, and may have closed the first one. The panel and the drawer are
 * the focused chat's.
 */
export const WORKSPACE_PANES = { chat: "chat", panel: "panel", terminal: "terminal" } as const;

/** Whether a pane shows a chat. The ones a split adds are numbered. */
export const isChatPaneId = (id: string): boolean =>
  id === WORKSPACE_PANES.chat || id.startsWith(`${WORKSPACE_PANES.chat}:`);

/** What the ids of the panes that hold only a chat's other tabs start with. */
export const TAB_PANE = "tabs";

/** Whether a pane is the window's panel or its terminal drawer. */
export const isHomePaneId = (id: string): boolean =>
  id === WORKSPACE_PANES.panel || id === WORKSPACE_PANES.terminal;

/** Whether a pane holds only tabs of a chat, which can be in another window. */
export const isTabPaneId = (id: string): boolean => !isChatPaneId(id) && !isHomePaneId(id);

/** A thread, in its environment. */
export type WorkspaceThread = Pick<WorkspaceTabData, "environmentId" | "threadId">;

/** What a thread has open in its panel or terminal drawer. */
export interface ShownPane {
  /** In the order their tabs show. */
  readonly surfaces: ReadonlyArray<WorkspaceSurface>;
  /** Undefined when nothing is selected, such as in an empty panel. */
  readonly selected: WorkspaceSurface | undefined;
  readonly open: boolean;
  /** An open pane that covers the others. */
  readonly maximized?: boolean;
}

export interface ShownPage {
  /** Undefined on a page that is not a thread's, which has no tabs. */
  readonly thread: WorkspaceThread | undefined;
  /** The tabs that open in the panel. The user may have moved some to other panes. */
  readonly panel: ShownPane;
  /** As `panel`, for the tabs that open in the terminal drawer. */
  readonly terminal: ShownPane;
  /**
   * Reads where the thread's tabs were when it was last on screen, as `threadArrangement` gives it.
   * Asked for only when none of them is in the layout.
   */
  readonly arrangement?: (() => WorkspaceLayout | undefined) | undefined;
}

/** A pane that is closed and has no tabs. */
export const CLOSED_PANE: ShownPane = { surfaces: [], selected: undefined, open: false };

/** The page of a window that has no chat, such as an extra window with only a thread's diff. */
export const NO_THREAD_PAGE: ShownPage = {
  thread: undefined,
  panel: CLOSED_PANE,
  terminal: CLOSED_PANE,
};

// A pane without tabs stays, so that opening it never moves the chat to another place in the tree.
const homePane = (id: string): WorkspaceTabset => ({
  type: "tabset",
  id,
  tabs: [],
  keepWhenEmpty: true,
});

/** The split of the chats above the drawer. */
export const CHAT_COLUMN = "chat-column";

/** The chat above the terminal drawer, and the panel beside both, without any tab. */
export const ONE_PAGE_LAYOUT: WorkspaceLayout = {
  version: 1,
  root: {
    type: "split",
    id: "window",
    orientation: "horizontal",
    children: [
      {
        type: "split",
        id: CHAT_COLUMN,
        orientation: "vertical",
        children: [
          homePane(WORKSPACE_PANES.chat),
          { ...homePane(WORKSPACE_PANES.terminal), collapsible: true },
        ],
      },
      { ...homePane(WORKSPACE_PANES.panel), collapsible: true },
    ],
  },
};

/** Every pane, floating ones last. */
export function workspaceTabsets(
  layout: WorkspaceLayout,
): ReadonlyArray<WorkspaceTabset | WorkspaceFloatingTabset> {
  return [...tabsetsOf(layout.root), ...(layout.floating ?? [])];
}

/** Every window has one column of its chats and panes of tabs above the drawer, and a panel. */
const isComplete = (layout: WorkspaceLayout): boolean =>
  chatAreaOf(layout) !== undefined &&
  tabsetsOf(layout.root).some(({ id }) => id === WORKSPACE_PANES.panel);

/** The layout with a pane for a chat, which a window that only has other threads' tabs lacks. */
const withChatPane = (layout: WorkspaceLayout): WorkspaceLayout => {
  const area = chatAreaOf(layout);
  if (area === undefined || tabsetsOf(area).some(({ id }) => isChatPaneId(id))) return layout;
  return withChatArea(
    layout,
    besideNode(area, area.id, "left", homePane(WORKSPACE_PANES.chat), freeId(layout, "split")),
  );
};

/** What a page has open in one of the two places tabs open in. */
interface OpenTab {
  readonly tab: WorkspaceTab;
  readonly home: typeof WORKSPACE_PANES.panel | typeof WORKSPACE_PANES.terminal;
  readonly index: number;
}

/** What the store of a page says: its tabs, and which one it used last, of each place they open in. */
interface OpenPage {
  readonly tabs: ReadonlyMap<string, OpenTab>;
  readonly lastUsed: ReadonlyArray<string>;
}

export const threadOf = ({ environmentId, threadId }: WorkspaceTabData): WorkspaceThread => ({
  environmentId,
  threadId,
});

/** Names the chat a tab belongs to, which is not the thread that a side chat's tab shows. */
export const ownerOf = ({ data }: Pick<WorkspaceTab, "data">): string =>
  workspaceTabId(threadOf(data));

export const isChatTab = ({ data }: Pick<WorkspaceTab, "data">): boolean =>
  data.surface === undefined;

/** The tabs of one chat in a pane, without the chat itself. */
export const threadTabs = (
  { tabs }: Pick<WorkspaceTabset, "tabs">,
  thread: WorkspaceThread,
): ReadonlyArray<WorkspaceTab> => {
  const owner = workspaceTabId(thread);
  return tabs.filter((tab) => !isChatTab(tab) && ownerOf(tab) === owner);
};

/**
 * The tab a pane shows while the user is in a chat. The panel and the drawer hold the tabs of every
 * chat on screen, and show the ones of the chat the user is in.
 */
export function shownTabId(
  { tabs, selectedId, recentTabIds }: Pick<WorkspaceTabset, "tabs" | "selectedId" | "recentTabIds">,
  thread: WorkspaceThread,
): string | undefined {
  const owner = workspaceTabId(thread);
  const ids = new Set(tabs.flatMap((tab) => (ownerOf(tab) === owner ? [tab.id] : [])));
  return [selectedId, ...(recentTabIds ?? []), ...ids].find(
    (id) => id !== undefined && ids.has(id),
  );
}

function openPage({ thread, panel, terminal }: ShownPage, taken: Set<string>): OpenPage {
  const tabs = new Map<string, OpenTab>();
  if (thread === undefined) return { tabs, lastUsed: [] };
  const tabOf = (surface: WorkspaceSurface): WorkspaceTab => {
    const data: WorkspaceTabData = { ...threadOf(thread), surface };
    return { id: workspaceTabId(data), data };
  };
  for (const [home, { surfaces }] of [
    [WORKSPACE_PANES.panel, panel],
    [WORKSPACE_PANES.terminal, terminal],
  ] as const) {
    surfaces.forEach((surface, index) => {
      const tab = tabOf(surface);
      // The same content twice is one tab, in the pane that lists it first.
      if (taken.has(tab.id)) return;
      taken.add(tab.id);
      tabs.set(tab.id, { tab, home, index });
    });
  }
  const lastUsed = [panel.selected, terminal.selected].flatMap((surface) => {
    const id = surface && tabOf(surface).id;
    return id !== undefined && tabs.has(id) ? [id] : [];
  });
  return { tabs, lastUsed };
}

/** Tabs of which one gives its place to the next: the file that is previewed, a new browser. */
export const replaces = (next: WorkspaceTab, last: WorkspaceTab): boolean => {
  const group = ({ data: { surface } }: WorkspaceTab) =>
    surface?.kind === "file" ? "files" : surface?.kind;
  const kind = group(next);
  return kind === group(last) && (kind === "files" || kind === "preview" || kind === "device");
};

/** Where each open tab of a page goes, by the last layout. A new one goes to its home. */
function placeOpenTabs(
  page: OpenPage,
  owner: string,
  tabsets: ReadonlyArray<WorkspaceTabset | WorkspaceFloatingTabset>,
): ReadonlyMap<string, ReadonlyArray<WorkspaceTab>> {
  const placed = new Map<string, WorkspaceTab[]>();
  const added = new Map(page.tabs);
  for (const { id, tabs } of tabsets) {
    for (const tab of tabs) {
      if (!isChatTab(tab) && ownerOf(tab) === owner) added.delete(tab.id);
    }
    placed.set(id, []);
  }
  const closed = tabsets.flatMap(({ tabs }) =>
    tabs.filter((tab) => !isChatTab(tab) && ownerOf(tab) === owner && !page.tabs.has(tab.id)),
  );
  const replacement = (last: WorkspaceTab): OpenTab | undefined => {
    const nexts = [...added.values()].filter(({ tab }) => replaces(tab, last));
    const isOnlyOne =
      nexts.length === 1 && closed.filter((tab) => replaces(tab, last)).length === 1;
    return isOnlyOne ? nexts[0] : undefined;
  };
  for (const { id, tabs } of tabsets) {
    for (const tab of tabs) {
      if (isChatTab(tab) || ownerOf(tab) !== owner) continue;
      const open = page.tabs.get(tab.id) ?? replacement(tab);
      if (open === undefined) continue;
      added.delete(open.tab.id);
      placed.get(id)?.push(open.tab);
    }
  }
  const places = new Map([...placed].flatMap(([id, tabs]) => tabs.map((tab) => [tab.id, id])));
  for (const { tab, home, index } of added.values()) {
    const siblings = [...page.tabs.values()].filter((other) => other.home === home);
    const before = siblings.findLast((other) => other.index < index)?.tab.id;
    const isInserted = siblings.some((other) => other.index > index && places.has(other.tab.id));
    const beforeIn = before === undefined || !isInserted ? undefined : places.get(before);
    const tabs = placed.get(beforeIn ?? home) ?? [];
    tabs.splice(
      beforeIn === undefined
        ? isInserted && before === undefined
          ? 0
          : tabs.length
        : tabs.findIndex(({ id }) => id === before) + 1,
      0,
      tab,
    );
  }
  return placed;
}

/** Which of a chat's tabs a pane shows. */
function selectTabOf(
  page: OpenPage,
  thread: WorkspaceThread,
  last: WorkspaceTabset | WorkspaceFloatingTabset,
  tabs: ReadonlyArray<WorkspaceTab>,
): string | undefined {
  const ids = tabs.map(({ id }) => id);
  const used = page.lastUsed.filter((id) => ids.includes(id));
  const [only] = used;
  const shown = shownTabId(last, thread);
  const homes = new Set(ids.map((id) => page.tabs.get(id)?.home));
  // One place these tabs open in says which it is. Tabs of both, or a chat, were mixed by the user,
  // and then it is what the user selected.
  if (only !== undefined && homes.size === 1) return only;
  const lastIds = threadTabs(last, thread).map(({ id }) => id);
  const added = used.find((id) => !lastIds.includes(id));
  if (added !== undefined) return added;
  if (shown !== undefined && ids.includes(shown)) return shown;
  return only ?? ids[Math.min(Math.max(lastIds.indexOf(shown ?? ""), 0), ids.length - 1)];
}

/**
 * The layout of a window whose focused chat is `page`. A thread with a tab is shown where it is, else
 * opens in the focused pane as a preview (`openChatIn`), its tabs where they last were. `others` are
 * the chats the other panes show, and `guests` the threads whose chat is not in this window, with only
 * their tabs that are. A closed panel or drawer collapses. Returns `layout` if unchanged.
 */
export function showPageInLayout(
  layout: WorkspaceLayout | undefined,
  page: ShownPage,
  focusedPaneId?: string,
  others: ReadonlyArray<ShownPage> = [],
  guests: ReadonlyArray<ShownPage> = [],
): WorkspaceLayout {
  const { thread, panel, terminal } = page;
  const complete = layout !== undefined && isComplete(layout) ? layout : ONE_PAGE_LAYOUT;
  const last = thread === undefined ? complete : withChatPane(complete);
  const lastChats = chatPanes(last);
  const pageTabId = thread && workspaceTabId(thread);
  const focused =
    lastChats.find(({ chats }) => chats.some(({ id }) => id === pageTabId)) ??
    lastChats.find(({ id }) => id === focusedPaneId) ??
    lastChats[0];
  const start =
    thread === undefined || focused === undefined || focused.tab?.id === pageTabId
      ? last
      : focused.chats.some(({ id }) => id === pageTabId)
        ? selectIn(last, focused.id, workspaceTabId(thread))
        : openChatIn(last, focused.id, thread);
  const base = [page, ...others].reduce(arrangeNewTabs, start);

  const chatIds = new Set<string>();
  const chats = chatPanes(base).flatMap(({ id, tab }) => {
    if (thread === undefined || tab === undefined || chatIds.has(tab.id)) return [];
    chatIds.add(tab.id);
    return [{ id, tab }];
  });
  const open = new Map<string, OpenPage>();
  // A chat waiting behind another is a tab too, which a side chat's tab must not show again.
  const taken = new Set([...chatIds, ...chatTabs(base).map(({ id }) => id)]);
  for (const shown of [page, ...others]) {
    const owner = shown.thread && workspaceTabId(shown.thread);
    if (owner === undefined || open.has(owner) || !chatIds.has(owner)) continue;
    open.set(owner, openPage(shown, taken));
  }
  const guestThreads = guests.flatMap((shown) => {
    const owner = shown.thread && workspaceTabId(shown.thread);
    if (shown.thread === undefined || owner === undefined || open.has(owner)) return [];
    if (chatIds.has(owner)) return [];
    open.set(owner, openPage(shown, taken));
    return [{ owner, thread: shown.thread }];
  });
  const lastTabsets = workspaceTabsets(base);
  const placed = new Map(
    [...open].map(([owner, shown]) => [owner, placeOpenTabs(shown, owner, lastTabsets)]),
  );

  const hasGuests = guestThreads.some(({ owner }) =>
    [...(placed.get(owner) ?? [])].some(([id, tabs]) => isTabPaneId(id) && tabs.length > 0),
  );
  const waiting = new Set<string>();
  const fill = <Tabset extends WorkspaceTabset | WorkspaceFloatingTabset>(
    tabset: Tabset,
  ): Tabset => {
    const chat = chats.find(({ id }) => id === tabset.id)?.tab;
    const ofChats = chats.flatMap(({ tab }) => {
      const shown = open.get(tab.id);
      const tabs =
        shown === undefined
          ? threadTabs(tabset, tab.data)
          : (placed.get(tab.id)?.get(tabset.id) ?? []);
      const all = tab === chat ? [tab, ...tabs] : tabs;
      return all.length === 0
        ? []
        : [
            {
              id: tab.id,
              tabs: all,
              selectedId:
                shown === undefined
                  ? shownTabId(tabset, tab.data)
                  : selectTabOf(shown, tab.data, tabset, all),
            },
          ];
    });
    if (isTabPaneId(tabset.id)) {
      for (const { owner, thread: guest } of guestThreads) {
        const shown = open.get(owner);
        const tabs = placed.get(owner)?.get(tabset.id) ?? [];
        if (shown === undefined || tabs.length === 0) continue;
        ofChats.push({ id: owner, tabs, selectedId: selectTabOf(shown, guest, tabset, tabs) });
      }
    }
    const pane = { [WORKSPACE_PANES.panel]: panel, [WORKSPACE_PANES.terminal]: terminal }[
      tabset.id
    ];
    const emptyChatPane =
      isChatPaneId(tabset.id) && chat === undefined
        ? // The first chat pane stays when it is empty, but not beside other chats or tabs.
          { keepWhenEmpty: tabset.id === focused?.id && !hasGuests ? true : undefined }
        : {};
    if (isChatPaneId(tabset.id) && thread !== undefined) {
      // The chat the pane shows has its tabs beside it. The others wait as their own tabs.
      const own = ofChats.find(({ id }) => id === chat?.id);
      const tabs = tabset.tabs.flatMap((tab) => {
        if (!isChatTab(tab)) return [];
        if (tab.id === chat?.id) return own?.tabs ?? [tab];
        if (chatIds.has(tab.id) || waiting.has(tab.id)) return [];
        waiting.add(tab.id);
        return [tab];
      });
      return {
        ...tabset,
        tabs,
        ...emptyChatPane,
        selectedId: own?.selectedId ?? chat?.id,
      };
    }
    const first = ofChats.find(({ id }) => id === pageTabId) ?? ofChats[0];
    return {
      ...tabset,
      tabs: ofChats.flatMap(({ tabs }) => tabs),
      ...emptyChatPane,
      selectedId: first?.selectedId,
      recentTabIds:
        ofChats.length > 1 ? ofChats.flatMap(({ selectedId }) => selectedId ?? []) : undefined,
      ...(pane ? { collapsed: pane.open ? undefined : true } : {}),
    };
  };
  const next = tidyLayout({
    version: 1,
    root: mapTabsets(base.root, fill),
    floating: base.floating?.map(fill),
    maximizedTabsetId:
      panel.open && panel.maximized
        ? WORKSPACE_PANES.panel
        : last.maximizedTabsetId === WORKSPACE_PANES.panel
          ? undefined
          : stillMaximized(last, base, focused, pageTabId),
  });
  return layout !== undefined && isSameWorkspaceLayout(next, layout) ? layout : next;
}

/** Another chat the user goes to takes over all the room, and a pane of tabs keeps it for its chat. */
function stillMaximized(
  last: WorkspaceLayout,
  base: WorkspaceLayout,
  focused: ChatPane | undefined,
  focusedTabId: string | undefined,
): string | undefined {
  const maximized = maximizedPane(last);
  if (maximized === undefined) return last.maximizedTabsetId;
  const pane = workspaceTabsets(base).find(({ id }) => id === maximized);
  const isOfChat = pane?.tabs.some((tab) => ownerOf(tab) === focusedTabId) === true;
  const chatStays = focused?.tab?.id === focusedTabId;
  const isGuest =
    isTabPaneId(maximized) &&
    chatPanes(base).every(({ tab }) => !pane?.tabs.some((own) => ownerOf(own) === tab?.id));
  return isOfChat || (chatStays && isGuest) ? maximized : focused?.id;
}

/** Puts the tabs of a chat that just came on screen where they last were. */
function arrangeNewTabs(
  layout: WorkspaceLayout,
  { thread, panel, terminal, arrangement }: ShownPage,
): WorkspaceLayout {
  if (thread === undefined || panel.surfaces.length + terminal.surfaces.length === 0) return layout;
  const isNew = workspaceTabsets(layout).every((tabset) => threadTabs(tabset, thread).length === 0);
  const arranged = isNew ? arrangement?.() : undefined;
  return arranged === undefined ? layout : arrangeThread(layout, thread, arranged);
}

/**
 * Opens a thread in a pane as a preview: in the place of the chat it shows if that is a preview too,
 * else of another preview chat in the pane, else in a new tab after the chat it shows. The tabs of
 * the chat it showed leave with it.
 */
function openChatIn(
  layout: WorkspaceLayout,
  paneId: string,
  thread: WorkspaceThread,
): WorkspaceLayout {
  const target = chatPanes(layout).find(({ id }) => id === paneId);
  const leaving = target?.tab;
  const replaced =
    leaving !== undefined && leaving.data.kept !== true
      ? leaving
      : target?.chats.find(({ data }) => data.kept !== true);
  const tab: WorkspaceTab = { id: workspaceTabId(thread), data: threadOf(thread) };
  const isLeaving = (shown: WorkspaceTab) =>
    leaving !== undefined && !isChatTab(shown) && ownerOf(shown) === leaving.id;
  const without = <Tabset extends WorkspaceTabset | WorkspaceFloatingTabset>(
    tabset: Tabset,
  ): Tabset => {
    if (tabset.id !== paneId) {
      return tabset.tabs.some(isLeaving)
        ? { ...tabset, tabs: tabset.tabs.filter((shown) => !isLeaving(shown)) }
        : tabset;
    }
    const kept = tabset.tabs.filter((shown) => !isLeaving(shown));
    const at = kept.findIndex(({ id }) => id === (replaced ?? leaving)?.id);
    const tabs =
      replaced !== undefined
        ? kept.map((shown) => (shown.id === replaced.id ? tab : shown))
        : [...kept.slice(0, at + 1), tab, ...kept.slice(at + 1)];
    return withSelected({ ...tabset, tabs }, tab.id);
  };
  return tidyLayout({
    ...layout,
    root: mapTabsets(layout.root, without),
    floating: layout.floating?.map(without),
  });
}

/**
 * Selects a tab. The panel, the drawer and the chat panes remember the tabs selected before: the
 * panel and the drawer what they showed for each chat, a chat pane the chats it showed.
 */
export function withSelected<
  Tabset extends Pick<WorkspaceTabset, "id" | "selectedId" | "recentTabIds">,
>(tabset: Tabset, tabId: string): Tabset {
  return {
    ...tabset,
    selectedId: tabId,
    recentTabIds:
      isHomePaneId(tabset.id) || isChatPaneId(tabset.id)
        ? [tabId, tabset.selectedId ?? "", ...(tabset.recentTabIds ?? [])]
        : undefined,
  };
}

/** Selects a tab of a pane. */
function selectIn(layout: WorkspaceLayout, paneId: string, tabId: string): WorkspaceLayout {
  const select = <Tabset extends WorkspaceTabset | WorkspaceFloatingTabset>(tabset: Tabset) =>
    tabset.id === paneId ? withSelected(tabset, tabId) : tabset;
  return tidyLayout({
    ...layout,
    root: mapTabsets(layout.root, select),
    floating: layout.floating?.map(select),
  });
}

const emptied = (tabset: WorkspaceTabset): WorkspaceTabset => ({
  ...tabset,
  tabs: [],
  keepWhenEmpty: undefined,
  selectedId: undefined,
});

/**
 * Where a chat's tabs are, as the layout of a window that shows only that chat. Undefined when they
 * are all where they open by themselves, which `page` says.
 */
export function threadArrangement(
  layout: WorkspaceLayout,
  page: ShownPage,
): WorkspaceLayout | undefined {
  const { thread } = page;
  const pane = thread && chatPaneOf(layout, thread);
  if (thread === undefined || pane === undefined) return undefined;
  const owner = workspaceTabId(thread);
  const alone = tidyLayout({
    version: 1,
    root: mapTabsets(layout.root, (tabset) => {
      if (isChatPaneId(tabset.id) && tabset.id !== pane.id) return emptied(tabset);
      const tabs = tabset.tabs.filter((tab) => ownerOf(tab) === owner);
      return {
        ...tabset,
        ...(tabset.id === pane.id ? { id: WORKSPACE_PANES.chat, keepWhenEmpty: true } : {}),
        // Whether they are open is the thread's own state.
        collapsed: undefined,
        tabs,
        selectedId: shownTabId(tabset, thread),
        recentTabIds: undefined,
      };
    }),
  });
  const whereTabsAre = (arranged: WorkspaceLayout) =>
    JSON.stringify(
      workspaceTabsets(arranged).map(({ id, tabs }) => [id, tabs.map((tab) => tab.id)]),
    );
  const untouched = showPageInLayout(undefined, { ...page, arrangement: undefined });
  return whereTabsAre(alone) === whereTabsAre(untouched) ? undefined : alone;
}

/** Puts a chat's tabs where an arrangement has them, around the pane its chat is in. */
function arrangeThread(
  layout: WorkspaceLayout,
  thread: WorkspaceThread,
  arrangement: WorkspaceLayout,
): WorkspaceLayout {
  const pane = chatPaneOf(layout, thread);
  const area = chatAreaOf(layout);
  const around = chatAreaOf(arrangement);
  if (pane === undefined || area === undefined || around === undefined) return layout;
  const used = nodeIds(layout.root);
  const rename = (node: WorkspaceNode): WorkspaceNode => {
    const id = isChatPaneId(node.id)
      ? pane.id
      : nextFreeId(used, node.type === "split" ? "split" : TAB_PANE);
    used.add(id);
    return node.type === "split"
      ? { ...node, id, children: node.children.map(rename) }
      : { ...node, id };
  };
  const renamed = rename(around);
  const chatTabId = workspaceTabId(thread);
  // The other chats of the pane keep their tabs there, with the chat's own group where its tab is.
  const own = mapTabsets(renamed, (tabset) => {
    const current = tabsetsOf(layout.root).find(({ id }) => id === pane.id);
    if (tabset.id !== pane.id || current === undefined) return tabset;
    const group = (chat: WorkspaceTab) =>
      tabset.tabs.flatMap((tab) =>
        ownerOf(tab) !== chatTabId ? [] : tab.id === chatTabId ? [chat] : [tab],
      );
    return {
      ...current,
      tabs: current.tabs.flatMap((tab) => (tab.id === chatTabId ? group(tab) : [tab])),
      selectedId: tabset.selectedId ?? current.selectedId,
      size: tabset.size,
    };
  });
  const replace = (node: WorkspaceNode): WorkspaceNode =>
    node.id === pane.id
      ? { ...own, size: node.size }
      : node.type === "split"
        ? { ...node, children: node.children.map(replace) }
        : node;
  const arranged =
    renamed.type === "tabset" && renamed.tabs.length < 2
      ? layout
      : withChatArea(layout, replace(area));
  const homes = new Map(tabsetsOf(arrangement.root).map((tabset) => [tabset.id, tabset]));
  return tidyLayout({
    ...arranged,
    root: mapTabsets(arranged.root, (tabset) => {
      const home = isHomePaneId(tabset.id) ? homes.get(tabset.id) : undefined;
      if (home === undefined || home.tabs.length === 0) return tabset;
      return {
        ...tabset,
        tabs: [...tabset.tabs, ...home.tabs],
        selectedId: tabset.selectedId ?? home.selectedId,
        recentTabIds: [...(tabset.recentTabIds ?? []), home.selectedId ?? ""],
      };
    }),
  });
}

export function mapTabsets(
  node: WorkspaceNode,
  change: (tabset: WorkspaceTabset) => WorkspaceTabset,
): WorkspaceNode {
  return node.type === "tabset"
    ? change(node)
    : { ...node, children: node.children.map((child) => mapTabsets(child, change)) };
}

// Splits with chats. The functions below take and return whole layouts, which every client draws.

export interface ChatPane {
  readonly id: string;
  /** The chat the pane shows. Undefined in a pane that has no chat, on a page that is not a thread's. */
  readonly tab: WorkspaceTab | undefined;
  /** Every chat that has a tab in the pane, in the order of their tabs. Only `tab` is drawn. */
  readonly chats: ReadonlyArray<WorkspaceTab>;
}

/**
 * The chat a pane shows: the one whose tab, or one of whose tabs, is selected. The others wait as tabs, and have none of their other tabs in the layout until they are shown again.
 */
function shownChatOf(
  tabset: Pick<WorkspaceTabset, "tabs" | "selectedId" | "recentTabIds">,
): WorkspaceTab | undefined {
  const chats = tabset.tabs.filter(isChatTab);
  const used = [tabset.selectedId, ...(tabset.recentTabIds ?? [])].flatMap((id) => {
    const tab = tabset.tabs.find((candidate) => candidate.id === id);
    return tab === undefined ? [] : [ownerOf(tab)];
  });
  return used.flatMap((owner) => chats.find(({ id }) => id === owner) ?? [])[0] ?? chats[0];
}

/** The chat panes in reading order, which is the order the keyboard and a switcher go through them. */
export function chatPanes(layout: WorkspaceLayout): ReadonlyArray<ChatPane> {
  return tabsetsOf(layout.root)
    .filter(({ id }) => isChatPaneId(id))
    .map((tabset) => ({
      id: tabset.id,
      tab: shownChatOf(tabset),
      chats: tabset.tabs.filter(isChatTab),
    }));
}

/** The pane that shows a thread's chat. */
export const chatPaneOf = (
  layout: WorkspaceLayout,
  thread: WorkspaceThread,
): ChatPane | undefined => {
  const tabId = workspaceTabId(thread);
  return chatPanes(layout).find(({ tab }) => tab?.id === tabId);
};

/** The pane that has a thread's chat as a tab, shown or waiting behind another chat's. */
export const paneWithChat = (
  layout: WorkspaceLayout,
  thread: WorkspaceThread,
): ChatPane | undefined => {
  const tabId = workspaceTabId(thread);
  return chatPanes(layout).find(({ chats }) => chats.some(({ id }) => id === tabId));
};

/** Every chat that has a tab in a window, in reading order, which a phone switches between. */
export const chatTabs = (layout: WorkspaceLayout): ReadonlyArray<WorkspaceTab> =>
  chatPanes(layout).flatMap(({ chats }) => chats);

/** Which chat pane of a window the user is in. */
export interface ChatFocus {
  readonly paneId: string;
  /**
   * The chat the window's link named when the user went to this pane. The link follows a moment
   * later, and until it does it does not say where the user is.
   */
  readonly leaving?: string | undefined;
}

/**
 * The focused pane and the chat in it, for a window whose link names `linked`. The link opens a
 * thread where it is shown, or else in the focused pane.
 */
export function resolveChatFocus(
  layout: WorkspaceLayout | undefined,
  focus: ChatFocus | undefined,
  linked: WorkspaceThread,
): { readonly paneId: string; readonly thread: WorkspaceThread } {
  const chats = layout === undefined || !isComplete(layout) ? [] : chatPanes(layout);
  const linkedTabId = workspaceTabId(linked);
  const focused = chats.find(({ id }) => id === focus?.paneId);
  if (focused?.tab !== undefined && focus?.leaving === linkedTabId) {
    return { paneId: focused.id, thread: threadOf(focused.tab.data) };
  }
  const pane =
    chats.find(({ chats: tabs }) => tabs.some(({ id }) => id === linkedTabId)) ??
    focused ??
    chats[0];
  return { paneId: pane?.id ?? WORKSPACE_PANES.chat, thread: linked };
}

/**
 * As `resolveChatFocus`, for a window without a link of its own, which an extra desktop window is.
 * Undefined where the window has no chat.
 */
export function resolveWindowFocus(
  layout: WorkspaceLayout | undefined,
  focus: Pick<ChatFocus, "paneId"> | undefined,
): { readonly paneId: string; readonly thread: WorkspaceThread } | undefined {
  const chats = layout === undefined || !isComplete(layout) ? [] : chatPanes(layout);
  const pane = chats.find(({ id, tab }) => id === focus?.paneId && tab !== undefined) ?? chats[0];
  return pane?.tab && { paneId: pane.id, thread: threadOf(pane.tab.data) };
}

/** A side of a pane, or of all chats. Left and right are sides of the screen. */
export type PaneEdge = "left" | "right" | "top" | "bottom";

export const axisOf = (edge: PaneEdge) =>
  edge === "left" || edge === "right" ? ("horizontal" as const) : ("vertical" as const);
export const comesFirst = (edge: PaneEdge) => edge === "left" || edge === "top";

/** The split that holds the chats above the drawer. */
function chatColumnOf(node: WorkspaceNode): WorkspaceSplit | undefined {
  if (node.type === "tabset") return undefined;
  const hasDrawer = node.children.some(({ id }) => id === WORKSPACE_PANES.terminal);
  if (hasDrawer) return node.children.length > 1 ? node : undefined;
  for (const child of node.children) {
    const found = chatColumnOf(child);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * All chats and the panes of their tabs as one tree, without the drawer, which shares a split with
 * panes that are stacked.
 */
export function chatAreaOf(layout: WorkspaceLayout): WorkspaceNode | undefined {
  const column = chatColumnOf(layout.root);
  const children = column?.children.filter(({ id }) => id !== WORKSPACE_PANES.terminal) ?? [];
  const [only] = children;
  if (only === undefined) return undefined;
  return children.length === 1
    ? { ...only, size: 100 }
    : { type: "split", id: "chats", orientation: "vertical", children: shares(children) };
}

export function withChatArea(layout: WorkspaceLayout, area: WorkspaceNode): WorkspaceLayout {
  const column = chatColumnOf(layout.root);
  const replace = (node: WorkspaceNode): WorkspaceNode =>
    node.type === "tabset"
      ? node
      : node === column
        ? {
            ...node,
            children: [
              // The drawer's height is its own, so its share means nothing.
              { ...area, size: 50 },
              ...node.children
                .filter(({ id }) => id === WORKSPACE_PANES.terminal)
                .map((drawer) => ({ ...drawer, size: 50 })),
            ],
          }
        : { ...node, children: node.children.map(replace) };
  return tidyLayout({ ...layout, root: replace(layout.root), maximizedTabsetId: undefined });
}

/** Every child's share of its split in percent. A layout that was never resized has none. */
function shares(children: ReadonlyArray<WorkspaceNode>): ReadonlyArray<WorkspaceNode> {
  const known = children.every(({ size }) => typeof size === "number");
  return fillSplit(
    known ? children : children.map((child) => ({ ...child, size: 100 / children.length })),
  );
}

function nodeIds(root: WorkspaceNode): Set<string> {
  const ids = new Set<string>();
  const visit = (node: WorkspaceNode) => {
    ids.add(node.id);
    if (node.type === "split") node.children.forEach(visit);
  };
  visit(root);
  return ids;
}

function nextFreeId(used: ReadonlySet<string>, prefix: string): string {
  for (let number = 2; ; number++) {
    const id = `${prefix}:${number}`;
    if (!used.has(id)) return id;
  }
}

/** An id no node of the tree has. It comes from the layout alone, so each client makes the same. */
export const freeId = (layout: WorkspaceLayout, prefix: string): string =>
  nextFreeId(nodeIds(layout.root), prefix);

export function besideNode(
  node: WorkspaceNode,
  targetId: string,
  edge: PaneEdge,
  added: WorkspaceNode,
  splitId: string,
): WorkspaceNode {
  if (node.id === targetId) {
    const [first, second] = comesFirst(edge) ? [added, node] : [node, added];
    return {
      type: "split",
      id: splitId,
      orientation: axisOf(edge),
      size: node.size,
      children: [
        { ...first, size: 50 },
        { ...second, size: 50 },
      ],
    };
  }
  if (node.type === "tabset") return node;
  const children = shares(node.children);
  // A third pane in a row nobody resized makes thirds. Halving the last one again and again would
  // soon leave it too narrow to use.
  const even =
    node.orientation === axisOf(edge) &&
    children.some(({ id }) => id === targetId) &&
    children.every(({ size }) => Math.abs(Number(size) - 100 / children.length) < 0.5);
  const share = 100 / (children.length + 1);
  // A split inside one of its own kind merges into it when the layout is tidied.
  return {
    ...node,
    children: children.map((child) =>
      besideNode(
        even ? { ...child, size: child.id === targetId ? share * 2 : share } : child,
        targetId,
        edge,
        added,
        splitId,
      ),
    ),
  };
}

/**
 * Shows a thread in a pane of its own at an edge of another pane, which gives it half its room, or
 * as much as each of the others where they all have the same. One that is open already moves there
 * with the tabs it has beside it, since a thread's chat is in one place: its whole pane, or out of a
 * pane it shares with other chats, which can be the target. Undefined where nothing would change.
 */
export function splitChatPane(
  layout: WorkspaceLayout,
  targetPaneId: string,
  edge: PaneEdge,
  thread: WorkspaceThread,
): { readonly layout: WorkspaceLayout; readonly paneId: string } | undefined {
  const open = paneWithChat(layout, thread);
  if (open !== undefined && open.chats.length === 1) {
    const moved = moveChatPane(layout, open.id, targetPaneId, edge);
    return moved && { layout: moved, paneId: open.id };
  }
  const taken = open === undefined ? undefined : takeChat(layout, thread);
  const left = taken?.layout ?? layout;
  const area = chatAreaOf(left);
  if (area === undefined || !tabsetsOf(area).some(({ id }) => id === targetPaneId)) {
    return undefined;
  }
  const tab = { id: workspaceTabId(thread), data: threadOf(thread) };
  const tabs = taken?.group ?? [tab];
  const pane: WorkspaceTabset = {
    type: "tabset",
    id: freeId(layout, WORKSPACE_PANES.chat),
    tabs,
    selectedId: taken?.selectedId ?? tab.id,
  };
  return {
    layout: withChatArea(left, besideNode(area, targetPaneId, edge, pane, freeId(layout, "split"))),
    paneId: pane.id,
  };
}

/**
 * Takes a chat's tab, and those beside it in its pane, out of a pane it shares with other chats. The
 * pane shows the chat it showed before, or the one beside, if it showed this one.
 */
function takeChat(
  layout: WorkspaceLayout,
  thread: WorkspaceThread,
):
  | {
      readonly layout: WorkspaceLayout;
      readonly group: ReadonlyArray<WorkspaceTab>;
      readonly selectedId: string | undefined;
      readonly paneId: string;
    }
  | undefined {
  const pane = paneWithChat(layout, thread);
  const tabset = pane && tabsetsOf(layout.root).find(({ id }) => id === pane.id);
  if (pane === undefined || tabset === undefined || pane.chats.length < 2) return undefined;
  const tabId = workspaceTabId(thread);
  const group = tabset.tabs.filter((tab) => ownerOf(tab) === tabId);
  const rest = tabset.tabs.filter((tab) => ownerOf(tab) !== tabId);
  const isShown = pane.tab?.id === tabId;
  const index = pane.chats.findIndex(({ id }) => id === tabId);
  const others = pane.chats.filter(({ id }) => id !== tabId);
  const next =
    (tabset.recentTabIds ?? []).flatMap((id) => others.find((chat) => chat.id === id) ?? [])[0] ??
    others[Math.max(index - 1, 0)];
  const take = (node: WorkspaceTabset): WorkspaceTabset =>
    node.id !== pane.id
      ? node
      : isShown && next !== undefined
        ? withSelected({ ...node, tabs: rest }, next.id)
        : { ...node, tabs: rest };
  return {
    layout: tidyLayout({ ...layout, root: mapTabsets(layout.root, take) }),
    group,
    selectedId:
      tabset.selectedId !== undefined && group.some(({ id }) => id === tabset.selectedId)
        ? tabset.selectedId
        : tabId,
    paneId: pane.id,
  };
}

/**
 * Keeps a thread's chat open as a tab of a chat pane, at an index among the chats there or else after
 * the chat the pane shows, and shows it. A thread that has a tab elsewhere moves here with the tabs
 * beside it, and a pane it leaves without a chat closes. In its own pane an index reorders it.
 * Undefined where nothing would change.
 */
export function openChatTab(
  layout: WorkspaceLayout,
  paneId: string,
  thread: WorkspaceThread,
  index?: number,
): WorkspaceLayout | undefined {
  const tabId = workspaceTabId(thread);
  const target = chatPanes(layout).find(({ id }) => id === paneId);
  if (target === undefined) return undefined;
  const from = paneWithChat(layout, thread);
  const fromTabset = from && tabsetsOf(layout.root).find(({ id }) => id === from.id);
  const group = (fromTabset?.tabs ?? [{ id: tabId, data: threadOf(thread) }]).flatMap((tab) =>
    ownerOf(tab) !== tabId
      ? []
      : tab.id === tabId
        ? [{ ...tab, data: { ...threadOf(tab.data), kept: true as const } }]
        : [tab],
  );
  const isHere = from?.id === paneId;
  const left =
    from === undefined || isHere
      ? layout
      : from.chats.length === 1
        ? withoutPane(layout, from.id)
        : takeChat(layout, thread)?.layout;
  const place = left && tabsetsOf(left.root).find(({ id }) => id === paneId);
  if (left === undefined || place === undefined) return undefined;
  const rest = place.tabs.filter((tab) => ownerOf(tab) !== tabId);
  const chats = rest.filter(isChatTab);
  const shownId = shownChatOf(place)?.id;
  const before =
    index === undefined
      ? isHere
        ? place.tabs.find(({ id }) => id === tabId)
        : chats[chats.findIndex(({ id }) => id === shownId) + 1]
      : chats[Math.max(index, 0)];
  const keepsPlace = isHere && index === undefined;
  const at = keepsPlace
    ? place.tabs.findIndex(({ id }) => id === tabId)
    : before === undefined
      ? rest.length
      : rest.findIndex(({ id }) => id === before.id);
  const tabs = keepsPlace
    ? place.tabs.flatMap((tab) => (tab.id === tabId ? group.slice(0, 1) : [tab]))
    : [...rest.slice(0, at), ...group, ...rest.slice(at)];
  const selectedId =
    fromTabset?.selectedId !== undefined && group.some(({ id }) => id === fromTabset.selectedId)
      ? fromTabset.selectedId
      : tabId;
  const put = (tabset: WorkspaceTabset): WorkspaceTabset =>
    tabset.id === paneId ? withSelected({ ...tabset, tabs }, selectedId) : tabset;
  const next = tidyLayout({ ...left, root: mapTabsets(left.root, put) });
  return isSameWorkspaceLayout(next, layout) ? undefined : next;
}

/** Where a chat's tab is, to open it there again after it closed. */
export interface ChatTabPlace {
  readonly paneId: string;
  /** Among the chats of the pane. */
  readonly index: number;
}

export function chatTabPlace(
  layout: WorkspaceLayout,
  thread: WorkspaceThread,
): ChatTabPlace | undefined {
  const pane = paneWithChat(layout, thread);
  const tabId = workspaceTabId(thread);
  return pane && { paneId: pane.id, index: pane.chats.findIndex(({ id }) => id === tabId) };
}

/**
 * Closes a thread's chat tab and every tab of the chat, and says which pane the user is in then if
 * they were in that chat: the same one where it had other chats, which shows the one shown before or
 * the one beside, else the pane that takes its room. The last chat of a window stays. The thread
 * itself runs on.
 */
export function closeChatTab(
  layout: WorkspaceLayout,
  thread: WorkspaceThread,
): { readonly layout: WorkspaceLayout; readonly nextPaneId: string } | undefined {
  const pane = paneWithChat(layout, thread);
  if (pane === undefined) return undefined;
  if (pane.chats.length === 1) return closeChatPane(layout, pane.id);
  const taken = takeChat(layout, thread);
  if (taken === undefined) return undefined;
  const tabId = workspaceTabId(thread);
  const without = <Tabset extends WorkspaceTabset | WorkspaceFloatingTabset>(
    tabset: Tabset,
  ): Tabset => ({ ...tabset, tabs: tabset.tabs.filter((tab) => ownerOf(tab) !== tabId) });
  return {
    layout: tidyLayout({
      ...taken.layout,
      root: mapTabsets(taken.layout.root, without),
      floating: taken.layout.floating?.map(without),
    }),
    nextPaneId: pane.id,
  };
}

/** Keeps a chat tab that was opened as a preview. Undefined where it is kept or not open. */
export function keepChatTab(
  layout: WorkspaceLayout,
  thread: WorkspaceThread,
): WorkspaceLayout | undefined {
  const tabId = workspaceTabId(thread);
  const pane = paneWithChat(layout, thread);
  const tab = pane?.chats.find(({ id }) => id === tabId);
  if (tab === undefined || tab.data.kept === true) return undefined;
  return tidyLayout({
    ...layout,
    root: mapTabsets(layout.root, (tabset) =>
      tabset.id !== pane?.id
        ? tabset
        : {
            ...tabset,
            tabs: tabset.tabs.map((other) =>
              other.id === tabId ? { ...other, data: { ...other.data, kept: true } } : other,
            ),
          },
    ),
  });
}

/** The chat a step away among the chats of a pane, around the ends. Undefined for the only one. */
export function nextChatTab(
  layout: WorkspaceLayout,
  paneId: string,
  step: 1 | -1,
): WorkspaceThread | undefined {
  const pane = chatPanes(layout).find(({ id }) => id === paneId);
  if (pane === undefined || pane.chats.length < 2) return undefined;
  const index = pane.chats.findIndex(({ id }) => id === pane.tab?.id);
  const next = pane.chats[(index + step + pane.chats.length) % pane.chats.length];
  return next && threadOf(next.data);
}

/** Moves a chat's tab past the next or previous chat of its pane. Undefined at the end. */
export function stepChatTabInPane(
  layout: WorkspaceLayout,
  thread: WorkspaceThread,
  step: 1 | -1,
): WorkspaceLayout | undefined {
  const place = chatTabPlace(layout, thread);
  const pane = place && chatPanes(layout).find(({ id }) => id === place.paneId);
  if (place === undefined || pane === undefined) return undefined;
  const index = place.index + step;
  return index < 0 || index >= pane.chats.length
    ? undefined
    : openChatTab(layout, place.paneId, thread, index);
}

/**
 * Moves a chat one step towards an edge, as the arrow of a keyboard would: its tab into the chat
 * pane there, else out of a pane it shares into one of its own, else its whole pane along the edge.
 */
export function stepChatTab(
  layout: WorkspaceLayout,
  thread: WorkspaceThread,
  edge: PaneEdge,
): WorkspaceLayout | undefined {
  const from = paneWithChat(layout, thread);
  if (from === undefined) return undefined;
  const beside = chatPaneAt(layout, from.id, edge);
  if (beside !== undefined) return openChatTab(layout, beside, thread);
  if (from.chats.length > 1) return splitChatPane(layout, from.id, edge, thread)?.layout;
  return stepChatPane(layout, from.id, edge);
}

/** Moves a chat's pane, with all its chats, to an edge of another. Undefined where nothing would change. */
export function moveChatPane(
  layout: WorkspaceLayout,
  paneId: string,
  targetPaneId: string,
  edge: PaneEdge,
): WorkspaceLayout | undefined {
  const pane = tabsetsOf(layout.root).find(({ id }) => id === paneId);
  if (pane === undefined || paneId === targetPaneId) return undefined;
  const without = chatAreaOf(withoutPane(layout, paneId));
  if (without === undefined) return undefined;
  const next = withChatArea(
    layout,
    besideNode(without, targetPaneId, edge, pane, freeId(layout, "split")),
  );
  return hasSameArrangement(next, layout) ? undefined : next;
}

/**
 * Moves a chat's pane one step towards an edge, as dragging it there would: past the pane on that
 * side, or else along that whole edge. Undefined where it is as far as it goes.
 */
export function stepChatPane(
  layout: WorkspaceLayout,
  paneId: string,
  edge: PaneEdge,
): WorkspaceLayout | undefined {
  const beside = paneAt(layout, paneId, edge);
  if (beside !== undefined) return moveChatPane(layout, paneId, beside, edge);
  const pane = tabsetsOf(layout.root).find(({ id }) => id === paneId);
  const without = chatAreaOf(withoutPane(layout, paneId));
  const area = chatAreaOf(layout);
  if (pane === undefined || without === undefined || area?.type !== "split") return undefined;
  const next = withChatArea(
    layout,
    besideNode(without, without.id, edge, pane, freeId(layout, "split")),
  );
  return hasSameArrangement(next, layout) ? undefined : next;
}

/** The chat pane next to one on a side, or undefined where there is none. */
export const chatPaneAt = (
  layout: WorkspaceLayout,
  paneId: string,
  edge: PaneEdge,
): string | undefined => paneAt(layout, paneId, edge, isChatPaneId);

/** The pane next to one on a side, or undefined at the edge of the chats and their tabs. */
export function paneAt(
  layout: WorkspaceLayout,
  paneId: string,
  edge: PaneEdge,
  counts: (paneId: string) => boolean = () => true,
): string | undefined {
  const find = (node: WorkspaceNode): string | undefined => {
    if (node.type === "tabset") return undefined;
    const index = node.children.findIndex((child) =>
      tabsetsOf(child).some(({ id }) => id === paneId),
    );
    const child = node.children[index];
    if (child === undefined) return undefined;
    const inside = find(child);
    if (inside !== undefined || node.orientation !== axisOf(edge)) return inside;
    const beside = node.children[index + (comesFirst(edge) ? -1 : 1)];
    return beside && tabsetsOf(beside).find(({ id }) => counts(id))?.id;
  };
  const area = chatAreaOf(layout);
  return area && find(area);
}

/** The next or previous chat pane in reading order, around the ends. */
export function nextChatPane(
  layout: WorkspaceLayout,
  paneId: string,
  step: 1 | -1,
): ChatPane | undefined {
  const chats = chatPanes(layout);
  const index = chats.findIndex(({ id }) => id === paneId);
  return chats[(index + step + chats.length) % chats.length];
}

/**
 * Closes a chat's pane, and says which one the user is in then: the one that takes its room, if the
 * user was in it. The last chat stays. The thread itself runs on.
 */
export function closeChatPane(
  layout: WorkspaceLayout,
  paneId: string,
): { readonly layout: WorkspaceLayout; readonly nextPaneId: string } | undefined {
  const chats = chatPanes(layout);
  const index = chats.findIndex(({ id }) => id === paneId);
  const next = chats[index - 1] ?? chats[index + 1];
  if (index === -1 || next === undefined) return undefined;
  return { layout: withoutChat(layout, paneId), nextPaneId: next.id };
}

/** Closes every chat's pane but one. */
export function keepChatPane(layout: WorkspaceLayout, paneId: string): WorkspaceLayout {
  return chatPanes(layout).reduce(
    (rest, { id }) => (id === paneId ? rest : withoutChat(rest, id)),
    layout,
  );
}

/** The layout without a chat's pane and every tab of the chat. It can be left without a chat. */
export function withoutChat(layout: WorkspaceLayout, paneId: string): WorkspaceLayout {
  const chat = chatPanes(layout).find(({ id }) => id === paneId)?.tab;
  const without = <Tabset extends WorkspaceTabset | WorkspaceFloatingTabset>(
    tabset: Tabset,
  ): Tabset => ({
    ...tabset,
    tabs: tabset.tabs.filter((tab) => chat === undefined || ownerOf(tab) !== chat.id),
  });
  return withoutPane(
    {
      ...layout,
      root: mapTabsets(layout.root, without),
      floating: layout.floating?.map(without),
    },
    paneId,
  );
}

function withoutPane(layout: WorkspaceLayout, paneId: string): WorkspaceLayout {
  return tidyLayout({
    ...layout,
    root: mapTabsets(layout.root, (tabset) => (tabset.id === paneId ? emptied(tabset) : tabset)),
  });
}

/** Gives one pane all the room of the chats, or with undefined gives every one its room back. */
export const maximizeChatPane = (
  layout: WorkspaceLayout,
  paneId: string | undefined,
): WorkspaceLayout => tidyLayout({ ...layout, maximizedTabsetId: paneId });

/** The pane that has all the room of the chats, if one does. A chat alone has it anyway. */
export const maximizedPane = (layout: WorkspaceLayout): string | undefined => {
  const area = chatAreaOf(layout);
  return area?.type === "split"
    ? tabsetsOf(area).find(({ id }) => id === layout.maximizedTabsetId)?.id
    : undefined;
};

/**
 * Moves the line between two neighbours in a split. `share` is how much of the room they have
 * together goes to the first, from 0 to 1.
 */
export function moveDivider(
  layout: WorkspaceLayout,
  splitId: string,
  firstIndex: number,
  share: number,
): WorkspaceLayout {
  const move = (node: WorkspaceNode): WorkspaceNode => {
    if (node.type === "tabset") return node;
    if (node.id !== splitId) return { ...node, children: node.children.map(move) };
    const children = shares(node.children);
    const room = [children[firstIndex], children[firstIndex + 1]].reduce(
      (total, child) => total + (typeof child?.size === "number" ? child.size : 0),
      0,
    );
    return {
      ...node,
      children: children.map((child, index) =>
        index === firstIndex
          ? { ...child, size: room * share }
          : index === firstIndex + 1
            ? { ...child, size: room * (1 - share) }
            : child,
      ),
    };
  };
  return tidyLayout({ ...layout, root: move(layout.root) });
}

/** The panes in the two upper corners, which make room for what the window draws over them there. */
export function cornerChatPanes(layout: WorkspaceLayout): {
  readonly left: string | undefined;
  readonly right: string | undefined;
} {
  const corner = (node: WorkspaceNode | undefined, last: boolean): string | undefined =>
    node === undefined || node.type === "tabset"
      ? node?.id
      : corner(
          node.orientation === "horizontal" && last ? node.children.at(-1) : node.children[0],
          last,
        );
  const area = chatAreaOf(layout);
  return { left: corner(area, false), right: corner(area, true) };
}

/** The panes of the chats and their tabs that have no other above them. */
export const topPanes = (layout: WorkspaceLayout): ReadonlyArray<string> => {
  const area = chatAreaOf(layout);
  return area === undefined
    ? []
    : tabsetsOf(area).flatMap(({ id }) => (paneAt(layout, id, "top") === undefined ? [id] : []));
};

/** The narrowest and lowest a chat can be and still show a message above its composer. */
export const MIN_CHAT_WIDTH = 300;
export const MIN_CHAT_HEIGHT = 260;

/** The narrowest and lowest a pane of tabs can be and still show its tabs and a little of one. */
export const MIN_TAB_PANE_WIDTH = 240;
export const MIN_TAB_PANE_HEIGHT = 140;

/** Whether every chat and every pane of tabs has room to be used when they share this many pixels. */
export function chatPanesFit(
  layout: WorkspaceLayout,
  { width, height }: { readonly width: number; readonly height: number },
): boolean {
  const fits = (node: WorkspaceNode, nodeWidth: number, nodeHeight: number): boolean =>
    node.type === "tabset"
      ? isChatPaneId(node.id)
        ? nodeWidth >= MIN_CHAT_WIDTH && nodeHeight >= MIN_CHAT_HEIGHT
        : nodeWidth >= MIN_TAB_PANE_WIDTH && nodeHeight >= MIN_TAB_PANE_HEIGHT
      : shares(node.children).every((child) => {
          const share = typeof child.size === "number" ? child.size / 100 : 1;
          return node.orientation === "horizontal"
            ? fits(child, nodeWidth * share, nodeHeight)
            : fits(child, nodeWidth, nodeHeight * share);
        });
  const area = chatAreaOf(layout);
  return area === undefined || area.type === "tabset" || fits(area, width, height);
}

/** Whether two layouts have the same panes in the same places, whatever their sizes. */
function hasSameArrangement(left: WorkspaceLayout, right: WorkspaceLayout): boolean {
  const shapeOf = (node: WorkspaceNode): unknown =>
    node.type === "tabset" ? node.id : [node.orientation, node.children.map(shapeOf)];
  return JSON.stringify(shapeOf(left.root)) === JSON.stringify(shapeOf(right.root));
}

/** The window width from which a mobile client has room for a panel beside the page. */
export const PANEL_COLUMN_MIN_WINDOW_WIDTH = 820;

/** The panel of a page in a mobile client. */
export interface MobilePanel {
  /** What it shows, if that can be a tab. */
  readonly surface: WorkspaceSurface | undefined;
  /** Whether it is open where it has room beside the page, which holds from page to page. */
  readonly openBeside: boolean;
  /** Whether it was opened over this page, where it has no room beside it. */
  readonly openOver: boolean;
}

/**
 * The layout of a mobile window, and where its panel draws: as a column beside the page where there
 * is room, else as a sheet over it. Undefined while the panel is closed or the page has none.
 */
export function showMobilePage({
  thread,
  panel,
  panelHasRoom,
}: {
  readonly thread: ShownPage["thread"];
  readonly panel: MobilePanel | undefined;
  readonly panelHasRoom: boolean;
}): { readonly layout: WorkspaceLayout; readonly panelPlace: "column" | "sheet" | undefined } {
  const layout = showPageInLayout(undefined, {
    thread,
    panel: {
      surfaces: panel?.surface === undefined ? [] : [panel.surface],
      selected: panel?.surface,
      open: panel !== undefined && (panelHasRoom ? panel.openBeside : panel.openOver),
    },
    terminal: CLOSED_PANE,
  });
  const pane = workspaceTabsets(layout).find(({ id }) => id === WORKSPACE_PANES.panel);
  const isOpen = pane !== undefined && !pane.collapsed;
  return { layout, panelPlace: isOpen ? (panelHasRoom ? "column" : "sheet") : undefined };
}

/** An absent field and one set to undefined are the same layout, and are saved as the same JSON. */
export function isSameWorkspaceLayout(left: WorkspaceLayout, right: WorkspaceLayout): boolean {
  return Equal.equals(withoutUndefined(left), withoutUndefined(right));
}

function withoutUndefined(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutUndefined);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, field]) =>
      field === undefined ? [] : [[key, withoutUndefined(field)]],
    ),
  );
}

/**
 * A tab's id: the same for the same content in every window, and different for different content.
 * A `Workspace` refuses a tab whose id it already holds, so a chat or a terminal cannot be open
 * twice. A thread open beside another one is the same tab as its own chat.
 */
export function workspaceTabId({ environmentId, threadId, surface }: WorkspaceTabData): string {
  const parts = ((): ReadonlyArray<string | number> => {
    if (surface === undefined) return ["chat", environmentId, threadId];
    switch (surface.kind) {
      case "thread":
        return ["chat", environmentId, surface.threadId];
      case "linked-thread":
        return [surface.kind, surface.viaEnvironmentId, surface.environmentId, surface.threadId];
      default:
        return [surface.kind, environmentId, threadId, ...surfaceKey(surface, environmentId)];
    }
  })();
  return parts.map(encodeURIComponent).join(":");
}

function surfaceKey(
  surface: Exclude<WorkspaceSurface, { kind: "thread" | "linked-thread" }>,
  environmentId: EnvironmentId,
): ReadonlyArray<string | number> {
  switch (surface.kind) {
    case "diff":
    case "files":
    case "pull-requests":
    case "subagents":
      return [];
    case "file":
      return surface.attachment === undefined
        ? [surface.relativePath]
        : ["attachment", surface.attachment.id];
    case "preview":
      return surface.tabId === undefined ? [] : [surface.tabId];
    case "device":
      return surface.target === undefined ? [] : [surface.target.hostId, surface.target.deviceId];
    case "terminal":
      return [surface.terminalId];
    case "pull-request":
      return [
        surface.environmentId ?? environmentId,
        surface.projectId,
        surface.host?.toLowerCase() ?? "",
        surface.repository,
        surface.number,
      ];
    case "issue":
      return [
        surface.environmentId ?? environmentId,
        surface.projectId,
        surface.tracker,
        surface.host?.toLowerCase() ?? "",
        surface.scope.toLowerCase(),
        surface.key,
      ];
    case "workflow-run":
      return [surface.environmentId, surface.runId];
  }
}

export interface WorkspaceTabList {
  readonly tabs: ReadonlyArray<WorkspaceTab>;
  /** Undefined only when there are no tabs. */
  readonly selectedId: string | undefined;
}

/**
 * A layout as one list of tabs, for a screen too narrow for panes. Tabs keep their reading order,
 * floating ones last. `focusedTabId` is the tab the user is in, which a layout does not record;
 * without it the list shows the maximized pane's tab, or else the first pane's.
 */
export function workspaceTabList(
  layout: WorkspaceLayout,
  focusedTabId?: string | undefined,
): WorkspaceTabList {
  const tabsets = workspaceTabsets(layout);
  const tabs = tabsets.flatMap((tabset) => tabset.tabs);
  if (tabs.some(({ id }) => id === focusedTabId)) return { tabs, selectedId: focusedTabId };
  const shown =
    tabsets.find(({ id }) => id === layout.maximizedTabsetId) ??
    tabsets.find((tabset) => tabset.tabs.length > 0);
  return { tabs, selectedId: shown?.selectedId };
}
