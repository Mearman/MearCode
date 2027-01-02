import {
  chatPanes,
  isHomePaneId,
  isSameWorkspaceLayout,
  maximizedPane,
  NO_THREAD_PAGE,
  resolveChatFocus,
  resolveWindowFocus,
  showPageInLayout,
  type ShownPage,
  WORKSPACE_PANES,
  type WorkspaceLayout,
  type WorkspaceNode,
  type WorkspaceTabData,
  workspaceTabId,
  workspaceTabsets,
  type WorkspaceThread,
} from "@t3tools/client-runtime/workspace-layout";
import { collapseTabPanes } from "@t3tools/client-runtime/workspace-tabs";
import { guestThreads, isEmptyWindow } from "@t3tools/client-runtime/workspace-windows";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { RouterContextProvider, useRouter } from "@tanstack/react-router";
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
  type WorkspaceImperativeHandle,
  type WorkspaceModel,
} from "react-resizable-panels";

import { useRightPanelSheetLayout } from "~/hooks/useRightPanelSheetLayout";
import { useStableCallback } from "~/hooks/useStableCallback";
import { OwnerWindowContext } from "~/lib/ownerWindow";
import type { AppRouter } from "~/router";
import { useThreadPopoutStore } from "~/threadPopoutStore";
import { followRoom, recordTabPlaces, tabWindowOf, threadRefOf } from "~/threadTabs";
import {
  publishShownChats,
  readWindowLayout,
  saveChatFocus,
  saveWindowLayout,
  useWorkspaceLayoutStore,
} from "~/workspaceLayoutStore";
import { pageInWindow, useShownPages } from "~/workspaceSurfaces";

import { PortalContainerContext } from "../ui/portal-container";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { SidebarScope } from "../ui/sidebar";
import { ChatDivider } from "./ChatDivider";
import { ChatPane, type ChatToDraw, useChatSlots } from "./ChatPane";
import { TabDragGhost } from "./TabDragGhost";
import { type PanesFit, usePanesFit } from "./usePanesFit";
import type { WorkspaceElements, WorkspacePaneId } from "./workspaceElements";
import {
  type DrawnWindow,
  DrawnWindowsContext,
  useWorkspaceWindow,
  WorkspaceIdContext,
  WorkspaceWindowContext,
  type WorkspaceWindowValue,
} from "./workspaceWindowContext";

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

/** A chat as its window draws it. */
export interface WindowChat {
  readonly windowId: string;
  readonly threadRef: WorkspaceThread;
  readonly paneId: string;
  readonly focused: boolean;
  /** There are other chats in the window. */
  readonly split: boolean;
  /** Other chats wait as tabs in its pane. */
  readonly sharesPane: boolean;
  /** The chat is in another window, and this one keeps its place. */
  readonly away: boolean;
  /** Only tabs of it are on screen, in windows without it. */
  readonly tabsOnly: boolean;
}

/** A window of the app that shows tabs. */
export interface WorkspaceWindowProps {
  /** Names the window's saved layout. */
  readonly windowId: string;
  readonly view: Window;
  /** Where its panes draw. */
  readonly mount: HTMLElement;
  readonly popups?: HTMLElement | undefined;
  readonly router?: AppRouter | undefined;
  readonly elements: WorkspaceElements;
  /** The chat the window's link names. An extra window has no link, and shows what its layout has. */
  readonly linked?: ScopedThreadRef | undefined;
  /** Hears which chat the user went to, for the link to follow. */
  readonly onGoToChat?:
    | ((thread: WorkspaceThread, options: { readonly opened: boolean }) => void)
    | undefined;
  /** Hears that the window has nothing left to show. */
  readonly onEmpty?: (() => void) | undefined;
}

interface WindowModel {
  readonly window: WorkspaceWindowProps;
  /** The layout as it was saved last. */
  readonly last: WorkspaceLayout | undefined;
  readonly layout: WorkspaceLayout;
  readonly focus: { readonly paneId: string; readonly thread: WorkspaceThread } | undefined;
  /** The chats on screen, the one the user is in first. */
  readonly shownThreads: ReadonlyArray<WorkspaceThread>;
  readonly drawn: DrawnWindow;
}

/** What a window has room for, as it measured itself. */
interface WindowRoom {
  readonly root: HTMLElement | null;
  readonly fit: PanesFit;
  /** The panel lies over the chats, where no pane can be beside them. */
  readonly isSheet: boolean;
}
const withRoom = (
  rooms: Readonly<Record<string, WindowRoom>>,
  windowId: string,
  room: WindowRoom | undefined,
): Readonly<Record<string, WindowRoom>> => {
  const { [windowId]: _, ...others } = rooms;
  return room === undefined ? others : { ...others, [windowId]: room };
};
const ALL_ROOM: WindowRoom = { root: null, fit: "all", isSheet: false };

/**
 * Draws the panes of every window through a Workspace each: where each pane goes comes from the window's
 * layout, and what is in them from `children`, which draws one chat with its tabs and says where they go
 * with `WorkspacePane` and `WorkspaceTab`. All chats are in one list here, so that one that moves to
 * another window stays mounted, as do the tabs of a chat while they are in other windows than it.
 */
export function WorkspaceWindows({
  windows,
  children,
}: {
  readonly windows: ReadonlyArray<WorkspaceWindowProps>;
  readonly children: (chat: WindowChat) => ReactNode;
}) {
  const layouts = useWorkspaceLayoutStore((state) => state.layouts);
  const focuses = useWorkspaceLayoutStore((state) => state.focus);
  // `tabWindowOf` reads them too.
  useThreadPopoutStore((state) => state.popouts);
  const [rooms, setRooms] = useState<Readonly<Record<string, WindowRoom>>>({});
  const setRoom = useStableCallback((windowId: string, room: WindowRoom | undefined) =>
    setRooms((last) => withRoom(last, windowId, room)),
  );
  const starts = windows.map((window) => startOf(window, layouts, focuses));
  const pages = new Map(
    useShownPages(starts.flatMap(({ shown, guests }) => [...shown, ...guests])).map((page) => [
      page.thread && workspaceTabId(page.thread),
      page,
    ]),
  );
  const models = starts.map((start) => modelOf(start, layouts, pages, rooms));
  const drawnWindows = useSameWhileEqual(
    Object.fromEntries(models.map(({ window, drawn }) => [window.windowId, drawn])),
  );
  const slots = useChatSlots([...models.flatMap(chatsToDraw), ...guestsToDraw(models)]);

  return (
    <DrawnWindowsContext value={drawnWindows}>
      {models.map((model) => (
        <WorkspaceWindowFrame key={model.window.windowId} model={model} onRoom={setRoom} />
      ))}
      <div className="contents">
        {slots.map(({ key, windowId, paneId, tab, away, tabsOnly }) => {
          const model = models.find(({ window }) => window.windowId === windowId);
          const thread = tab?.data ?? model?.focus?.thread;
          if (model === undefined || thread === undefined) return null;
          const { layout, solo } = model.drawn;
          const chats = chatPanes(layout);
          const focused = !tabsOnly && paneId === model.focus?.paneId;
          const split = chats.length > 1;
          const behindTab = tab !== undefined && !tabsOnly && shownTabIn(layout, paneId) !== tab.id;
          return (
            <WindowScope key={key} windowId={windowId}>
              <ChatPane
                windowId={windowId}
                elements={model.window.elements}
                root={model.drawn.root}
                layout={layout}
                paneId={paneId}
                thread={thread}
                focused={focused}
                split={split}
                solo={solo?.by}
                soloPaneId={solo?.paneId}
                hidden={tabsOnly || behindTab || (solo !== undefined && paneId !== solo.paneId)}
                tabsOnly={tabsOnly}
                besidePanel={hasOpenPanel(model.layout)}
                covered={model.layout.maximizedTabsetId === WORKSPACE_PANES.panel}
                behindTab={behindTab}
                isLinked={model.window.linked !== undefined}
              >
                {children({
                  windowId,
                  threadRef: thread,
                  paneId,
                  focused,
                  split,
                  sharesPane: (chats.find(({ id }) => id === paneId)?.chats.length ?? 0) > 1,
                  away,
                  tabsOnly,
                })}
              </ChatPane>
            </WindowScope>
          );
        })}
      </div>
    </DrawnWindowsContext>
  );
}

type Stored = ReturnType<typeof useWorkspaceLayoutStore.getState>;

/** What a window had last, and the threads that draw in it. */
function startOf(
  window: WorkspaceWindowProps,
  layouts: Stored["layouts"],
  focuses: Stored["focus"],
) {
  const last = layouts[window.windowId] ?? readWindowLayout(window.windowId);
  const lastFocus = focuses[window.windowId];
  const focus = window.linked
    ? resolveChatFocus(last, lastFocus, window.linked)
    : resolveWindowFocus(last, lastFocus);
  const beside = (last === undefined ? [] : chatPanes(last)).flatMap(({ id, tab }) =>
    id === focus?.paneId || tab === undefined ? [] : [tab.data],
  );
  const shown: ReadonlyArray<WorkspaceThread> =
    focus === undefined ? beside : [focus.thread, ...beside];
  const shownIds = new Set(shown.map((thread) => chatIdOf(thread)));
  const guests = (last === undefined ? [] : guestThreads(last)).filter(
    (guest) => !shownIds.has(chatIdOf(guest)),
  );
  return { window, last, focus, shown, guests };
}

const chatIdOf = ({ environmentId, threadId }: WorkspaceThread): string =>
  workspaceTabId({ environmentId, threadId });

function modelOf(
  { window, last, focus, shown, guests }: ReturnType<typeof startOf>,
  layouts: Stored["layouts"],
  pages: ReadonlyMap<string | undefined, ShownPage>,
  rooms: Readonly<Record<string, WindowRoom>>,
): WindowModel {
  const { windowId } = window;
  const pageOf = (role: "chat" | "guest") => (thread: WorkspaceThread) =>
    pageInWindow(pages.get(chatIdOf(thread)) ?? NO_THREAD_PAGE, windowId, role, layouts, (chat) =>
      tabWindowOf(threadRefOf(chat)),
    );
  const [page = NO_THREAD_PAGE, ...others] = shown.map(pageOf("chat"));
  const layout = showPageInLayout(last, page, focus?.paneId, others, guests.map(pageOf("guest")));
  const room = rooms[windowId] ?? ALL_ROOM;
  const shownLayout = hasRoomForTabPanes(room) ? layout : collapseTabPanes(layout);
  const maximized = maximizedPane(shownLayout);
  // Only chats have a switcher, so without several of them all panes stay, however small.
  const alone =
    maximized ??
    (room.fit === "one" && chatPanes(shownLayout).length > 1 ? focus?.paneId : undefined);
  return {
    window,
    last,
    layout,
    focus,
    shownThreads: shown,
    drawn: {
      windowId,
      view: window.view,
      popups: window.popups,
      router: window.router ?? null,
      elements: window.elements,
      root: room.root,
      layout: shownLayout,
      solo:
        alone === undefined
          ? undefined
          : { paneId: alone, by: maximized === undefined ? "narrow" : "maximized" },
    },
  };
}

const hasRoomForTabPanes = ({ isSheet, fit }: WindowRoom): boolean => !isSheet && fit === "all";

const hasOpenPanel = (layout: WorkspaceLayout): boolean =>
  workspaceTabsets(layout).some(({ id, collapsed }) => id === WORKSPACE_PANES.panel && !collapsed);

/** The chats on screen in a window: the one in each pane, or one while a pane has all the room. */
function chatsToDraw({
  window: { windowId },
  drawn,
  focus,
}: WindowModel): ReadonlyArray<ChatToDraw> {
  const chats = chatPanes(drawn.layout);
  // A maximized pane of tabs leaves the chat the user is in mounted behind it.
  const alone = drawn.solo && (focus?.paneId ?? drawn.solo.paneId);
  return chats.flatMap(({ id, tab }) =>
    (tab === undefined && focus === undefined) || (alone !== undefined && id !== alone)
      ? []
      : [
          {
            windowId,
            paneId: id,
            tab,
            away: tab !== undefined && tabWindowOf(threadRefOf(tab.data)) !== windowId,
            tabsOnly: false,
          },
        ],
  );
}

/** The chats that are not on screen while tabs of theirs are in a window without them. */
function guestsToDraw(models: ReadonlyArray<WindowModel>): ReadonlyArray<ChatToDraw> {
  const drawn = new Set(
    models.flatMap(chatsToDraw).flatMap(({ tab, away }) => (tab && !away ? [tab.id] : [])),
  );
  return models.flatMap(({ window: { windowId }, drawn: { layout } }) =>
    guestThreads(layout).flatMap((thread) => {
      const id = chatIdOf(thread);
      if (drawn.has(id)) return [];
      drawn.add(id);
      // It has no pane of its own.
      return [{ windowId, paneId: "", tab: { id, data: thread }, away: false, tabsOnly: true }];
    }),
  );
}

/** Keeps each window's last value for as long as the next one says the same. */
function useSameWhileEqual(
  next: Readonly<Record<string, DrawnWindow>>,
): Readonly<Record<string, DrawnWindow>> {
  const [last, setLast] = useState(next);
  const merged = Object.fromEntries(
    Object.entries(next).map(([windowId, drawn]) => {
      const before = last[windowId];
      return [windowId, before !== undefined && isSameWindow(before, drawn) ? before : drawn];
    }),
  );
  const isSame =
    Object.keys(merged).length === Object.keys(last).length &&
    Object.entries(merged).every(([windowId, drawn]) => last[windowId] === drawn);
  if (isSame) return last;
  setLast(merged);
  return merged;
}

const isSameWindow = (last: DrawnWindow, next: DrawnWindow): boolean =>
  last.view === next.view &&
  last.popups === next.popups &&
  last.router === next.router &&
  last.elements === next.elements &&
  last.root === next.root &&
  // Until a window saves its layout, each render makes another that says the same.
  (last.layout === next.layout || isSameWorkspaceLayout(last.layout, next.layout)) &&
  last.solo?.paneId === next.solo?.paneId &&
  last.solo?.by === next.solo?.by;

/** The panes of one window, and what it keeps of them. */
function WorkspaceWindowFrame({
  model: { window: own, last, layout, focus, shownThreads, drawn },
  onRoom,
}: {
  readonly model: WindowModel;
  readonly onRoom: (windowId: string, room: WindowRoom | undefined) => void;
}) {
  return (
    <OwnerWindowContext value={own.view}>
      <PortalContainerContext value={own.popups}>
        {createPortal(
          <WorkspaceWindowRow
            windowId={own.windowId}
            elements={own.elements}
            linked={own.linked}
            last={last}
            layout={layout}
            shownLayout={drawn.layout}
            soloPaneId={drawn.solo?.paneId}
            focus={focus}
            threads={shownThreads}
            onGoToChat={own.onGoToChat}
            onEmpty={own.onEmpty}
            onRoom={onRoom}
          />,
          own.mount,
        )}
      </PortalContainerContext>
    </OwnerWindowContext>
  );
}

function WorkspaceWindowRow({
  windowId,
  elements,
  linked,
  last,
  layout,
  shownLayout,
  soloPaneId,
  focus,
  threads,
  onGoToChat,
  onEmpty,
  onRoom,
}: Pick<WindowModel, "last" | "layout" | "focus"> &
  Pick<WorkspaceWindowProps, "windowId" | "elements" | "linked" | "onGoToChat" | "onEmpty"> & {
    readonly shownLayout: WorkspaceLayout;
    readonly soloPaneId: string | undefined;
    readonly threads: ReadonlyArray<WorkspaceThread>;
    readonly onRoom: (windowId: string, room: WindowRoom | undefined) => void;
  }) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const lastFocus = useWorkspaceLayoutStore((state) => state.focus[windowId]);
  const shownThreads = useStableCallback(() => threads);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- saves the layout this window shows, which the next one to open with this id starts from. After the paint: a render here would hold up opening a thread
  useEffect(() => {
    // Tabs can have moved or opened since this was drawn, and then the window draws that next.
    if (readWindowLayout(windowId) !== last) return;
    saveWindowLayout(windowId, layout);
    for (const thread of [...shownThreads(), ...guestThreads(layout)]) {
      recordTabPlaces(threadRefOf(thread));
    }
  }, [last, layout, shownThreads, windowId]);

  const isEmpty = linked === undefined && last !== undefined && isEmptyWindow(layout);
  const close = useStableCallback(() => onEmpty?.());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the native window once what it showed is drawn elsewhere
  useEffect(() => {
    if (isEmpty) close();
  }, [close, isEmpty]);

  const focusedPaneId = focus?.paneId;
  const linkFollows =
    focus !== undefined && linked !== undefined && chatIdOf(focus.thread) !== chatIdOf(linked);
  const leaving = linkFollows ? lastFocus?.leaving : undefined;
  const goToChat = useStableCallback(() => {
    if (linkFollows) onGoToChat?.(focus.thread, { opened: lastFocus?.opened === true });
  });
  const focusedTabId = focus && chatIdOf(focus.thread);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remembers the pane the user is in, and has the window's link follow them there
  useEffect(() => {
    if (focusedPaneId === undefined) return;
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

  const fit = usePanesFit(windowId, root, layout, focus?.thread);
  const isSheet = useRightPanelSheetLayout();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the host what the window has room for, which only the page itself can say. Before the paint, so no frame shows panes that do not fit
  useLayoutEffect(
    () => onRoom(windowId, { root, fit, isSheet }),
    [fit, isSheet, onRoom, root, windowId],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a window that opens again with this id measures itself anew
  useLayoutEffect(() => () => onRoom(windowId, undefined), [onRoom, windowId]);
  const hasRoom = hasRoomForTabPanes({ root, fit, isSheet });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells where tabs are on screen to what opens and moves them
  useEffect(() => {
    const [focused, ...others] = shownThreads().map(threadRefOf);
    // A sheet would cover the chat.
    followRoom(windowId, focused, { hasRoom, opensPanel: !isSheet });
    for (const thread of focused ? [focused, ...others] : []) recordTabPlaces(thread);
  }, [hasRoom, isSheet, shownThreads, windowId]);
  const shownChats = chatPanes(shownLayout)
    .flatMap(({ id, tab }) =>
      tab !== undefined && (soloPaneId === undefined || id === soloPaneId) ? [tab.id] : [],
    )
    .join(" ");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells toasts, notifications and panels which chats are on screen for as long as they are
  useEffect(
    () => publishShownChats(windowId, shownChats === "" ? [] : shownChats.split(" ")),
    [shownChats, windowId],
  );

  return (
    <div
      ref={setRoot}
      className={ROW_CLASS_NAME}
      data-workspace-window={windowId}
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
      />
      <ElementPlace element={elements.parking} />
      <TabDragGhost />
    </div>
  );
}

/**
 * What a part of the app needs around it to work in a window. The same providers are there for every
 * window, so a part that moves to another one stays mounted.
 */
function WindowScope({
  windowId,
  children,
}: {
  readonly windowId: string;
  readonly children: ReactNode;
}) {
  const own = useRouter({ warn: false });
  const drawn = use(DrawnWindowsContext)[windowId];
  const isExtra = drawn !== undefined && drawn.view !== window;
  return (
    <RouterContextProvider router={drawn?.router ?? own}>
      <OwnerWindowContext value={isExtra ? drawn.view : null}>
        <PortalContainerContext value={isExtra ? drawn.popups : undefined}>
          <SidebarScope inLayout={!isExtra}>
            <SharedTooltipProvider>{children}</SharedTooltipProvider>
          </SidebarScope>
        </PortalContainerContext>
      </OwnerWindowContext>
    </RouterContextProvider>
  );
}

function WorkspacePanes({
  windowId,
  elements,
  layout,
  soloPaneId,
}: {
  readonly windowId: string;
  readonly elements: WorkspaceElements;
  readonly layout: WorkspaceLayout;
  /** The one pane on screen of several. */
  readonly soloPaneId: string | undefined;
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
    if (handle !== null && !isSameWorkspaceLayout(handle.getModel(), model)) handle.setModel(model);
  }, [layout]);
  const onModelChanged = useStableCallback(() => setArrangement((count) => count + 1));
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
  return (
    <WorkspaceIdContext value={windowId}>
      <WorkspaceElementsContext value={elements}>
        <Workspace
          className="min-h-0 min-w-0 flex-1"
          classNames={CLASS_NAMES}
          defaultModel={initialModel}
          // Tabs, chats and the lines between them are moved by the app, in the layout.
          disabled
          elementRef={workspaceElement}
          onModelChanged={onModelChanged}
          renderSeparator={renderDivider}
          renderTab={renderNothing}
          renderTabContent={renderNothing}
          renderTabsetToolbar={renderPaneAnchor}
          workspaceRef={handleRef}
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

/** Names a place of a window for the tabs that draw there. Two windows can have panes of the same id. */
export const tabsPlace = ({
  windowId,
  paneId,
}: {
  readonly windowId: string;
  readonly paneId: string;
}): string => `${windowId} ${paneId}`;

/** For what draws in a pane of `windowId`, which need not be the window of its chat. */
function PaneScope({
  windowId,
  children,
}: {
  readonly windowId: string;
  readonly children: ReactNode;
}) {
  const own = useWorkspaceWindow();
  const drawn = use(DrawnWindowsContext)[windowId];
  const value =
    own === null || drawn === undefined || own.windowId === windowId
      ? own
      : { ...own, windowId, elements: drawn.elements, root: drawn.root };
  return (
    <WindowScope windowId={windowId}>
      <WorkspaceWindowContext value={value}>{children}</WorkspaceWindowContext>
    </WindowScope>
  );
}

/** A pane of tabs without a chat. What it draws stays mounted wherever the pane goes. */
export function WorkspaceTabPane({
  windowId,
  paneId,
  children,
}: {
  readonly windowId: string;
  readonly paneId: string;
  readonly children: ReactNode;
}) {
  const elements = use(DrawnWindowsContext)[windowId]?.elements;
  const [element] = useState(() => elements?.createTabPane());
  if (elements === undefined || element === undefined) return null;
  return (
    <>
      {/* First, so the content is in the page when it measures itself. */}
      <ElementAnchor
        element={element}
        place={paneId}
        show={elements.showPane}
        discard={elements.discard}
      />
      {createPortal(<PaneScope windowId={windowId}>{children}</PaneScope>, element)}
    </>
  );
}

/** Where the tabs of a place draw, such as those of a pane. */
export function TabsPlace({ place }: { readonly place: string }) {
  const elements = useWorkspaceWindow()?.elements;
  return (
    <div
      className="contents"
      data-tabs-place
      ref={(host) => (host ? elements?.placeTabs(place, host) : undefined)}
    />
  );
}

/** Draws tabs at a place of a window, and stays mounted when they go to another. Key it by its content. */
export function WorkspaceTab({
  windowId,
  place,
  children,
}: {
  readonly windowId: string;
  readonly place: string;
  readonly children: ReactNode;
}) {
  const elements = useWorkspaceWindow()?.elements;
  const [element] = useState(() => elements?.createTab());
  if (elements === undefined || element === undefined) return children;
  return (
    <>
      {/* First, so the content is in the page when it measures itself. */}
      <ElementAnchor
        element={element}
        place={place}
        show={elements.showTab}
        discard={elements.discard}
      />
      {createPortal(<PaneScope windowId={windowId}>{children}</PaneScope>, element)}
    </>
  );
}

function ElementAnchor({
  element,
  place,
  show,
  discard,
}: {
  readonly element: HTMLElement;
  readonly place: string;
  readonly show: (place: string, element: HTMLElement) => () => void;
  readonly discard: (element: HTMLElement) => void;
}) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- puts the element where the window's layout has what it draws
  useLayoutEffect(() => show(place, element), [element, place, show]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes the element out of the page with the content it draws
  useLayoutEffect(() => () => discard(element), [discard, element]);
  return null;
}
