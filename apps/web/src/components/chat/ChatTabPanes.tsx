import {
  isChatPaneId,
  isHomePaneId,
  WORKSPACE_PANES,
} from "@t3tools/client-runtime/workspace-layout";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { Maximize2Icon, MessageSquareIcon, Minimize2Icon, XIcon } from "lucide-react";
import { type ComponentProps, use } from "react";

import { previewRuntimeTabId } from "../../browser/previewRuntimeTabId";
import { useThreadPreviewState } from "../../previewStateStore";
import {
  selectActiveRightPanelSurface,
  type ThreadRightPanelState,
  useRightPanelStore,
} from "../../rightPanelStore";
import { useEnvironmentScope } from "../../state/session";
import {
  moveTabs,
  registerStripSelection,
  showChatInPane,
  toggleTabPaneMaximized,
} from "../../threadTabs";
import { type PaneTabs, usePaneContents, usePaneTabs } from "../../workspaceSurfaces";
import { cn } from "~/lib/utils";
import { tabAreaName, workspaceAreaProps } from "~/lib/workspaceFocus";
import { drawerPlace } from "../PersistentThreadTerminals";
import { RightPanelTabs, type RightPanelTabsProps } from "../RightPanelTabs";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { TabsPlace, WorkspaceTab, WorkspaceTabPane } from "../workspace/WorkspaceWindow";
import { PaneCornersContext, useWorkspaceWindow } from "../workspace/workspaceWindowContext";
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
  const { paneId, surfaces, selected } = pane;
  const close = props.onCloseSelectedSurfaces;
  const indexOf = (surfaceId: string) => surfaces.findIndex(({ id }) => id === surfaceId);
  return (
    <RightPanelTabs
      {...props}
      ref={(handle) =>
        handle === null
          ? undefined
          : registerStripSelection(threadRef, paneId, handle.closeSelectedTabs)
      }
      pane={{ threadRef, paneId, ...(corners ? { corners } : {}) }}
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

/** The panes of tabs among the chats, and the tabs beside a chat in the chat's own pane. */
export function ChatTabPanes({
  strip,
  chatTitle,
}: {
  readonly strip: ChatTabStripProps;
  readonly chatTitle: string;
}) {
  const panes = usePaneTabs(strip.threadRef).filter(({ paneId }) => !isHomePaneId(paneId));
  const corners = use(PaneCornersContext);
  const besidePanel = useWorkspaceWindow()?.chat.besidePanel === true;
  return panes.map((pane) => (
    <WorkspaceTabPane key={pane.paneId} paneId={pane.paneId}>
      <ChatTabPane
        strip={strip}
        pane={pane}
        chatTitle={chatTitle}
        corners={{
          left: corners.left === pane.paneId,
          right: corners.right === pane.paneId && !besidePanel,
          top: corners.top.includes(pane.paneId),
        }}
      />
    </WorkspaceTabPane>
  ));
}

function ChatTabPane({
  strip,
  pane,
  chatTitle,
  corners,
}: {
  readonly strip: ChatTabStripProps;
  readonly pane: PaneTabs;
  readonly chatTitle: string;
  readonly corners: PaneCorners;
}) {
  const gt = useGT();
  const { threadRef } = strip;
  const isChats = isChatPaneId(pane.paneId);
  const isMaximized = useWorkspaceWindow()?.chat.solo === "maximized";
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
      leadingTab={
        isChats ? (
          <button
            type="button"
            aria-pressed={showsChat}
            className={cn(
              "flex h-6 max-w-36 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-xs [-webkit-app-region:no-drag]",
              showsChat
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
            )}
            onClick={() => showChatInPane(threadRef)}
          >
            <MessageSquareIcon className="size-3 shrink-0" />
            <span className="truncate" dir="auto">
              {chatTitle}
            </span>
          </button>
        ) : null
      }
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
                onClick={() => toggleTabPaneMaximized(threadRef, pane.paneId)}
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
      <TabsPlace place={pane.paneId} />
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
  return usePaneContents(threadRef, panes).map(({ key, paneId, surfaces, selected }) => {
    const surface = selected?.kind === "terminal" ? null : selected;
    return (
      <WorkspaceTab
        key={key}
        place={paneId === WORKSPACE_PANES.terminal ? drawerPlace(threadRef) : paneId}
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
