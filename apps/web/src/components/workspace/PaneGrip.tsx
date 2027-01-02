import { workspaceTabsets } from "@t3tools/client-runtime/workspace-layout";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { GripVerticalIcon } from "lucide-react";

import { contextMenuSourceOf } from "~/contextMenuSource";
import type { MovedTabs } from "~/extraWindows";
import { readLocalApi } from "~/localApi";
import { useQuietThreadShell } from "~/state/entities";
import { threadPopoutsSupported } from "~/threadPopoutStore";
import { threadRefOf } from "~/threadTabs";

import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { runWindowMove, windowMoveMenu } from "./tabMoves";
import { useTabDragSource } from "./useTabDragSource";
import { useDrawnWindow, useWorkspaceWindow } from "./workspaceWindowContext";

/**
 * What a whole pane is dragged by, with all its tabs, and a menu of the other windows it can go to. Only
 * the desktop app has other windows.
 */
export function PaneGrip({
  windowId,
  paneId,
  threadRef,
  count,
}: {
  readonly windowId: string;
  readonly paneId: string;
  /** The thread whose tabs it has, or the chat it shows. */
  readonly threadRef: ScopedThreadRef;
  /** How many tabs it has. */
  readonly count: number;
}) {
  const gt = useGT();
  const title = useQuietThreadShell(threadRef)?.title || gt`New thread`;
  const moved: MovedTabs = { kind: "pane", windowId, paneId, threadRef };
  const dragSource = useTabDragSource(() => ({ moved, title, count }));
  if (!threadPopoutsSupported) return null;
  const openMenu = async (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const items = windowMoveMenu(moved, gt).map((item) => ({ ...item, separatorBefore: false }));
    const { left, bottom } = event.currentTarget.getBoundingClientRect();
    if (items.length === 0) return;
    const action = await readLocalApi()?.contextMenu.show(
      items,
      { x: left, y: bottom },
      contextMenuSourceOf(event),
    );
    if (action) runWindowMove(moved, action);
  };
  const label = gt`Move pane`;
  return (
    <SharedTooltipTrigger
      label={gt`Drag to move this pane, also to another window. Click for a menu.`}
      side="bottom"
      render={
        <button
          type="button"
          aria-label={label}
          aria-haspopup="menu"
          data-pane-grip
          className="flex h-6 w-3.5 shrink-0 cursor-grab touch-none items-center justify-center rounded-sm text-muted-foreground opacity-40 hover:bg-accent hover:opacity-100 focus-visible:opacity-100 active:cursor-grabbing [-webkit-app-region:no-drag]"
          onClick={(event) => void openMenu(event)}
          onContextMenu={(event) => void openMenu(event)}
          {...dragSource}
        />
      }
    >
      <GripVerticalIcon className="size-3.5" />
    </SharedTooltipTrigger>
  );
}

/** The grip of a chat that is alone in its pane, which then has no strip of tabs. */
export function ChatPaneGrip() {
  const workspaceWindow = useWorkspaceWindow();
  const layout = useDrawnWindow()?.layout;
  const pane =
    layout && workspaceTabsets(layout).find(({ id }) => id === workspaceWindow?.chat.paneId);
  const [tab, ...others] = pane?.tabs ?? [];
  if (workspaceWindow === null || tab === undefined || others.length > 0) return null;
  return (
    <PaneGrip
      windowId={workspaceWindow.windowId}
      paneId={workspaceWindow.chat.paneId}
      threadRef={threadRefOf(tab.data)}
      count={1}
    />
  );
}
