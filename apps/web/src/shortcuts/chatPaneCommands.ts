import type { PaneEdge } from "@t3tools/client-runtime/workspace-layout";
import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import type { AnyRouter } from "@tanstack/react-router";

import {
  closeChat,
  goToNextChat,
  goToNextChatTab,
  keepChatTabOf,
  moveChat,
  provideChatRouter,
  readFocusedChat,
  readHasChats,
  toggleChatMaximized,
} from "../chatPanes";
import { isCommandPaletteOpen, openCommandPalette } from "../commandPaletteBus";
import { isAppModalPage } from "../components/sidebar/mainAppLocation";
import { runWindowMove } from "../components/workspace/tabMoves";
import { readUserPane } from "../extraWindows";
import { mainWorkspaceWindowId } from "../workspaceLayoutStore";
import { type CommandHandlers, registerCommands, registerMenuAction } from "./dispatcher";

const splitChat = (edge: PaneEdge) => {
  openCommandPalette({ open: "beside", edge });
  return true;
};

/** Moves the pane the user is in, with all its tabs, to another window. */
function movePane(action: "new-window" | "next-window", ofWindow?: string): boolean {
  const moved = readUserPane(ofWindow ?? mainWorkspaceWindowId());
  return moved !== undefined && runWindowMove(moved, action);
}

/** What the keyboard does with the chats of a window, by default the main one. */
const WINDOW_COMMANDS = {
  "pane.close": (windowId?: string) => closeChat(undefined, windowId),
  "pane.toggleMaximized": (windowId?: string) => toggleChatMaximized(undefined, windowId),
  "pane.focusNext": (windowId?: string) => goToNextChat(1, windowId),
  "pane.focusPrevious": (windowId?: string) => goToNextChat(-1, windowId),
  "pane.moveLeft": (windowId?: string) => moveChat("left", undefined, windowId),
  "pane.moveRight": (windowId?: string) => moveChat("right", undefined, windowId),
  "pane.moveUp": (windowId?: string) => moveChat("top", undefined, windowId),
  "pane.moveDown": (windowId?: string) => moveChat("bottom", undefined, windowId),
  "pane.nextTab": (windowId?: string) => goToNextChatTab(1, windowId),
  "pane.previousTab": (windowId?: string) => goToNextChatTab(-1, windowId),
  "pane.moveToNewWindow": (windowId?: string) => movePane("new-window", windowId),
  "pane.moveToNextWindow": (windowId?: string) => movePane("next-window", windowId),
  "tab.keepOpen": (windowId?: string) => keepChatTabOf(readFocusedChat(windowId)),
} satisfies Partial<Record<KeybindingCommand, (windowId?: string) => boolean>>;

// These pick a thread in the command palette, which is the main window's.
const COMMANDS = {
  ...WINDOW_COMMANDS,
  "pane.splitRight": () => splitChat("right"),
  "pane.splitDown": () => splitChat("bottom"),
  "pane.openTab": () => {
    openCommandPalette({ open: "beside", edge: "tab" });
    return true;
  },
} satisfies Partial<Record<KeybindingCommand, (windowId?: string) => boolean>>;

/** Commands that go on while their keys are held. */
const REPEATS: ReadonlySet<string> = new Set([
  "pane.focusNext",
  "pane.focusPrevious",
  "pane.nextTab",
  "pane.previousTab",
]);

/** The commands a focused desktop browser page hands on, since it gets their keys itself. */
export const CHAT_PANE_COMMANDS = Object.keys(COMMANDS) as ReadonlyArray<keyof typeof COMMANDS>;

function handlersOf(
  commands: Readonly<Record<string, (windowId?: string) => boolean>>,
  windowId?: string,
): CommandHandlers {
  return Object.fromEntries(
    Object.entries(commands).map(([command, run]) => [
      command,
      (event: KeyboardEvent) => {
        if (event.repeat && !REPEATS.has(command)) return;
        if (!run(windowId)) return false;
        event.preventDefault();
        event.stopPropagation();
      },
    ]),
  );
}

/** The commands for the chats of an extra window. */
export const chatPaneHandlers = (windowId: string): CommandHandlers =>
  handlersOf(WINDOW_COMMANDS, windowId);

/** What the keyboard does with the chats of the main window, while it shows them. */
export function installChatPaneCommands(router: AnyRouter): () => void {
  provideChatRouter(router);
  const isLive = () =>
    readHasChats() &&
    !router.state.matches.some((match) => isAppModalPage(match.pathname)) &&
    !isCommandPaletteOpen();
  const stops = [
    registerCommands(handlersOf(COMMANDS), { when: isLive }),
    ...CHAT_PANE_COMMANDS.map((command) =>
      registerMenuAction(command, () => {
        if (isLive()) COMMANDS[command]();
      }),
    ),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
