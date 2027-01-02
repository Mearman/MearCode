import {
  chatPaneOf,
  isHomePaneId,
  paneWithChat,
  type PaneEdge,
  resolveWindowFocus,
  WORKSPACE_PANES,
} from "@t3tools/client-runtime/workspace-layout";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ContextMenuItem, ThreadPopoutPlace } from "@t3tools/contracts/ipc";
import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import { guestThreads } from "@t3tools/client-runtime/workspace-windows";
import { getMessages, msg, type useGT } from "gt-react";

import { canMoveChatTab, type ChatTabMove, moveChatTab, readChatTabPlace } from "~/chatPanes";
import type { RightPanelSurface } from "~/rightPanelStore";
import {
  canMoveTabs,
  moveTabs,
  paneOfSurface,
  readHasMovedTabs,
  readLastTab,
  readUserTab,
  resetTabs,
  type TabMove,
  tabWindowOf,
  threadRefOf,
} from "~/threadTabs";
import { toastManager } from "~/components/ui/toast";
import {
  canMoveTo,
  hasTabs,
  isWholeWindow,
  type MovedTabs,
  moveTo,
  moveToNewWindow,
  otherWindows,
  windowOfMoved,
} from "~/extraWindows";
import { readThreadShell } from "~/state/entities";
import { threadPopoutsSupported } from "~/threadPopoutStore";
import {
  mainWorkspaceWindowId,
  readShownLayout,
  readWindowLayout,
  useWorkspaceLayoutStore,
} from "~/workspaceLayoutStore";

/** The moves a menu, the command palette and shortcuts offer for what a drag of a tab can do. */
const TAB_MOVES = [
  "move-earlier",
  "move-later",
  "move-left",
  "move-right",
  "move-up",
  "move-down",
  "split-right",
  "split-down",
  "to-panel",
  "to-drawer",
  "to-chat",
  "reset",
] as const;
/** The moves to other windows, which the desktop app has: a new one, the next, or one by its id. */
type WindowMove = "new-window" | "next-window" | `window:${string}`;
export type TabMoveAction = "move" | (typeof TAB_MOVES)[number] | WindowMove;

/** The command of each move. A tab that has the focus is moved, or else the one used last. */
export const TAB_MOVE_COMMANDS = {
  "tab.moveEarlier": "move-earlier",
  "tab.moveLater": "move-later",
  "tab.moveLeft": "move-left",
  "tab.moveRight": "move-right",
  "tab.moveUp": "move-up",
  "tab.moveDown": "move-down",
  "tab.splitRight": "split-right",
  "tab.splitDown": "split-down",
  "tab.moveToPanel": "to-panel",
  "tab.moveToDrawer": "to-drawer",
  "tab.moveToChat": "to-chat",
  "tab.resetPlaces": "reset",
  "tab.moveToNewWindow": "new-window",
  "tab.moveToNextWindow": "next-window",
} as const satisfies Partial<Record<KeybindingCommand, TabMoveAction>>;
export type TabMoveCommand = keyof typeof TAB_MOVE_COMMANDS;

export const isTabMoveCommand = (command: string): command is TabMoveCommand =>
  command in TAB_MOVE_COMMANDS;

/** The tab a command moves: the one the user is in, or the one they were in before they typed. */
const readTabToMove = (threadRef: ScopedThreadRef): RightPanelSurface | undefined =>
  readUserTab(threadRef)?.surface ?? readLastTab(threadRef);

/** In a chat that shares its pane with others, or that changes window, the chat's own tab is the one in use. */
const movesChat = (threadRef: ScopedThreadRef, action: TabMoveAction): boolean =>
  readUserTab(threadRef) === undefined && (isWindowMove(action) || readSharesPane(threadRef));

/** Whether a tab move command would change anything now, for the palette to offer it. */
export function canRunTabMoveCommand(threadRef: ScopedThreadRef, command: TabMoveCommand): boolean {
  const action = TAB_MOVE_COMMANDS[command];
  if (movesChat(threadRef, action)) return canRunChatTabMove(threadRef, action);
  const surface = readTabToMove(threadRef);
  return canRunTabMove(threadRef, surface === undefined ? [] : [surface], action);
}

export function runTabMoveCommand(threadRef: ScopedThreadRef, command: TabMoveCommand): boolean {
  const action = TAB_MOVE_COMMANDS[command];
  if (movesChat(threadRef, action)) return runChatTabMove(threadRef, action);
  const surface = readTabToMove(threadRef);
  return (
    (surface !== undefined || action === "reset") &&
    runTabMove(threadRef, surface === undefined ? [] : [surface], action)
  );
}

const STEPS: Partial<Record<TabMoveAction, PaneEdge>> = {
  "move-left": "left",
  "move-right": "right",
  "move-up": "top",
  "move-down": "bottom",
};

/** What a move does to a tab where it is now, or undefined where it has no pane to go to. */
function moveOf(
  threadRef: ScopedThreadRef,
  surfaces: ReadonlyArray<RightPanelSurface>,
  action: TabMoveAction,
): TabMove | undefined {
  const [first] = surfaces;
  const step = STEPS[action];
  if (step !== undefined) return { to: "step", edge: step };
  const layout = readShownLayout(tabWindowOf(threadRef));
  const chatPaneId = layout && chatPaneOf(layout, threadRef)?.id;
  const paneId = first && paneOfSurface(threadRef, first.id)?.paneId;
  switch (action) {
    case "move-earlier":
      return { to: "place", step: -1 };
    case "move-later":
      return { to: "place", step: 1 };
    case "to-panel":
      return { to: "pane", paneId: WORKSPACE_PANES.panel };
    case "to-drawer":
      return { to: "pane", paneId: WORKSPACE_PANES.terminal };
    case "to-chat":
      return chatPaneId === undefined ? undefined : { to: "pane", paneId: chatPaneId };
    case "split-right":
    case "split-down": {
      // The panel and the drawer are not split, so a tab of theirs goes beside the chat.
      const beside = paneId !== undefined && isHomePaneId(paneId) ? chatPaneId : paneId;
      return beside === undefined
        ? undefined
        : { to: "edge", paneId: beside, edge: action === "split-right" ? "right" : "bottom" };
    }
    default:
      return undefined;
  }
}

const isWindowMove = (action: TabMoveAction): action is WindowMove =>
  action === "new-window" || action === "next-window" || action.startsWith("window:");

/** The window after the one that has the tabs, around the end. */
function nextWindowOf(moved: MovedTabs): string | undefined {
  const from = windowOfMoved(moved);
  const all = otherWindows("");
  return [...all.slice(all.indexOf(from) + 1), ...all].find((windowId) => windowId !== from);
}

const windowIdOf = (moved: MovedTabs, action: Exclude<WindowMove, "new-window">) =>
  action === "next-window" ? nextWindowOf(moved) : action.slice("window:".length);

export function canRunWindowMove(moved: MovedTabs, action: WindowMove): boolean {
  if (!threadPopoutsSupported) return false;
  if (action === "new-window") return hasTabs(moved) && !isWholeWindow(moved);
  const windowId = windowIdOf(moved, action);
  return windowId !== undefined && canMoveTo(moved, windowId);
}

export function runWindowMove(moved: MovedTabs, action: WindowMove): boolean {
  if (!canRunWindowMove(moved, action)) return false;
  if (action === "new-window") {
    void openNewWindow(moved);
    return true;
  }
  const windowId = windowIdOf(moved, action);
  return windowId !== undefined && moveTo(moved, windowId);
}

/** Opens a window for tabs that leave theirs. A failure leaves them where they are and says so. */
export async function openNewWindow(moved: MovedTabs, place?: ThreadPopoutPlace): Promise<void> {
  const opened = await moveToNewWindow(moved, place).catch(() => false);
  if (opened) return;
  const m = await getMessages();
  toastManager.add({ type: "error", title: m(msg("Could not open the window")) });
}

/** The name of a window, which is that of the thread it is about. */
function windowTitle(windowId: string): string | undefined {
  const layout = readWindowLayout(windowId);
  const thread =
    layout &&
    (resolveWindowFocus(layout, useWorkspaceLayoutStore.getState().focus[windowId])?.thread ??
      guestThreads(layout)[0]);
  return thread && readThreadShell(threadRefOf(thread))?.title;
}

/** The moves to other windows that tabs can make, for a menu. */
export function windowMoveMenu(
  moved: MovedTabs,
  gt: ReturnType<typeof useGT>,
): ReadonlyArray<ContextMenuItem<WindowMove>> {
  const items: ReadonlyArray<ContextMenuItem<WindowMove>> = [
    { id: "new-window", label: gt`To a new window` },
    ...otherWindows(windowOfMoved(moved)).map((windowId) => {
      const title = windowTitle(windowId);
      return {
        id: `window:${windowId}` as const,
        label:
          windowId === mainWorkspaceWindowId()
            ? gt`To the main window`
            : title === undefined
              ? gt`To another window`
              : gt`To the window “${{ title }}”`,
      };
    }),
  ];
  return items
    .filter(({ id }) => canRunWindowMove(moved, id))
    .map((item, index) => ({ ...item, separatorBefore: index === 0 }));
}

function canRunTabMove(
  threadRef: ScopedThreadRef,
  surfaces: ReadonlyArray<RightPanelSurface>,
  action: TabMoveAction,
): boolean {
  if (isWindowMove(action)) return canRunWindowMove({ kind: "tabs", threadRef, surfaces }, action);
  if (action === "reset") return readHasMovedTabs(threadRef);
  const move = moveOf(threadRef, surfaces, action);
  return move !== undefined && canMoveTabs(threadRef, surfaces, move);
}

export function runTabMove(
  threadRef: ScopedThreadRef,
  surfaces: ReadonlyArray<RightPanelSurface>,
  action: TabMoveAction,
): boolean {
  if (isWindowMove(action)) return runWindowMove({ kind: "tabs", threadRef, surfaces }, action);
  if (action === "reset") return resetTabs(threadRef);
  const move = moveOf(threadRef, surfaces, action);
  return move !== undefined && moveTabs(threadRef, surfaces, move);
}

const moveLabels = (gt: ReturnType<typeof useGT>) => ({
  "move-earlier": gt`Before the previous tab`,
  "move-later": gt`After the next tab`,
  "move-left": gt`To the left`,
  "move-right": gt`To the right`,
  "move-up": gt`Up`,
  "move-down": gt`Down`,
  "split-right": gt`To a new pane on the right`,
  "split-down": gt`To a new pane below`,
  "to-panel": gt`To the panel`,
  "to-drawer": gt`To the terminal drawer`,
  "to-chat": gt`Next to the chat's own tab`,
  reset: gt`Put all tabs back`,
});

/** The moves that would change something, for the menu of a tab. */
export function tabMoveMenu(
  threadRef: ScopedThreadRef,
  surfaces: ReadonlyArray<RightPanelSurface>,
  gt: ReturnType<typeof useGT>,
): ReadonlyArray<ContextMenuItem<TabMoveAction>> {
  const labels = moveLabels(gt);
  const inWindow = TAB_MOVES.flatMap((id) =>
    canRunTabMove(threadRef, surfaces, id)
      ? [{ id, label: labels[id], separatorBefore: id === "split-right" || id === "reset" }]
      : [],
  );
  return [...inWindow, ...windowMoveMenu({ kind: "tabs", threadRef, surfaces }, gt)];
}

/** The moves a chat's own tab takes: among the chats of its pane, to the panes beside it, or out. */
const CHAT_TAB_MOVES = [
  "move-earlier",
  "move-later",
  "move-left",
  "move-right",
  "move-up",
  "move-down",
  "split-right",
  "split-down",
] as const satisfies ReadonlyArray<TabMoveAction>;

function chatTabMoveOf(threadRef: ScopedThreadRef, action: TabMoveAction): ChatTabMove | undefined {
  const step = STEPS[action];
  if (step !== undefined) return { to: "step", edge: step };
  const paneId = readChatTabPlace(threadRef)?.paneId;
  switch (action) {
    case "move-earlier":
      return { to: "place", step: -1 };
    case "move-later":
      return { to: "place", step: 1 };
    case "split-right":
    case "split-down":
      return paneId === undefined
        ? undefined
        : { to: "edge", paneId, edge: action === "split-right" ? "right" : "bottom" };
    default:
      return undefined;
  }
}

function canRunChatTabMove(threadRef: ScopedThreadRef, action: TabMoveAction): boolean {
  if (isWindowMove(action)) return canRunWindowMove({ kind: "chat", threadRef }, action);
  const move = chatTabMoveOf(threadRef, action);
  return move !== undefined && canMoveChatTab(threadRef, move);
}

export function runChatTabMove(threadRef: ScopedThreadRef, action: TabMoveAction): boolean {
  if (isWindowMove(action)) return runWindowMove({ kind: "chat", threadRef }, action);
  const move = chatTabMoveOf(threadRef, action);
  return move !== undefined && moveChatTab(threadRef, move);
}

/** The moves of a chat's tab that would change something, for its menu. */
export function chatTabMoveMenu(
  threadRef: ScopedThreadRef,
  gt: ReturnType<typeof useGT>,
): ReadonlyArray<ContextMenuItem<TabMoveAction>> {
  const labels = moveLabels(gt);
  const inWindow = CHAT_TAB_MOVES.flatMap((id) =>
    canRunChatTabMove(threadRef, id)
      ? [{ id, label: labels[id], separatorBefore: id === "split-right" }]
      : [],
  );
  return [...inWindow, ...windowMoveMenu({ kind: "chat", threadRef }, gt)];
}

/** Whether a thread's chat shares its pane in the main window with other chats. */
const readSharesPane = (threadRef: ScopedThreadRef): boolean => {
  const layout = readShownLayout(tabWindowOf(threadRef));
  return layout !== undefined && (paneWithChat(layout, threadRef)?.chats.length ?? 0) > 1;
};
