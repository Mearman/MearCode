import {
  CHAT_COLUMN,
  chatPanesFit,
  WORKSPACE_PANES,
  type WorkspaceLayout,
  type WorkspaceThread,
} from "@t3tools/client-runtime/workspace-layout";
import { collapseTabPanes } from "@t3tools/client-runtime/workspace-tabs";
import { useLayoutEffect, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { leavesPanelClosed, saveChatsRoom, threadRefOf } from "~/threadTabs";

/**
 * What the window has room for: every pane, or only the chats, with the other panes' tabs in the
 * panel, or only one chat.
 */
export type PanesFit = "all" | "chats" | "one";

export function usePanesFit(
  windowId: string,
  root: HTMLElement | null,
  layout: WorkspaceLayout,
  /** The chat the user is in, whose panel it is. */
  thread: WorkspaceThread | undefined,
): PanesFit {
  const [fit, setFit] = useState<PanesFit>("all");
  const measure = useStableCallback(() => {
    const column = root?.querySelector(`[data-split-id="${CHAT_COLUMN}"]`);
    if (!column) return;
    const drawer = column.querySelector(`[data-tabset-id="${WORKSPACE_PANES.terminal}"]`);
    const { width, height } = column.getBoundingClientRect();
    // A maximized panel covers the chats for now, which says nothing about their room.
    if (width === 0) return;
    const drawerHeight = drawer?.getBoundingClientRect().height ?? 0;
    const room = { width, height: height - drawerHeight };
    const panel = root?.querySelector(`[data-tabset-id="${WORKSPACE_PANES.panel}"]`);
    const panelWidth = panel?.getBoundingClientRect().width ?? 0;
    saveChatsRoom(windowId, { ...room, panelWidth, drawerHeight });
    setFit(
      chatPanesFit(layout, {
        ...room,
        width:
          width +
          (thread === undefined || leavesPanelClosed(windowId, layout, threadRefOf(thread))
            ? panelWidth
            : 0),
      })
        ? "all"
        : chatPanesFit(collapseTabPanes(layout), room)
          ? "chats"
          : "one",
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the room the chats have, which the window, the sidebar, the panel and the drawer change
  useLayoutEffect(() => {
    const column = root?.querySelector(`[data-split-id="${CHAT_COLUMN}"]`);
    if (!column) return;
    const drawer = column.querySelector(`[data-tabset-id="${WORKSPACE_PANES.terminal}"]`);
    return observeResize(drawer ? [column, drawer] : [column], measure);
  }, [measure, root]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- another layout needs another amount of room
  useLayoutEffect(
    () => measure(),
    [
      // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The stable callback reads the layout.
      layout,
      measure,
    ],
  );
  return fit;
}
