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
function tidyLayout(layout: WorkspaceLayout): WorkspaceLayout {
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

function tidyNode(node: WorkspaceNode, isRoot: boolean): WorkspaceNode | null {
  if (node.type === "tabset") {
    if (node.tabs.length === 0 && !isRoot && !node.keepWhenEmpty) return null;
    return { ...tidySelection(node), collapsed: node.collapsible ? node.collapsed : undefined };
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

function tabsetsOf(node: WorkspaceNode): ReadonlyArray<WorkspaceTabset> {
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
  readonly panel: ShownPane;
  readonly terminal: ShownPane;
}

/** A pane that is closed and has no tabs. */
export const CLOSED_PANE: ShownPane = { surfaces: [], selected: undefined, open: false };

// A pane without tabs stays, so that opening it never moves the chat to another place in the tree.
const homePane = (id: string): WorkspaceTabset => ({
  type: "tabset",
  id,
  tabs: [],
  keepWhenEmpty: true,
});

/** The split of the chats above the drawer. */
export const CHAT_COLUMN = "chat-column";

/** The chat above the terminal drawer, and the panel beside both. */
const ONE_PAGE_LAYOUT: WorkspaceLayout = {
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

/** Every window has one column of its chats above the drawer, and a panel. */
const isComplete = (layout: WorkspaceLayout): boolean => {
  const area = chatAreaOf(layout);
  return (
    area !== undefined &&
    tabsetsOf(area).some(({ id }) => isChatPaneId(id)) &&
    tabsetsOf(layout.root).some(({ id }) => id === WORKSPACE_PANES.panel)
  );
};

/**
 * The layout of a window whose focused chat is `page`, from its last layout. A thread that no pane
 * shows takes the focused pane, or else the first; the other chats and the thread's moved panel tabs
 * stay. A closed panel or drawer is collapsed. Returns `layout` itself when nothing changed.
 */
export function showPageInLayout(
  layout: WorkspaceLayout | undefined,
  { thread, panel, terminal }: ShownPage,
  focusedPaneId?: string,
): WorkspaceLayout {
  const base = layout !== undefined && isComplete(layout) ? layout : ONE_PAGE_LAYOUT;
  const chats = chatPanes(base);
  const pageTabId = thread && workspaceTabId(thread);
  const focused =
    chats.find(({ tab }) => tab !== undefined && tab.id === pageTabId) ??
    chats.find(({ id }) => id === focusedPaneId) ??
    chats[0];
  const open = new Map<string, WorkspaceTab>();
  const tabsFor = (surfaces: ReadonlyArray<WorkspaceSurface | undefined>) =>
    surfaces.flatMap((surface) => {
      if (thread === undefined) return [];
      const { environmentId, threadId } = thread;
      const data: WorkspaceTabData = {
        environmentId,
        threadId,
        ...(surface === undefined ? {} : { surface }),
      };
      const tab = { id: workspaceTabId(data), data };
      // The same content twice is one tab, in the pane that lists it first.
      if (open.has(tab.id)) return [];
      open.set(tab.id, tab);
      return [tab];
    });
  const panes = new Map<string, { readonly tabs: WorkspaceTab[]; readonly shown?: ShownPane }>();
  for (const { id, tab } of chats) {
    if (id === focused?.id) panes.set(id, { tabs: tabsFor([undefined]) });
    else if (thread !== undefined && tab !== undefined && !open.has(tab.id)) {
      open.set(tab.id, tab);
      panes.set(id, { tabs: [tab] });
    } else panes.set(id, { tabs: [] });
  }
  panes.set(WORKSPACE_PANES.panel, { tabs: tabsFor(panel.surfaces), shown: panel });
  panes.set(WORKSPACE_PANES.terminal, { tabs: tabsFor(terminal.surfaces), shown: terminal });

  const movedIds = new Set(
    workspaceTabsets(base).flatMap(({ id, tabs }) =>
      panes.has(id) ? [] : tabs.map((tab) => tab.id),
    ),
  );
  const fill = <Tabset extends WorkspaceTabset | WorkspaceFloatingTabset>(
    tabset: Tabset,
  ): Tabset => {
    const pane = panes.get(tabset.id);
    const tabs =
      pane?.tabs.filter(({ id }) => !movedIds.has(id)) ??
      tabset.tabs.flatMap(({ id }) => open.get(id) ?? []);
    const selected = pane?.shown?.selected;
    const selectedId = thread && selected && workspaceTabId({ ...thread, surface: selected });
    return {
      ...tabset,
      tabs,
      // The first chat pane stays when it is empty, but not beside other chats.
      ...(isChatPaneId(tabset.id) && tabs.length === 0
        ? { keepWhenEmpty: tabset.id === focused?.id ? true : undefined }
        : {}),
      // A pane that tabs were moved to selects among them itself.
      selectedId: tabs.some(({ id }) => id === selectedId) ? selectedId : tabset.selectedId,
      ...(pane?.shown ? { collapsed: pane.shown.open ? undefined : true } : {}),
    };
  };
  const next = tidyLayout({
    version: 1,
    root: mapTabsets(base.root, fill),
    floating: base.floating?.map(fill),
    maximizedTabsetId:
      panel.open && panel.maximized
        ? WORKSPACE_PANES.panel
        : base.maximizedTabsetId === WORKSPACE_PANES.panel
          ? undefined
          : // Another chat the user goes to takes over all the room.
            maximizedChatPane(base) === undefined
            ? base.maximizedTabsetId
            : focused?.id,
  });
  return layout !== undefined && isSameWorkspaceLayout(next, layout) ? layout : next;
}

function mapTabsets(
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
  /** Undefined in a pane that has no chat, on a page that is not a thread's. */
  readonly tab: WorkspaceTab | undefined;
}

/** The chat panes in reading order, which is the order the keyboard and a switcher go through them. */
export function chatPanes(layout: WorkspaceLayout): ReadonlyArray<ChatPane> {
  return tabsetsOf(layout.root)
    .filter(({ id }) => isChatPaneId(id))
    .map(({ id, tabs }) => ({ id, tab: tabs[0] }));
}

/** The pane that shows a thread's chat. */
export const chatPaneOf = (
  layout: WorkspaceLayout,
  thread: WorkspaceThread,
): ChatPane | undefined => {
  const tabId = workspaceTabId(thread);
  return chatPanes(layout).find(({ tab }) => tab?.id === tabId);
};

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
    return { paneId: focused.id, thread: focused.tab.data };
  }
  const pane = chats.find(({ tab }) => tab?.id === linkedTabId) ?? focused ?? chats[0];
  return { paneId: pane?.id ?? WORKSPACE_PANES.chat, thread: linked };
}

/** A side of a pane, or of all chats. Left and right are sides of the screen. */
export type PaneEdge = "left" | "right" | "top" | "bottom";

const axisOf = (edge: PaneEdge) =>
  edge === "left" || edge === "right" ? ("horizontal" as const) : ("vertical" as const);
const comesFirst = (edge: PaneEdge) => edge === "left" || edge === "top";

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

/** All chats as one tree, without the drawer, which shares a split with chats that are stacked. */
function chatAreaOf(layout: WorkspaceLayout): WorkspaceNode | undefined {
  const column = chatColumnOf(layout.root);
  const children = column?.children.filter(({ id }) => id !== WORKSPACE_PANES.terminal) ?? [];
  const [only] = children;
  if (only === undefined) return undefined;
  return children.length === 1
    ? { ...only, size: 100 }
    : { type: "split", id: "chats", orientation: "vertical", children: shares(children) };
}

function withChatArea(layout: WorkspaceLayout, area: WorkspaceNode): WorkspaceLayout {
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

/** An id no node of the tree has. It comes from the layout alone, so each client makes the same. */
function freeId(layout: WorkspaceLayout, prefix: string): string {
  const used = new Set<string>();
  const visit = (node: WorkspaceNode) => {
    used.add(node.id);
    if (node.type === "split") node.children.forEach(visit);
  };
  visit(layout.root);
  for (let number = 2; ; number++) {
    const id = `${prefix}:${number}`;
    if (!used.has(id)) return id;
  }
}

function besideNode(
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
 * as much as each of the others where they all have the same. One that is shown already moves there,
 * since a thread's chat is in one place. Undefined where nothing would change.
 */
export function splitChatPane(
  layout: WorkspaceLayout,
  targetPaneId: string,
  edge: PaneEdge,
  thread: WorkspaceThread,
): { readonly layout: WorkspaceLayout; readonly paneId: string } | undefined {
  const shown = chatPaneOf(layout, thread);
  if (shown !== undefined) {
    const moved = moveChatPane(layout, shown.id, targetPaneId, edge);
    return moved && { layout: moved, paneId: shown.id };
  }
  const area = chatAreaOf(layout);
  if (area === undefined || !chatPanes(layout).some(({ id }) => id === targetPaneId)) {
    return undefined;
  }
  const { environmentId, threadId } = thread;
  const data = { environmentId, threadId };
  const tab = { id: workspaceTabId(data), data };
  const pane: WorkspaceTabset = {
    type: "tabset",
    id: freeId(layout, WORKSPACE_PANES.chat),
    tabs: [tab],
    selectedId: tab.id,
  };
  return {
    layout: withChatArea(
      layout,
      besideNode(area, targetPaneId, edge, pane, freeId(layout, "split")),
    ),
    paneId: pane.id,
  };
}

/** Moves a chat's pane to an edge of another. Undefined where nothing would change. */
function moveChatPane(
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
  const beside = chatPaneAt(layout, paneId, edge);
  if (beside !== undefined) return moveChatPane(layout, paneId, beside, edge);
  const pane = tabsetsOf(layout.root).find(({ id }) => id === paneId);
  const without = chatAreaOf(withoutPane(layout, paneId));
  if (pane === undefined || without === undefined || chatPanes(layout).length < 2) return undefined;
  const next = withChatArea(
    layout,
    besideNode(without, without.id, edge, pane, freeId(layout, "split")),
  );
  return hasSameArrangement(next, layout) ? undefined : next;
}

/** The chat pane next to one on a side, or undefined at the edge of the chats. */
export function chatPaneAt(
  layout: WorkspaceLayout,
  paneId: string,
  edge: PaneEdge,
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
    return beside && tabsetsOf(beside).find(({ id }) => isChatPaneId(id))?.id;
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
  return { layout: withoutPane(layout, paneId), nextPaneId: next.id };
}

/** Closes every chat's pane but one. */
export function keepChatPane(layout: WorkspaceLayout, paneId: string): WorkspaceLayout {
  return chatPanes(layout).reduce(
    (rest, { id }) => (id === paneId ? rest : withoutPane(rest, id)),
    layout,
  );
}

function withoutPane(layout: WorkspaceLayout, paneId: string): WorkspaceLayout {
  return tidyLayout({
    ...layout,
    root: mapTabsets(layout.root, (tabset) =>
      tabset.id === paneId
        ? { ...tabset, tabs: [], keepWhenEmpty: undefined, selectedId: undefined }
        : tabset,
    ),
  });
}

/** Gives one chat pane all the room, or with undefined gives every one its room back. */
export const maximizeChatPane = (
  layout: WorkspaceLayout,
  paneId: string | undefined,
): WorkspaceLayout => tidyLayout({ ...layout, maximizedTabsetId: paneId });

/** The chat pane that has all the room, if one does. A chat alone has it anyway. */
export const maximizedChatPane = (layout: WorkspaceLayout): string | undefined => {
  const chats = chatPanes(layout);
  return chats.length > 1 ? chats.find(({ id }) => id === layout.maximizedTabsetId)?.id : undefined;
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

/** The chats in the two upper corners, which make room for what the window draws over them there. */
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

/** The narrowest and lowest a chat can be and still show a message above its composer. */
export const MIN_CHAT_WIDTH = 300;
export const MIN_CHAT_HEIGHT = 260;

/** Whether every chat has room to be used when the chats share this many pixels. */
export function chatPanesFit(
  layout: WorkspaceLayout,
  { width, height }: { readonly width: number; readonly height: number },
): boolean {
  const fits = (node: WorkspaceNode, nodeWidth: number, nodeHeight: number): boolean =>
    node.type === "tabset"
      ? nodeWidth >= MIN_CHAT_WIDTH && nodeHeight >= MIN_CHAT_HEIGHT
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
