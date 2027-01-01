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

const WorkspaceLayout = Schema.Struct({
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

/** The panes every window has: a page, which is a thread's chat, its panel and its terminal drawer. */
export const WORKSPACE_PANES = { chat: "chat", panel: "panel", terminal: "terminal" } as const;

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
  readonly thread: Pick<WorkspaceTabData, "environmentId" | "threadId"> | undefined;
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
        id: "chat-column",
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

/**
 * The layout of a window that shows one page, with what the page has open now. `layout` is the
 * window's last layout: a tab that was moved to another pane stays there, and tabs of other threads
 * leave. A closed panel or drawer is a collapsed pane that keeps its tabs. Returns `layout` itself
 * when nothing changed.
 */
export function showPageInLayout(
  layout: WorkspaceLayout | undefined,
  { thread, panel, terminal }: ShownPage,
): WorkspaceLayout {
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
  const panes = new Map<string, { readonly tabs: WorkspaceTab[]; readonly shown?: ShownPane }>([
    [WORKSPACE_PANES.chat, { tabs: tabsFor([undefined]) }],
    [WORKSPACE_PANES.panel, { tabs: tabsFor(panel.surfaces), shown: panel }],
    [WORKSPACE_PANES.terminal, { tabs: tabsFor(terminal.surfaces), shown: terminal }],
  ]);

  const isComplete =
    layout !== undefined &&
    [...panes.keys()].every((id) => tabsetsOf(layout.root).some((tabset) => tabset.id === id));
  const base = isComplete ? layout : ONE_PAGE_LAYOUT;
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
      // A pane that tabs were moved to selects among them itself.
      selectedId: tabs.some(({ id }) => id === selectedId) ? selectedId : tabset.selectedId,
      ...(pane?.shown ? { collapsed: pane.shown.open ? undefined : true } : {}),
    };
  };
  const fillNode = (node: WorkspaceNode): WorkspaceNode =>
    node.type === "tabset" ? fill(node) : { ...node, children: node.children.map(fillNode) };
  const next = tidyLayout({
    version: 1,
    root: fillNode(base.root),
    floating: base.floating?.map(fill),
    maximizedTabsetId:
      panel.open && panel.maximized
        ? WORKSPACE_PANES.panel
        : base.maximizedTabsetId === WORKSPACE_PANES.panel
          ? undefined
          : base.maximizedTabsetId,
  });
  return layout !== undefined && isSameWorkspaceLayout(next, layout) ? layout : next;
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
