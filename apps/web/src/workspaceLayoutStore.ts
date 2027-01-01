import {
  type ChatFocus,
  chatPanes,
  decodeWorkspaceLayout,
  type WorkspaceLayout,
  workspaceTabId,
  type WorkspaceThread,
} from "@t3tools/client-runtime/workspace-layout";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Option from "effect/Option";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { useShallow } from "zustand/react/shallow";

import { isElectron } from "./env";
import { createTabMergedStorage } from "./lib/storage";
import { randomUUID } from "./lib/utils";

interface SavedWindow {
  /** Decoded only by the window it belongs to, so one that another build saved is not lost. */
  readonly layout: unknown;
  readonly savedAt: number;
}

interface WorkspaceLayoutStoreState {
  /** The layouts of the windows this page draws: its own, and in the desktop app its pop-outs. */
  readonly layouts: Readonly<Record<string, WorkspaceLayout>>;
  /** The chat pane the user is in, in each of those windows. */
  readonly focus: Readonly<Record<string, WindowChatFocus>>;
  /** The tab ids of the chats on screen, of each window that shows its chats now. */
  readonly shownChats: Readonly<Record<string, ReadonlyArray<string>>>;
  /** Every window's last layout, also of windows other pages draw. */
  readonly windows: Record<string, SavedWindow>;
}

interface WindowChatFocus extends ChatFocus {
  /** The chat is newly opened, so Back returns to the one before. */
  readonly opened?: boolean | undefined;
}

/** Browser windows never say that they closed for good, so the ones used longest ago are forgotten. */
const MAX_SAVED_WINDOWS = 50;

const storage = createTabMergedStorage();

/** How each window arranges its tabs. A window reads its own layout back when it opens again. */
export const useWorkspaceLayoutStore = create<WorkspaceLayoutStoreState>()(
  persist(
    (): WorkspaceLayoutStoreState => ({
      layouts: {},
      focus: {},
      shownChats: {},
      windows: {},
    }),
    {
      name: "t3code:workspace-layouts:v1",
      version: 1,
      storage,
      partialize: ({ windows }) => ({ windows }),
    },
  ),
);

export function readWindowLayout(windowId: string): WorkspaceLayout | undefined {
  const { layouts, windows } = useWorkspaceLayoutStore.getState();
  return (
    layouts[windowId] ?? Option.getOrUndefined(decodeWorkspaceLayout(windows[windowId]?.layout))
  );
}

/** `focus` moves the user in the same step, since a closed pane cannot keep them for a moment. */
export function saveWindowLayout(
  windowId: string,
  layout: WorkspaceLayout,
  focus?: WindowChatFocus,
): void {
  if (useWorkspaceLayoutStore.getState().layouts[windowId] === layout) {
    if (focus !== undefined) saveChatFocus(windowId, focus);
    return;
  }
  // Another page may have forgotten this window since this page last saved it.
  storage.claim(windowId, "windows");
  useWorkspaceLayoutStore.setState(({ focus: focuses, layouts, windows }) => ({
    layouts: { ...layouts, [windowId]: layout },
    ...(focus === undefined ? {} : { focus: { ...focuses, [windowId]: focus } }),
    windows: Object.fromEntries(
      Object.entries({ ...windows, [windowId]: { layout, savedAt: Date.now() } })
        .toSorted(([, left], [, right]) => right.savedAt - left.savedAt)
        .slice(0, MAX_SAVED_WINDOWS),
    ),
  }));
}

export function saveChatFocus(windowId: string, focus: WindowChatFocus): void {
  const last = useWorkspaceLayoutStore.getState().focus[windowId];
  if (last?.paneId === focus.paneId && last.leaving === focus.leaving) return;
  useWorkspaceLayoutStore.setState((state) => ({ focus: { ...state.focus, [windowId]: focus } }));
}

/** Says which chats a window shows, until the returned function is called. */
export function publishShownChats(windowId: string, tabIds: ReadonlyArray<string>): () => void {
  useWorkspaceLayoutStore.setState(({ shownChats }) => ({
    shownChats: { ...shownChats, [windowId]: tabIds },
  }));
  return () =>
    useWorkspaceLayoutStore.setState(({ shownChats: { [windowId]: _, ...shownChats } }) => ({
      shownChats,
    }));
}

const WINDOW_ID_KEY = "t3code:workspace-window-id";

/**
 * Names this page's window. A browser tab keeps its name over a reload. The name is in
 * sessionStorage only while the page is away, because duplicating a tab copies sessionStorage and
 * two windows must not save over each other.
 */
function nameThisWindow(): string {
  // The desktop app has one main window, and its sessionStorage does not outlive the app.
  if (isElectron) return "main";
  const take = (): string | null => {
    try {
      const name = sessionStorage.getItem(WINDOW_ID_KEY);
      sessionStorage.removeItem(WINDOW_ID_KEY);
      return name;
    } catch {
      return null;
    }
  };
  const name = take() ?? randomUUID();
  window.addEventListener("pagehide", () => {
    try {
      sessionStorage.setItem(WINDOW_ID_KEY, name);
    } catch {}
  });
  // Back from the page cache, where this page kept its name.
  window.addEventListener("pageshow", take);
  return name;
}

let thisWindowId: string | undefined;
export const mainWorkspaceWindowId = (): string => (thisWindowId ??= nameThisWindow());

/** A thread's own desktop window, which finds its layout again the next time it opens. */
export const popoutWorkspaceWindowId = (threadKey: string): string => `thread:${threadKey}`;

/** Whether the main window shows a thread's chat in one of its panes, not as a tab of a panel. */
export const isChatShown = (threadRef: ScopedThreadRef): boolean =>
  (useWorkspaceLayoutStore.getState().shownChats[mainWorkspaceWindowId()] ?? []).includes(
    workspaceTabId(threadRef),
  );

/** As `isChatShown`, for what a component draws. */
export function useIsChatShown(threadRef: ScopedThreadRef | null): boolean {
  const tabId = threadRef && workspaceTabId(threadRef);
  return useWorkspaceLayoutStore(
    (state) => tabId !== null && (state.shownChats[mainWorkspaceWindowId()] ?? []).includes(tabId),
  );
}

const NO_CHATS: ReadonlyArray<WorkspaceThread> = [];

/** The threads whose chats the main window has on screen. */
export function useShownChats(): ReadonlyArray<WorkspaceThread> {
  return useWorkspaceLayoutStore(
    useShallow(({ layouts, shownChats }) => {
      const windowId = mainWorkspaceWindowId();
      const layout = layouts[windowId];
      const shown = shownChats[windowId];
      if (layout === undefined || shown === undefined) return NO_CHATS;
      return chatPanes(layout).flatMap(({ tab }) =>
        tab !== undefined && shown.includes(tab.id) ? [tab.data] : [],
      );
    }),
  );
}
