import {
  isSameWorkspaceLayout,
  showPageInLayout,
  WORKSPACE_PANES,
  type WorkspaceLayout,
  type WorkspaceNode,
  type WorkspaceTabData,
} from "@t3tools/client-runtime/workspace-layout";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  normalizeWorkspaceModel,
  useParentTab,
  useParentTabset,
  Workspace,
  type WorkspaceChangedMeta,
  type WorkspaceImperativeHandle,
  type WorkspaceModel,
} from "react-resizable-panels";

import { useStableCallback } from "~/hooks/useStableCallback";
import { useOwnerWindow } from "~/lib/ownerWindow";
import {
  readWindowLayout,
  saveWindowLayout,
  useWorkspaceLayoutStore,
} from "~/workspaceLayoutStore";
import { useShownPage } from "~/workspaceSurfaces";

import {
  useWorkspaceWindow,
  WorkspaceWindowContext,
  type WorkspaceWindowValue,
} from "./workspaceWindowContext";
import {
  createWorkspaceElements,
  type WorkspaceElements,
  type WorkspacePaneId,
} from "./workspaceElements";

const isPaneId = (id: string): id is WorkspacePaneId =>
  Object.values<string>(WORKSPACE_PANES).includes(id);

/**
 * The Workspace's copy of a layout. The panel and the drawer draw being closed and maximized
 * themselves, in place. The Workspace would draw a maximized pane in another part of the page.
 */
function toWorkspaceModel(layout: WorkspaceLayout): WorkspaceModel<WorkspaceTabData> {
  const expanded = (node: WorkspaceNode): WorkspaceNode =>
    node.type === "split"
      ? { ...node, children: node.children.map(expanded) }
      : { ...node, collapsible: undefined, collapsed: undefined };
  const model = normalizeWorkspaceModel<WorkspaceTabData>({
    ...layout,
    root: expanded(layout.root),
    maximizedTabsetId: undefined,
  });
  if (model === null) throw new Error("A window layout is not a Workspace model");
  return model;
}

const ROW_CLASS_NAME = "relative flex min-h-0 min-w-0 flex-1 overflow-hidden bg-background";
const CLASS_NAMES = {
  tabset: "flex min-h-0 min-w-0 flex-1",
  // Each pane draws its own tabs and buttons.
  header: "hidden",
  tabPanels: "flex min-h-0 min-w-0 flex-1",
  // Empty in the panes every window has, whose content is beside it.
  tabContent: "contents empty:hidden",
};
const renderNothing = () => null;
const renderPaneAnchor = ({ id }: { readonly id: string }) =>
  isPaneId(id) ? <PaneAnchor paneId={id} /> : null;
const renderTabPlace = () => <TabPlace />;
const renderTabDragShield = () => <TabDragShield />;

/**
 * Draws one window's panes through a Workspace: where each goes comes from the window's layout, and
 * what is in them from `children`, which draw into them with `WorkspacePane` and `WorkspaceTab`.
 */
export function WorkspaceWindow({
  windowId,
  threadRef,
  canArrange = false,
  workspaceRef,
  children,
}: {
  /** Names the window's saved layout. Give a window with another id another key. */
  readonly windowId: string;
  readonly threadRef: ScopedThreadRef;
  /** Lets the user drag tabs into other panes and resize the panes. */
  readonly canArrange?: boolean;
  /** Gets the Workspace's handle, which moves tabs, while it is mounted. */
  readonly workspaceRef?: (handle: WorkspaceImperativeHandle<WorkspaceTabData> | null) => void;
  readonly children: ReactNode;
}) {
  const view = useOwnerWindow();
  const [elements] = useState(() => createWorkspaceElements(view.document));
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [restored] = useState(() => readWindowLayout(windowId));
  const last = useWorkspaceLayoutStore((state) => state.layouts[windowId]) ?? restored;
  const layout = showPageInLayout(last, useShownPage(threadRef));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- saves the layout this window shows, which the next one to open with this id starts from. After the paint: a render here would hold up opening a thread
  useEffect(() => saveWindowLayout(windowId, layout), [layout, windowId]);

  return (
    <WorkspaceWindowContext value={{ windowId, elements, root }}>
      <div
        ref={setRoot}
        className={ROW_CLASS_NAME}
        data-workspace-window
        data-workspace-maximized-pane={layout.maximizedTabsetId}
      >
        <ElementPlace element={elements.titlebar} />
        <WorkspacePanes
          windowId={windowId}
          elements={elements}
          layout={layout}
          canArrange={canArrange}
          workspaceRef={workspaceRef}
        />
        <ElementPlace element={elements.parking} />
        {children}
      </div>
    </WorkspaceWindowContext>
  );
}

function WorkspacePanes({
  windowId,
  elements,
  layout,
  canArrange,
  workspaceRef,
}: {
  readonly windowId: string;
  readonly elements: WorkspaceElements;
  readonly layout: WorkspaceLayout;
  readonly canArrange: boolean;
  readonly workspaceRef:
    | ((handle: WorkspaceImperativeHandle<WorkspaceTabData> | null) => void)
    | undefined;
}) {
  const [initialModel] = useState(() => toWorkspaceModel(layout));
  const [arrangement, setArrangement] = useState(0);
  const handleRef = useRef<WorkspaceImperativeHandle<WorkspaceTabData> | null>(null);
  const appliedLayout = useRef(layout);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a Workspace keeps its own model and takes a new one only through its handle
  useEffect(() => {
    if (appliedLayout.current === layout) return;
    appliedLayout.current = layout;
    const model = toWorkspaceModel(layout);
    const handle = handleRef.current;
    // A move the user made comes back as the layout it was saved as.
    if (handle !== null && !isSameWorkspaceLayout(handle.getModel(), model)) handle.setModel(model);
  }, [layout]);
  const onModelChanged = useStableCallback(
    (model: WorkspaceModel<WorkspaceTabData>, { reason }: WorkspaceChangedMeta) => {
      if (reason !== "set-model") saveWindowLayout(windowId, model);
      setArrangement((count) => count + 1);
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells what follows its pane around the page once the Workspace has moved it
  useLayoutEffect(
    () => elements.moved(),
    [
      // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The Workspace has moved something each time this changes.
      arrangement,
      elements,
    ],
  );
  const setHandle = (handle: WorkspaceImperativeHandle<WorkspaceTabData> | null) => {
    handleRef.current = handle;
    workspaceRef?.(handle);
  };
  return (
    <Workspace
      className="min-h-0 min-w-0 flex-1"
      classNames={CLASS_NAMES}
      defaultModel={initialModel}
      disabled={!canArrange}
      onModelChanged={onModelChanged}
      renderDragPreview={renderTabDragShield}
      renderSeparator={renderNothing}
      renderTab={renderNothing}
      renderTabContent={renderTabPlace}
      renderTabsetToolbar={renderPaneAnchor}
      workspaceRef={setHandle}
    />
  );
}

/** Keeps an element at this place in the page. */
function ElementPlace({ element }: { readonly element: HTMLElement }) {
  return (
    <div
      className="contents"
      ref={(host) => {
        host?.append(element);
      }}
    />
  );
}

/**
 * Puts a pane's content where its tabset shows tabs. It is there whichever tab is selected, so the
 * chat stays where it is when another thread opens, and the panel when another of its tabs does.
 */
function PaneAnchor({ paneId }: { readonly paneId: WorkspacePaneId }) {
  const elements = useWorkspaceWindow()?.elements;
  return (
    <div
      ref={(anchor) => {
        const panels = anchor
          ?.closest("[data-tabset]")
          ?.querySelector<HTMLElement>(":scope > [data-tab-panels]");
        return panels ? elements?.placePane(paneId, panels) : undefined;
      }}
    />
  );
}

/** Where a tab draws when it has left the panel's own pane. */
function TabPlace() {
  const elements = useWorkspaceWindow()?.elements;
  const tabId = useParentTab()?.id;
  const tabsetId = useParentTabset()?.id;
  if (tabId === undefined || tabsetId === undefined || isPaneId(tabsetId)) return null;
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      ref={(host) => (host ? elements?.placeTab(tabId, host) : undefined)}
    />
  );
}

/**
 * Mounted while a tab is dragged. A page in a frame, or in the desktop app's browser layer, takes
 * the pointer for itself, and the drop with it.
 */
function TabDragShield() {
  const view = useOwnerWindow();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- marks the document for as long as a tab is dragged
  useLayoutEffect(() => {
    const { documentElement } = view.document;
    documentElement.toggleAttribute("data-workspace-tab-drag", true);
    return () => {
      documentElement.toggleAttribute("data-workspace-tab-drag", false);
    };
  }, [view]);
  return null;
}

/** A `div` in one of the window's panes, or in place where there is no window. */
export function WorkspacePane({
  paneId,
  window,
  ...props
}: ComponentProps<"div"> & {
  readonly paneId: WorkspacePaneId | "titlebar";
  readonly window: WorkspaceWindowValue | null;
}) {
  const content = <div {...props} />;
  if (window === null) return content;
  const { elements } = window;
  return createPortal(content, paneId === "titlebar" ? elements.titlebar : elements.pane(paneId));
}

/** What a chat draws: in its window's panes, or without a window in a row of its own. */
export function WorkspaceParts({
  window,
  children,
}: {
  readonly window: WorkspaceWindowValue | null;
  readonly children: ReactNode;
}) {
  return window === null ? <div className={ROW_CLASS_NAME}>{children}</div> : children;
}

/** Where the panel shows the content of its own tabs. Render it before their `WorkspaceTab`s. */
export function PanelTabsPlace() {
  const elements = useWorkspaceWindow()?.elements;
  return (
    <div className="contents" ref={(host) => (host ? elements?.placePanelTabs(host) : undefined)} />
  );
}

/** Draws a panel tab's content, which stays mounted wherever the tab goes. Key it as `useShownTabs` does. */
export function WorkspaceTab({
  tabId,
  children,
}: {
  readonly tabId: string;
  readonly children: ReactNode;
}) {
  const elements = useWorkspaceWindow()?.elements;
  const [element] = useState(() => elements?.createTab());
  if (elements === undefined || element === undefined) return children;
  return (
    <>
      {/* First, so the content is in the page when it measures itself. */}
      <TabAnchor tabId={tabId} element={element} elements={elements} />
      {createPortal(children, element)}
    </>
  );
}

function TabAnchor({
  tabId,
  element,
  elements,
}: {
  readonly tabId: string;
  readonly element: HTMLElement;
  readonly elements: WorkspaceElements;
}) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- puts the tab's element where the window's layout has the tab
  useLayoutEffect(() => elements.showTab(tabId, element), [element, elements, tabId]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes the element out of the page with the content it draws
  useLayoutEffect(() => () => element.remove(), [element]);
  return null;
}
