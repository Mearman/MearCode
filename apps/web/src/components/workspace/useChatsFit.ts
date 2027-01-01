import {
  CHAT_COLUMN,
  chatPanesFit,
  WORKSPACE_PANES,
  type WorkspaceLayout,
} from "@t3tools/client-runtime/workspace-layout";
import { useLayoutEffect, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";

/** Whether the window has room for all its chats beside each other. */
export function useChatsFit(root: HTMLElement | null, layout: WorkspaceLayout): boolean {
  const [fit, setFit] = useState(true);
  const measure = useStableCallback(() => {
    const column = root?.querySelector(`[data-split-id="${CHAT_COLUMN}"]`);
    if (!column) return;
    const drawer = column.querySelector(`[data-tabset-id="${WORKSPACE_PANES.terminal}"]`);
    const { width, height } = column.getBoundingClientRect();
    // A maximized panel covers the chats for now, which says nothing about their room.
    if (width === 0) return;
    setFit(
      chatPanesFit(layout, {
        width,
        height: height - (drawer?.getBoundingClientRect().height ?? 0),
      }),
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
