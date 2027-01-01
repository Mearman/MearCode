import {
  chatPanes,
  cornerChatPanes,
  isHomePaneId,
  isSameWorkspaceLayout,
  maximizedPane,
  resolveChatFocus,
  showPageInLayout,
  WORKSPACE_PANES,
  type WorkspaceLayout,
  type WorkspaceNode,
  type WorkspaceTabData,
  workspaceTabId,
  workspaceTabsets,
  type WorkspaceThread,
} from "@t3tools/client-runtime/workspace-layout";
import { collapseTabPanes } from "@t3tools/client-runtime/workspace-tabs";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  normalizeWorkspaceModel,
  Workspace,
  type WorkspaceChangedMeta,
  type WorkspaceImperativeHandle,
  type WorkspaceModel,
} from "react-resizable-panels";

import { useRightPanelSheetLayout } from "~/hooks/useRightPanelSheetLayout";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { recordTabPlaces, threadRefOf } from "~/threadTabs";
import {
  publishShownChats,
  readWindowLayout,
  saveChatFocus,
  saveRoomForTabPanes,
  saveWindowLayout,
  useWorkspaceLayoutStore,
} from "~/workspaceLayoutStore";

import { ChatPane, useChatSlots } from "./ChatPane";
import { ChatDivider } from "./ChatDivider";
import { TabDragGhost } from "./TabDragGhost";
import { useChatsFit } from "./useChatsFit";
import { useWindowPages } from "./useWindowPages";
import {
  PaneCornersContext,
  ShownLayoutContext,
  useWorkspaceWindow,
  WorkspaceIdContext,
  type WorkspaceWindowValue,
} from "./workspaceWindowContext";
import {
  createWorkspaceElements,
  type WorkspaceElements,
  type WorkspacePaneId,
} from "./workspaceElements";

/**
 * The Workspace's copy of a layout. Panes draw being closed and maximized themselves, in place. The
 * Workspace would draw a maximized pane in another part of the page.
 */
function toWorkspaceModel(layout: WorkspaceLayout): WorkspaceModel<WorkspaceTabData> {
  const expanded = (node: WorkspaceNode): WorkspaceNode =>
    node.type === "split"
      ? { ...node, children: node.children.map(expanded) }
      : {
          ...node,
          collapsible: undefined,
          collapsed: undefined,
          // The drawer is as high as it makes itself, and the chats have the rest between them.
          ...(node.id === WORKSPACE_PANES.terminal ? { size: 0 } : {}),
        };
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
  // The content of a pane is beside it, whichever tab is selected.
  tabContent: "hidden",
};
/** For what the Workspace draws, which belongs to no chat. */
const WorkspaceElementsContext = createContext<WorkspaceElements | null>(null);
const renderNothing = () => null;
const renderDivider = (orientation: "horizontal" | "vertical") => (
  <ChatDivider orientation={orientation} />
);
const renderPaneAnchor = ({ id }: { readonly id: string }) => <PaneAnchor paneId={id} />;

const shownTabIn = (layout: WorkspaceLayout, paneId: string): string | undefined =>
  workspaceTabsets(layout).find(({ id }) => id === paneId)?.selectedId;

/** A chat as the window draws it. */
export interface WindowChat {
  readonly threadRef: WorkspaceThread;
  readonly paneId: string;
  readonly focused: boolean;
  /** There are other chats in the window. */
  readonly split: boolean;
}

/**
 * Draws one window's panes through a Workspace: where each goes comes from the window's layout, and
 * what is in them from `children`, which draw into them with `WorkspacePane` and `WorkspaceTab`.
 * With a function as `children`, the window can show several chats, and draws each with it.
 */
export function WorkspaceWindow({
  windowId,
  threadRef,
  onGoToChat,
  canArrange = false,
  workspaceRef,
  children,
}: {
  /** Names the window's saved layout. Give a window with another id another key. */
  readonly windowId: string;
  /** The chat the window's link names. */
  readonly threadRef: ScopedThreadRef;
  /** Hears which chat the user went to, for the link to follow. */
  readonly onGoToChat?: (thread: WorkspaceThread, options: { readonly opened: boolean }) => void;
  /** Lets the user drag tabs into other panes and resize the panes. */
  readonly canArrange?: boolean;
  /** Gets the Workspace's handle, which moves tabs, while it is mounted. */
  readonly workspaceRef?: (handle: WorkspaceImperativeHandle<WorkspaceTabData> | null) => void;
  readonly children: ReactNode | ((chat: WindowChat) => ReactNode);
}) {
  const view = useOwnerWindow();
  const [elements] = useState(() => createWorkspaceElements(view.document));
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [restored] = useState(() => readWindowLayout(windowId));
  const last = useWorkspaceLayoutStore((state) => state.layouts[windowId]) ?? restored;
  const lastFocus = useWorkspaceLayoutStore((state) => state.focus[windowId]);
  const focus = resolveChatFocus(last, lastFocus, threadRef);
  const beside = (last === undefined ? [] : chatPanes(last)).flatMap(({ id, tab }) =>
    id === focus.paneId || tab === undefined ? [] : [tab.data],
  );
  const [page, ...pages] = useWindowPages(windowId, [focus.thread, ...beside]);
  const layout = showPageInLayout(last, page!, focus.paneId, pages);
  const shownThreads = useStableCallback(() => [focus.thread, ...beside]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- saves the layout this window shows, which the next one to open with this id starts from. After the paint: a render here would hold up opening a thread
  useEffect(() => {
    saveWindowLayout(windowId, layout);
    for (const thread of shownThreads()) recordTabPlaces(threadRefOf(thread));
  }, [layout, shownThreads, windowId]);

  const { paneId: focusedPaneId } = focus;
  const linkFollows = workspaceTabId(focus.thread) !== workspaceTabId(threadRef);
  const leaving = linkFollows ? lastFocus?.leaving : undefined;
  const goToChat = useStableCallback(() => {
    if (linkFollows) onGoToChat?.(focus.thread, { opened: lastFocus?.opened === true });
  });
  const focusedTabId = workspaceTabId(focus.thread);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remembers the pane the user is in, and has the window's link follow them there
  useEffect(() => {
    saveChatFocus(windowId, { paneId: focusedPaneId, leaving });
    goToChat();
  }, [
    windowId,
    focusedPaneId,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Another chat in the same pane is a place of its own.
    focusedTabId,
    leaving,
    goToChat,
  ]);

  const fit = useChatsFit(root, layout);
  // The panel lies over the chats in a narrow window, where no pane can be beside them.
  const hasRoomForTabPanes = !useRightPanelSheetLayout() && fit === "all";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells where tabs are on screen to what opens and moves them
  useEffect(() => {
    saveRoomForTabPanes(windowId, hasRoomForTabPanes);
    for (const thread of shownThreads()) recordTabPlaces(threadRefOf(thread));
  }, [hasRoomForTabPanes, shownThreads, windowId]);
  const shownLayout = hasRoomForTabPanes ? layout : collapseTabPanes(layout);
  const chats = chatPanes(shownLayout);
  const slots = useChatSlots(chats);
  const split = chats.length > 1;
  const maximized = maximizedPane(shownLayout);
  const solo =
    maximized !== undefined
      ? ("maximized" as const)
      : split && fit === "one"
        ? ("narrow" as const)
        : undefined;
  const soloPaneId = solo === undefined ? undefined : (maximized ?? focusedPaneId);
  const shownTabIds = chats.flatMap(({ id, tab }) =>
    tab !== undefined && (soloPaneId === undefined || id === soloPaneId) ? [tab.id] : [],
  );
  const shownChats = shownTabIds.join(" ");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells toasts, notifications and panels which chats are on screen for as long as they are
  useEffect(() => publishShownChats(windowId, shownChats.split(" ")), [shownChats, windowId]);
  const corners =
    soloPaneId === undefined
      ? cornerChatPanes(shownLayout)
      : { left: soloPaneId, right: soloPaneId };
  const panelOpen = workspaceTabsets(layout).some(
    ({ id, collapsed }) => id === WORKSPACE_PANES.panel && !collapsed,
  );

  return (
    <div
      ref={setRoot}
      className={ROW_CLASS_NAME}
      data-workspace-window
      data-workspace-maximized-pane={
        layout.maximizedTabsetId === WORKSPACE_PANES.panel ? WORKSPACE_PANES.panel : undefined
      }
    >
      <ElementPlace element={elements.titlebar} />
      <WorkspacePanes
        windowId={windowId}
        elements={elements}
        layout={shownLayout}
        soloPaneId={soloPaneId}
        canArrange={canArrange}
        workspaceRef={workspaceRef}
      />
      <ElementPlace element={elements.parking} />
      <ShownLayoutContext value={shownLayout}>
        <PaneCornersContext value={corners}>
          {slots.map(({ key, paneId, tab }) => {
            const focused = paneId === focusedPaneId;
            const chat = { threadRef: tab?.data ?? focus.thread, paneId, focused, split };
            return (
              <ChatPane
                key={key}
                windowId={windowId}
                elements={elements}
                root={root}
                paneId={paneId}
                thread={chat.threadRef}
                focused={focused}
                split={split}
                solo={solo}
                onScreen={solo === undefined || focused}
                atLeftCorner={paneId === corners.left}
                atRightCorner={paneId === corners.right}
                besidePanel={panelOpen}
                covered={layout.maximizedTabsetId === WORKSPACE_PANES.panel}
                behindTab={tab !== undefined && shownTabIn(shownLayout, paneId) !== tab.id}
              >
                {typeof children === "function" ? children(chat) : children}
              </ChatPane>
            );
          })}
        </PaneCornersContext>
      </ShownLayoutContext>
      <TabDragGhost />
    </div>
  );
}

function WorkspacePanes({
  windowId,
  elements,
  layout,
  soloPaneId,
  canArrange,
  workspaceRef,
}: {
  readonly windowId: string;
  readonly elements: WorkspaceElements;
  readonly layout: WorkspaceLayout;
  /** The one pane on screen of several. */
  readonly soloPaneId: string | undefined;
  readonly canArrange: boolean;
  readonly workspaceRef:
    | ((handle: WorkspaceImperativeHandle<WorkspaceTabData> | null) => void)
    | undefined;
}) {
  const [initialModel] = useState(() => toWorkspaceModel(layout));
  const [arrangement, setArrangement] = useState(0);
  const workspaceElement = useRef<HTMLDivElement | null>(null);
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hides the other panes of the chats on the library's own elements, which a selector could only find by searching every chat's content
  useLayoutEffect(() => {
    const panels = workspaceElement.current?.querySelectorAll("[data-panel]") ?? [];
    for (const panel of panels) {
      const paneIds = Array.from(
        panel.querySelectorAll("[data-tabset-id]"),
        (tabset) => tabset.getAttribute("data-tabset-id") ?? "",
      ).filter((id) => !isHomePaneId(id));
      const isSolo = soloPaneId !== undefined && paneIds.includes(soloPaneId);
      panel.toggleAttribute("data-solo-chat", isSolo);
      panel.toggleAttribute(
        "data-hidden-chats",
        soloPaneId !== undefined && paneIds.length > 0 && !isSolo,
      );
    }
    elements.moved();
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The Workspace has made new panels each time this changes.
    arrangement,
    elements,
    soloPaneId,
  ]);
  const setHandle = (handle: WorkspaceImperativeHandle<WorkspaceTabData> | null) => {
    handleRef.current = handle;
    workspaceRef?.(handle);
  };
  return (
    <WorkspaceIdContext value={windowId}>
      <WorkspaceElementsContext value={elements}>
        <Workspace
          className="min-h-0 min-w-0 flex-1"
          classNames={CLASS_NAMES}
          defaultModel={initialModel}
          disabled={!canArrange}
          elementRef={workspaceElement}
          onModelChanged={onModelChanged}
          renderSeparator={renderDivider}
          renderTab={renderNothing}
          renderTabContent={renderNothing}
          renderTabsetToolbar={renderPaneAnchor}
          workspaceRef={setHandle}
        />
      </WorkspaceElementsContext>
    </WorkspaceIdContext>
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
function PaneAnchor({ paneId }: { readonly paneId: string }) {
  const elements = use(WorkspaceElementsContext);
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

/** A `div` in one of the window's panes, or in place where there is no window. */
export function WorkspacePane({
  paneId,
  window,
  ...props
}: ComponentProps<"div"> & {
  readonly paneId: WorkspacePaneId | "chat" | "titlebar";
  readonly window: WorkspaceWindowValue | null;
}) {
  const content = <div {...props} />;
  if (window === null) return content;
  const { elements, chat } = window;
  return createPortal(
    content,
    paneId === "chat"
      ? chat.element
      : paneId === "titlebar"
        ? elements.titlebar
        : elements.pane(paneId),
  );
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

/** A pane of tabs without a chat. What it draws stays mounted wherever the pane goes. */
export function WorkspaceTabPane({
  paneId,
  children,
}: {
  readonly paneId: string;
  readonly children: ReactNode;
}) {
  const elements = useWorkspaceWindow()?.elements;
  const [element] = useState(() => elements?.createTabPane());
  if (elements === undefined || element === undefined) return null;
  return (
    <>
      {/* First, so the content is in the page when it measures itself. */}
      <ElementAnchor element={element} place={paneId} show={elements.showPane} />
      {createPortal(children, element)}
    </>
  );
}

/** Where the tabs of a place draw, such as those of a pane. */
export function TabsPlace({ place }: { readonly place: string }) {
  const elements = useWorkspaceWindow()?.elements;
  return (
    <div
      className="contents"
      ref={(host) => (host ? elements?.placeTabs(place, host) : undefined)}
    />
  );
}

/** Draws tabs at a place, and stays mounted when they go to another. Key it by its content. */
export function WorkspaceTab({
  place,
  children,
}: {
  readonly place: string;
  readonly children: ReactNode;
}) {
  const elements = useWorkspaceWindow()?.elements;
  const [element] = useState(() => elements?.createTab());
  if (elements === undefined || element === undefined) return children;
  return (
    <>
      {/* First, so the content is in the page when it measures itself. */}
      <ElementAnchor element={element} place={place} show={elements.showTab} />
      {createPortal(children, element)}
    </>
  );
}

function ElementAnchor({
  element,
  place,
  show,
}: {
  readonly element: HTMLElement;
  readonly place: string;
  readonly show: (place: string, element: HTMLElement) => () => void;
}) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- puts the element where the window's layout has what it draws
  useLayoutEffect(() => show(place, element), [element, place, show]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes the element out of the page with the content it draws
  useLayoutEffect(() => () => element.remove(), [element]);
  return null;
}
