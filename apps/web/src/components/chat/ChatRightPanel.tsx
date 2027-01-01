import { WORKSPACE_PANES } from "@t3tools/client-runtime/workspace-layout";
import type { ReactNode, Ref } from "react";

import { usePreviewPanelInlineSize } from "../../hooks/usePreviewPanelInlineSize";
import type { ThreadRightPanelState } from "../../rightPanelStore";
import { usePaneTabs } from "../../workspaceSurfaces";
import { RightPanelSheet } from "../RightPanelSheet";
import type { RightPanelTabsHandle } from "../RightPanelTabs";
import { TabsPlace, WorkspacePane } from "../workspace/WorkspaceWindow";
import { useWorkspaceWindow } from "../workspace/workspaceWindowContext";
import { type ChatTabStripProps, PaneTabStrip } from "./ChatTabPanes";

interface ChatRightPanelProps {
  readonly ref: Ref<RightPanelTabsHandle>;
  readonly strip: ChatTabStripProps;
  /** The panel's state as it is drawn, which outlives the thread's own while the panel closes. */
  readonly panel: ThreadRightPanelState | null;
  readonly open: boolean;
  readonly sheet: boolean;
  readonly maximized: boolean;
  readonly layoutControls: ReactNode;
  readonly workspaceLayoutElement: HTMLElement | null;
  readonly widthStorageKey: string | undefined;
  readonly sheetAnimationDurationMs: number;
  readonly onCloseSheet: () => void;
  /** What the sheet's tabs show. Inline it is drawn with the other panes of the chat. */
  readonly sheetContent: ReactNode;
}

/**
 * The right panel, inline beside the chat column or as a sheet on narrow
 * layouts. Resize drag width and browser preview session state live here rather
 * than in ChatView so frequent updates stay localized to the panel.
 */
export function ChatRightPanel(props: ChatRightPanelProps) {
  const workspaceWindow = useWorkspaceWindow();
  const pane = usePaneTabs(props.strip.threadRef, props.panel).find(
    ({ paneId }) => paneId === WORKSPACE_PANES.panel,
  );
  const inlineSize = usePreviewPanelInlineSize({
    container: props.workspaceLayoutElement,
    widthStorageKey: props.widthStorageKey,
  });
  if (pane === undefined) return null;
  const tabs = { ...props.strip, ref: props.ref, pane, open: props.open, inlineSize };
  if (!props.sheet) {
    return (
      <WorkspacePane paneId="panel" window={workspaceWindow} className="contents">
        <PaneTabStrip {...tabs} mode="inline" maximized={props.maximized}>
          <TabsPlace place={WORKSPACE_PANES.panel} />
        </PaneTabStrip>
      </WorkspacePane>
    );
  }
  return (
    <RightPanelSheet
      animationDurationMs={props.sheetAnimationDurationMs}
      open={props.open}
      onClose={props.onCloseSheet}
    >
      <PaneTabStrip {...tabs} mode="sheet" layoutControls={props.layoutControls}>
        <TabsPlace place={WORKSPACE_PANES.panel} />
        {props.sheetContent}
      </PaneTabStrip>
    </RightPanelSheet>
  );
}
