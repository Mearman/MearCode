import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EMPTY_WINDOW_LAYOUT, giveChat } from "@t3tools/client-runtime/workspace-windows";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { type ThreadPopout, useThreadPopoutStore } from "../src/threadPopoutStore";
import { useWorkspaceLayoutStore } from "../src/workspaceLayoutStore";

/** Lists a window that shows a thread's chat, without opening one. Closes it when disposed. */
export function listExtraWindow(
  threadRef: ScopedThreadRef,
  parts: Partial<ThreadPopout> = {},
): Disposable & { readonly popout: ThreadPopout } {
  const popout: ThreadPopout = {
    key: `extra:${scopedThreadKey(threadRef)}`,
    name: "t3-thread-popout:1",
    window: {} as Window,
    chat: {} as HTMLElement,
    popups: {} as HTMLElement,
    stopMirroringStyles: () => {},
    ...parts,
  };
  useWorkspaceLayoutStore.setState(({ layouts }) => ({
    layouts: { ...layouts, [popout.key]: giveChat(EMPTY_WINDOW_LAYOUT, threadRef)! },
  }));
  useThreadPopoutStore.setState(({ popouts }) => ({ popouts: [...popouts, popout] }));
  return {
    popout,
    [Symbol.dispose]: () => {
      useThreadPopoutStore.setState({ popouts: [], workingKey: null });
      useWorkspaceLayoutStore.setState(({ layouts: { [popout.key]: _, ...layouts } }) => ({
        layouts,
      }));
    },
  };
}
