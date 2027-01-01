import {
  decodeWorkspaceLayout,
  type WorkspaceLayout,
} from "@t3tools/client-runtime/workspace-layout";
import * as Option from "effect/Option";
import { create } from "zustand";
import { persist } from "zustand/middleware";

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
  /** Every window's last layout, also of windows other pages draw. */
  readonly windows: Record<string, SavedWindow>;
}

/** Browser windows never say that they closed for good, so the ones used longest ago are forgotten. */
const MAX_SAVED_WINDOWS = 50;

const storage = createTabMergedStorage();

/** How each window arranges its tabs. A window reads its own layout back when it opens again. */
export const useWorkspaceLayoutStore = create<WorkspaceLayoutStoreState>()(
  persist((): WorkspaceLayoutStoreState => ({ layouts: {}, windows: {} }), {
    name: "t3code:workspace-layouts:v1",
    version: 1,
    storage,
    partialize: ({ windows }) => ({ windows }),
  }),
);

export function readWindowLayout(windowId: string): WorkspaceLayout | undefined {
  const { layouts, windows } = useWorkspaceLayoutStore.getState();
  return (
    layouts[windowId] ?? Option.getOrUndefined(decodeWorkspaceLayout(windows[windowId]?.layout))
  );
}

export function saveWindowLayout(windowId: string, layout: WorkspaceLayout): void {
  if (useWorkspaceLayoutStore.getState().layouts[windowId] === layout) return;
  // Another page may have forgotten this window since this page last saved it.
  storage.claim(windowId, "windows");
  useWorkspaceLayoutStore.setState(({ layouts, windows }) => ({
    layouts: { ...layouts, [windowId]: layout },
    windows: Object.fromEntries(
      Object.entries({ ...windows, [windowId]: { layout, savedAt: Date.now() } })
        .toSorted(([, left], [, right]) => right.savedAt - left.savedAt)
        .slice(0, MAX_SAVED_WINDOWS),
    ),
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
