import {
  CLOSED_PANE,
  type ShownPage,
  type WorkspaceThread,
} from "@t3tools/client-runtime/workspace-layout";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useShallow } from "zustand/react/shallow";

import { useThreadPopoutStore } from "~/threadPopoutStore";
import { threadRefOf } from "~/threadTabs";
import { popoutWorkspaceWindowId } from "~/workspaceLayoutStore";
import { useShownPages } from "~/workspaceSurfaces";

/** What the chats of a window have open in it. A thread in a window of its own has its tabs there. */
export function useWindowPages(
  windowId: string,
  threads: ReadonlyArray<WorkspaceThread>,
): ReadonlyArray<ShownPage> {
  const poppedOut = useThreadPopoutStore(
    useShallow(({ popouts }) => popouts.map(({ key }) => key)),
  );
  return useShownPages(threads).map((page, index) => {
    const key = scopedThreadKey(threadRefOf(threads[index]!));
    return poppedOut.includes(key) && popoutWorkspaceWindowId(key) !== windowId
      ? { thread: page.thread, panel: CLOSED_PANE, terminal: CLOSED_PANE }
      : page;
  });
}
