import {
  type ChatFocus,
  chatPanes,
  decodeWorkspaceLayout,
  isSameWorkspaceLayout,
  type WorkspaceLayout,
  workspaceTabId,
  type WorkspaceThread,
} from "@t3tools/client-runtime/workspace-layout";
import { collapseTabPanes, type TabPlace } from "@t3tools/client-runtime/workspace-tabs";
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

/** Where a thread's tabs are, for when the thread opens again in this or another window. */
interface SavedThread {
  /** As `threadArrangement` gives it. Absent while the tabs are where they open by themselves. */
  readonly arrangement?: unknown;
  /** Where closed tabs were, by their id. */
  readonly places?: Readonly<Record<string, TabPlace>>;
  readonly savedAt: number;
}

interface WorkspaceLayoutStoreState {
  /** The layouts of the windows this page draws: its own, and in the desktop app its pop-outs. */
  readonly layouts: Readonly<Record<string, WorkspaceLayout>>;
  /** The chat pane the user is in, in each of those windows. */
  readonly focus: Readonly<Record<string, WindowChatFocus>>;
  /** The tab ids of the chats on screen, of each window that shows its chats now. */
  readonly shownChats: Readonly<Record<string, ReadonlyArray<string>>>;
  /** The windows too small for panes of tabs, which show those tabs in the panel. */
  readonly withoutTabPanes: Readonly<Record<string, boolean>>;
  /** Every window's last layout, also of windows other pages draw. */
  readonly windows: Record<string, SavedWindow>;
  /** By the id of the thread's chat as a tab. */
  readonly threads: Record<string, SavedThread>;
}

interface WindowChatFocus extends ChatFocus {
  /** The chat is newly opened, so Back returns to the one before. */
  readonly opened?: boolean | undefined;
}

/** Browser windows never say that they closed for good, so the ones used longest ago are forgotten. */
const MAX_SAVED_WINDOWS = 50;
/** As `MAX_SAVED_WINDOWS`, for threads whose tabs the user has moved. */
const MAX_SAVED_THREADS = 200;
/** As many as `closedViewStore` can reopen. */
const MAX_CLOSED_PLACES = 20;

const storage = createTabMergedStorage();

/** How each window arranges its tabs. A window reads its own layout back when it opens again. */
export const useWorkspaceLayoutStore = create<WorkspaceLayoutStoreState>()(
  persist(
    (): WorkspaceLayoutStoreState => ({
      layouts: {},
      focus: {},
      shownChats: {},
      withoutTabPanes: {},
      windows: {},
      threads: {},
    }),
    {
      name: "t3code:workspace-layouts:v1",
      version: 1,
      storage,
      partialize: ({ windows, threads }) => ({ windows, threads }),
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
    windows: latest({ ...windows, [windowId]: { layout, savedAt: Date.now() } }, MAX_SAVED_WINDOWS),
  }));
}

const latest = <Saved extends { readonly savedAt: number }>(
  saved: Record<string, Saved>,
  count: number,
): Record<string, Saved> =>
  Object.fromEntries(
    Object.entries(saved)
      .toSorted(([, left], [, right]) => right.savedAt - left.savedAt)
      .slice(0, count),
  );

/** Where a thread's tabs were when it was last on screen. Undefined when none was moved. */
export function readArrangement(thread: WorkspaceThread): WorkspaceLayout | undefined {
  const saved = useWorkspaceLayoutStore.getState().threads[workspaceTabId(thread)]?.arrangement;
  return saved === undefined ? undefined : Option.getOrUndefined(decodeWorkspaceLayout(saved));
}

export const readClosedPlaces = (thread: WorkspaceThread): Readonly<Record<string, TabPlace>> =>
  useWorkspaceLayoutStore.getState().threads[workspaceTabId(thread)]?.places ?? {};

function saveThread(
  thread: WorkspaceThread,
  change: (saved: Omit<SavedThread, "savedAt">) => Omit<SavedThread, "savedAt">,
): void {
  const id = workspaceTabId(thread);
  storage.claim(id, "threads");
  useWorkspaceLayoutStore.setState(({ threads: { [id]: saved, ...threads } }) => {
    const { arrangement, places = {} } = change(saved ?? {});
    if (arrangement === undefined && Object.keys(places).length === 0) return { threads };
    return {
      threads: latest(
        { ...threads, [id]: { arrangement, places, savedAt: Date.now() } },
        MAX_SAVED_THREADS,
      ),
    };
  });
}

export function saveArrangement(
  thread: WorkspaceThread,
  arrangement: WorkspaceLayout | undefined,
): void {
  const last = readArrangement(thread);
  const isSame =
    last === arrangement ||
    (last !== undefined && arrangement !== undefined && isSameWorkspaceLayout(last, arrangement));
  if (!isSame) saveThread(thread, (saved) => ({ ...saved, arrangement }));
}

/** Remembers where a closed tab was, or with undefined forgets it. */
export function saveClosedPlace(
  thread: WorkspaceThread,
  tabId: string,
  place: TabPlace | undefined,
): void {
  if (place === undefined && readClosedPlaces(thread)[tabId] === undefined) return;
  saveThread(thread, ({ places = {}, ...saved }) => {
    const { [tabId]: _, ...others } = places;
    return {
      ...saved,
      places:
        place === undefined
          ? others
          : Object.fromEntries(
              [...Object.entries(others), [tabId, place]].slice(-MAX_CLOSED_PLACES),
            ),
    };
  });
}

/** Records whether a window has room for panes of tabs, and says whether that is new. */
export function saveRoomForTabPanes(windowId: string, hasRoom: boolean): boolean {
  const { withoutTabPanes } = useWorkspaceLayoutStore.getState();
  if ((withoutTabPanes[windowId] ?? false) === !hasRoom) return false;
  useWorkspaceLayoutStore.setState({
    withoutTabPanes: { ...withoutTabPanes, [windowId]: !hasRoom },
  });
  return true;
}

/** A window's panes as they are on screen, which a small window has fewer of than its layout. */
export function readShownLayout(windowId: string): WorkspaceLayout | undefined {
  const { layouts, withoutTabPanes } = useWorkspaceLayoutStore.getState();
  const layout = layouts[windowId];
  return layout !== undefined && withoutTabPanes[windowId] === true
    ? collapseTabPanes(layout)
    : layout;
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
