import {
  chatPaneOf,
  isHomePaneId,
  type PaneEdge,
  WORKSPACE_PANES,
} from "@t3tools/client-runtime/workspace-layout";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import type { useGT } from "gt-react";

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
} from "~/threadTabs";
import { readShownLayout } from "~/workspaceLayoutStore";

/** The moves a menu, the command palette and shortcuts offer for what a drag of a tab can do. */
export const TAB_MOVES = [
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
export type TabMoveAction = "move" | (typeof TAB_MOVES)[number];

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
} as const satisfies Partial<Record<KeybindingCommand, TabMoveAction>>;
export type TabMoveCommand = keyof typeof TAB_MOVE_COMMANDS;

export const isTabMoveCommand = (command: string): command is TabMoveCommand =>
  command in TAB_MOVE_COMMANDS;

/** The tab a command moves: the one the user is in, or the one they were in before they typed. */
export const readTabToMove = (threadRef: ScopedThreadRef): RightPanelSurface | undefined =>
  readUserTab(threadRef)?.surface ?? readLastTab(threadRef);

export function runTabMoveCommand(threadRef: ScopedThreadRef, command: TabMoveCommand): boolean {
  const surface = readTabToMove(threadRef);
  const action = TAB_MOVE_COMMANDS[command];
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

export function canRunTabMove(
  threadRef: ScopedThreadRef,
  surfaces: ReadonlyArray<RightPanelSurface>,
  action: TabMoveAction,
): boolean {
  if (action === "reset") return readHasMovedTabs(threadRef);
  const move = moveOf(threadRef, surfaces, action);
  return move !== undefined && canMoveTabs(threadRef, surfaces, move);
}

export function runTabMove(
  threadRef: ScopedThreadRef,
  surfaces: ReadonlyArray<RightPanelSurface>,
  action: TabMoveAction,
): boolean {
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
  return TAB_MOVES.flatMap((id) =>
    canRunTabMove(threadRef, surfaces, id)
      ? [{ id, label: labels[id], separatorBefore: id === "split-right" || id === "reset" }]
      : [],
  );
}
