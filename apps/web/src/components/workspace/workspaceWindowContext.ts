import type { WorkspaceLayout } from "@t3tools/client-runtime/workspace-layout";
import { createContext, use } from "react";

import type { AppRouter } from "~/router";

import type { WorkspaceElements } from "./workspaceElements";

export interface WorkspaceWindowValue {
  readonly windowId: string;
  readonly elements: WorkspaceElements;
  /** The row all panes share. Null until the window mounts. */
  readonly root: HTMLElement | null;
  /** The chat this is drawn for. */
  readonly chat: WorkspaceChatValue;
}

export interface WorkspaceChatValue {
  readonly paneId: string;
  /** Where the chat draws. */
  readonly element: HTMLElement;
  /** The user is in this chat: the window's link, panel, drawer and keys are its own. */
  readonly focused: boolean;
  /** There are other chats in the window. */
  readonly split: boolean;
  /** It is the only chat on screen though there are others, and how that came about. */
  readonly solo: "maximized" | "narrow" | undefined;
  /** One of its tabs, or a maximized pane of tabs, is on screen in its place. */
  readonly hidden: boolean;
  /** It is at the window's upper left, beside or under what the window draws there. */
  readonly atLeftCorner: boolean;
  readonly atRightCorner: boolean;
  /** The panel is open beside the chats. */
  readonly besidePanel: boolean;
  /** The chat itself is not on screen. Only the tabs of it that are in windows without it are drawn. */
  readonly tabsOnly: boolean;
}

/** One of the app's windows, as its panes are on screen. */
export interface DrawnWindow {
  readonly windowId: string;
  readonly view: Window;
  /** Where its popups mount. Undefined for the body of the page's own window. */
  readonly popups: HTMLElement | undefined;
  /** How what it shows goes to other places. Null for the page's own router. */
  readonly router: AppRouter | null;
  readonly elements: WorkspaceElements;
  readonly root: HTMLElement | null;
  /** Its panes on screen, which a small window has fewer of than its layout. */
  readonly layout: WorkspaceLayout;
  /** The one pane on screen of several, and how that came about. */
  readonly solo: { readonly paneId: string; readonly by: "maximized" | "narrow" } | undefined;
}

// Apart from WorkspaceWindow, whose library only a chat needs, so the app's first chunk can read it.
export const WorkspaceWindowContext = createContext<WorkspaceWindowValue | null>(null);

/** The window this is drawn in, or null on a page that has no panes. */
export const useWorkspaceWindow = () => use(WorkspaceWindowContext);

/** Whether this is drawn in a chat that is on screen beside the one the user is in. */
export const useIsUnfocusedChat = () => use(WorkspaceWindowContext)?.chat.focused === false;

/** The window of what the Workspace draws between chats, which belongs to none of them. */
export const WorkspaceIdContext = createContext<string | null>(null);

const NO_WINDOWS: Readonly<Record<string, DrawnWindow>> = {};

/** The windows by their ids. Only what draws tabs reads it, since it changes often. */
export const DrawnWindowsContext = createContext(NO_WINDOWS);

/** The window this is drawn in, as its panes are on screen. */
export function useDrawnWindow(): DrawnWindow | undefined {
  const windows = use(DrawnWindowsContext);
  const windowId = use(WorkspaceWindowContext)?.windowId;
  return windowId === undefined ? undefined : windows[windowId];
}
