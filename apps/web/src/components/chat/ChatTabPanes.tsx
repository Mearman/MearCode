import {
  chatPaneOf,
  isChatPaneId,
  isHomePaneId,
  WORKSPACE_PANES,
  workspaceTabsets,
} from "@t3tools/client-runtime/workspace-layout";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { Maximize2Icon, Minimize2Icon, XIcon } from "lucide-react";
import { type ComponentProps, use } from "react";

import { previewRuntimeTabId } from "../../browser/previewRuntimeTabId";
import { useThreadPreviewState } from "../../previewStateStore";
import {
  selectActiveRightPanelSurface,
  type ThreadRightPanelState,
  useRightPanelStore,
} from "../../rightPanelStore";
import { useEnvironmentScope } from "../../state/session";
import { moveTabs, registerStripSelection, toggleTabPaneMaximized } from "../../threadTabs";
import { type PaneTabs, usePaneContents, usePaneTabs } from "../../workspaceSurfaces";
import { cn } from "~/lib/utils";
import { tabAreaName, workspaceAreaProps } from "~/lib/workspaceFocus";
import { drawerPlace } from "../PersistentThreadTerminals";
import { RightPanelTabs, type RightPanelTabsProps } from "../RightPanelTabs";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { paneCorners } from "../workspace/ChatPane";
import { PaneGrip } from "../workspace/PaneGrip";
import { TabsPlace, tabsPlace, WorkspaceTab, WorkspaceTabPane } from "../workspace/WorkspaceWindow";
import { ChatTabs } from "../workspace/ChatTabs";
import { DrawnWindowsContext, useWorkspaceWindow } from "../workspace/workspaceWindowContext";
import { BackgroundThreadContext } from "./backgroundThread";
import { ThreadRightPanelSurfaceContent } from "./ThreadWorkspaceReaders";

/** The parts of a strip that differ from pane to pane. */
type PaneStripProps = Pick<
  RightPanelTabsProps,
  | "mode"
  | "open"
  | "inlineSize"
  | "maximized"
  | "layoutControls"
  | "leadingTab"
  | "renderFrame"
  | "children"
>;

/** What the tabs of a chat can do, which is the same in every pane. */
export type ChatTabStripProps = Omit<
  RightPanelTabsProps,
  | keyof PaneStripProps
  | "ref"
  | "previewSessions"
  | "desktopByTabId"
  | "previewRuntimeTabId"
  | "widthStorageKey"
  | "surfaces"
  | "activeSurfaceId"
  | "onCloseOtherSurfaces"
  | "onCloseSurfacesToRight"
  | "onCloseAllSurfaces"
  | "onMoveSurfaces"
  | "pane"
> & { readonly threadRef: ScopedThreadRef };

type PaneCorners = NonNullable<NonNullable<RightPanelTabsProps["pane"]>["corners"]>;

/** The tabs of one pane. Closing others and moving among them stays in the pane. */
export function PaneTabStrip({
  threadRef,
  pane,
  corners,
  ...props
}: ChatTabStripProps &
  PaneStripProps & { readonly pane: PaneTabs; readonly corners?: PaneCorners }) {
  const previewState = useThreadPreviewState(threadRef);
  const { windowId, paneId, surfaces, selected } = pane;
  const close = props.onCloseSelectedSurfaces;
  const indexOf = (surfaceId: string) => surfaces.findIndex(({ id }) => id === surfaceId);
  return (
    <RightPanelTabs
      {...props}
      ref={(handle) =>
        handle === null
          ? undefined
          : registerStripSelection(threadRef, pane, handle.closeSelectedTabs)
      }
      pane={{
        threadRef,
        windowId,
        paneId,
        ...(corners ? { corners } : {}),
      }}
      leadingTab={
        <>
          {surfaces.length === 0 && !props.leadingTab ? null : (
            <PaneGrip
              windowId={windowId}
              paneId={paneId}
              threadRef={threadRef}
              count={Math.max(surfaces.length, 1)}
            />
          )}
          {props.leadingTab}
        </>
      }
      surfaces={surfaces}
      activeSurfaceId={selected?.id ?? null}
      previewSessions={previewState.sessions}
      desktopByTabId={previewState.desktopByTabId}
      previewRuntimeTabId={(tabId) =>
        previewRuntimeTabId(threadRef, previewState.serverEpoch, tabId)
      }
      onCloseOtherSurfaces={(surface) => close(surfaces.filter(({ id }) => id !== surface.id))}
      onCloseSurfacesToRight={(surface) => close(surfaces.slice(indexOf(surface.id) + 1))}
      onCloseAllSurfaces={() => close(surfaces)}
      onMoveSurfaces={(ids, targetId) => {
        const moving = surfaces.filter(({ id }) => ids.includes(id));
        const others = surfaces.filter(({ id }) => !ids.includes(id));
        const isLater = surfaces.findIndex(({ id }) => ids.includes(id)) < indexOf(targetId);
        const index = others.findIndex(({ id }) => id === targetId) + Number(isLater);
        moveTabs(threadRef, moving, { to: "pane", paneId, index });
      }}
    />
  );
}

/**
 * The panes of tabs among the chats, in every window that has any, and the tabs of the chat's own pane:
 * the chats that share it, and the chat's other tabs there.
 */
export function ChatTabPanes({ strip }: { readonly strip: ChatTabStripProps }) {
  const windows = use(DrawnWindowsContext);
  const workspaceWindow = useWorkspaceWindow();
  const windowId = workspaceWindow?.windowId ?? "";
  const layout = windows[windowId]?.layout;
  const own = workspaceWindow?.chat.tabsOnly
    ? undefined
    : layout && chatPaneOf(layout, strip.threadRef);
  const placed = usePaneTabs(strip.threadRef).filter(({ paneId }) => !isHomePaneId(paneId));
  // A pane with several chats has a strip for them, whether or not this one has other tabs there.
  const panes =
    own !== undefined && own.chats.length > 1 && !placed.some(({ paneId }) => paneId === own.id)
      ? [{ windowId, paneId: own.id, surfaces: [], selected: null }, ...placed]
      : placed;
  return panes.flatMap((pane) => {
    const drawn = windows[pane.windowId];
    if (drawn === undefined) return [];
    const corners = paneCorners(drawn.layout, drawn.solo?.paneId);
    const besidePanel = workspaceTabsets(drawn.layout).some(
      ({ id, collapsed }) => id === WORKSPACE_PANES.panel && !collapsed,
    );
    return (
      <WorkspaceTabPane key={tabsPlace(pane)} windowId={pane.windowId} paneId={pane.paneId}>
        <ChatTabPane
          strip={strip}
          pane={pane}
          isMaximized={drawn.solo?.by === "maximized"}
          corners={{
            left: corners.left === pane.paneId,
            right: corners.right === pane.paneId && !besidePanel,
            top: corners.top.includes(pane.paneId),
          }}
        />
      </WorkspaceTabPane>
    );
  });
}

function ChatTabPane({
  strip,
  pane,
  isMaximized,
  corners,
}: {
  readonly strip: ChatTabStripProps;
  readonly pane: PaneTabs;
  readonly isMaximized: boolean;
  readonly corners: PaneCorners;
}) {
  const gt = useGT();
  const { threadRef } = strip;
  const isChats = isChatPaneId(pane.paneId);
  const maximizeLabel = isMaximized ? gt`Show all panes` : gt`Maximize pane`;
  // The chat is drawn below its tabs, and only covered by what one of them shows.
  const showsChat = isChats && pane.selected === null;
  return (
    <PaneTabStrip
      {...strip}
      pane={pane}
      corners={corners}
      mode="embedded"
      open
      leadingTab={isChats ? <ChatTabs paneId={pane.paneId} showsChat={showsChat} /> : null}
      layoutControls={
        isChats ? null : (
          <SharedTooltipTrigger
            label={maximizeLabel}
            side="bottom"
            render={
              <Button
                className="[-webkit-app-region:no-drag]"
                variant="ghost-muted"
                size="icon-xs"
                aria-label={maximizeLabel}
                onClick={() => toggleTabPaneMaximized(threadRef, pane)}
              />
            }
          >
            {isMaximized ? <Minimize2Icon /> : <Maximize2Icon />}
          </SharedTooltipTrigger>
        )
      }
      renderFrame={({ tabs, content }) => (
        <div
          {...(showsChat
            ? {}
            : workspaceAreaProps(tabAreaName(pane.paneId), 4, gt`Workspace panel`))}
          data-workspace-focus-key={`panel:${threadRef.environmentId}:${pane.selected?.id}`}
          className={cn(
            "flex min-w-0 flex-col bg-background",
            showsChat ? "shrink-0" : "min-h-0 flex-1",
          )}
        >
          {tabs}
          {showsChat ? null : content}
        </div>
      )}
    >
      <TabsPlace place={tabsPlace(pane)} />
    </PaneTabStrip>
  );
}

/** The tabs of the drawer, with the button that hides it. */
export function DrawerTabs({
  strip,
  onNewTerminal,
  onHide,
  hideShortcutLabel,
}: {
  readonly strip: ChatTabStripProps;
  readonly onNewTerminal: () => void;
  readonly onHide: () => void;
  readonly hideShortcutLabel: string | undefined;
}) {
  const gt = useGT();
  const canOperate = useEnvironmentScope(strip.threadRef.environmentId, AuthTerminalOperateScope);
  const pane = usePaneTabs(strip.threadRef).find(
    ({ paneId }) => paneId === WORKSPACE_PANES.terminal,
  );
  if (pane === undefined) return null;
  return (
    <PaneTabStrip
      {...strip}
      pane={pane}
      mode="embedded"
      open
      onAddTerminal={onNewTerminal}
      layoutControls={
        <SharedTooltipTrigger
          label={
            hideShortcutLabel
              ? gt`Hide Terminal (${{ shortcut: hideShortcutLabel }})`
              : gt`Hide Terminal`
          }
          side="bottom"
          render={
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt`Hide Terminal`}
              onClick={onHide}
            />
          }
        >
          <XIcon />
        </SharedTooltipTrigger>
      }
      renderFrame={({ tabs }) => (
        <>
          {tabs}
          {pane.surfaces.length > 0 ? null : (
            <div
              data-tab-pane={pane.paneId}
              className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-4 py-6 text-center text-sm text-muted-foreground"
            >
              <p>
                <T>No terminal sessions for this thread yet.</T>
              </p>
              <Button size="xs" variant="outline" onClick={onNewTerminal} disabled={!canOperate}>
                {gt`New Terminal`}
              </Button>
            </div>
          )}
        </>
      )}
    >
      {null}
    </PaneTabStrip>
  );
}

export type ChatTabContentProps = Omit<
  ComponentProps<typeof ThreadRightPanelSurfaceContent>,
  "surface" | "surfaces" | "takesShortcuts" | "visible"
>;

/**
 * Draws what the tabs of a chat show, but for its terminals, each in the pane its tab is in. They are
 * in one list outside those panes, so a tab stays mounted when it moves, and while its pane does.
 */
export function ChatTabContents({
  content,
  panel,
  panelPresent,
  panelVisible,
  draws,
}: {
  readonly content: ChatTabContentProps;
  /** The panel's state as it is drawn, which outlives the thread's own while the panel closes. */
  readonly panel: ThreadRightPanelState | null;
  readonly panelPresent: boolean;
  readonly panelVisible: boolean;
  /** A sheet draws its own content, so that a press in a menu of it is no press outside the sheet. */
  readonly draws: "every-pane" | "the-sheet" | "all-but-the-sheet";
}) {
  const { threadRef } = content;
  const background = use(BackgroundThreadContext);
  const userSurfaceId = useRightPanelStore(
    (state) => selectActiveRightPanelSurface(state.byThreadKey, threadRef)?.id,
  );
  const panes = usePaneTabs(threadRef, panel).filter(({ paneId }) =>
    paneId === WORKSPACE_PANES.panel
      ? panelPresent && draws !== "all-but-the-sheet"
      : draws !== "the-sheet",
  );
  return usePaneContents(threadRef, panes).map(({ key, windowId, paneId, surfaces, selected }) => {
    const surface = selected?.kind === "terminal" ? null : selected;
    return (
      <WorkspaceTab
        key={key}
        windowId={windowId}
        place={
          paneId === WORKSPACE_PANES.terminal
            ? drawerPlace(threadRef)
            : tabsPlace({ windowId, paneId })
        }
      >
        <ThreadRightPanelSurfaceContent
          {...content}
          surface={surface}
          surfaces={surfaces}
          takesShortcuts={!background && surface !== null && surface.id === userSurfaceId}
          visible={paneId === WORKSPACE_PANES.panel ? panelVisible : true}
        />
      </WorkspaceTab>
    );
  });
}
