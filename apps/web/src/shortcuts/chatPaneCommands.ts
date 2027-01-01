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
  readHasChats,
  toggleChatMaximized,
} from "../chatPanes";
import { isCommandPaletteOpen, openCommandPalette } from "../commandPaletteBus";
import { isAppModalPage } from "../components/sidebar/mainAppLocation";
import { type CommandHandlers, registerCommands, registerMenuAction } from "./dispatcher";

const splitChat = (edge: PaneEdge) => {
  openCommandPalette({ open: "beside", edge });
  return true;
};

const COMMANDS = {
  "pane.splitRight": () => splitChat("right"),
  "pane.splitDown": () => splitChat("bottom"),
  "pane.close": () => closeChat(),
  "pane.toggleMaximized": () => toggleChatMaximized(),
  "pane.focusNext": () => goToNextChat(1),
  "pane.focusPrevious": () => goToNextChat(-1),
  "pane.moveLeft": () => moveChat("left"),
  "pane.moveRight": () => moveChat("right"),
  "pane.moveUp": () => moveChat("top"),
  "pane.moveDown": () => moveChat("bottom"),
  "pane.openTab": () => {
    openCommandPalette({ open: "beside", edge: "tab" });
    return true;
  },
  "pane.nextTab": () => goToNextChatTab(1),
  "pane.previousTab": () => goToNextChatTab(-1),
  "tab.keepOpen": () => keepChatTabOf(),
} satisfies Partial<Record<KeybindingCommand, () => boolean>>;

/** Commands that go on while their keys are held. */
const REPEATS: ReadonlySet<string> = new Set([
  "pane.focusNext",
  "pane.focusPrevious",
  "pane.nextTab",
  "pane.previousTab",
]);

/** The commands a focused desktop browser page hands on, since it gets their keys itself. */
export const CHAT_PANE_COMMANDS = Object.keys(COMMANDS) as ReadonlyArray<keyof typeof COMMANDS>;

/** What the keyboard does with the chats of the main window, while it shows them. */
export function installChatPaneCommands(router: AnyRouter): () => void {
  provideChatRouter(router);
  const isLive = () =>
    readHasChats() &&
    !router.state.matches.some((match) => isAppModalPage(match.pathname)) &&
    !isCommandPaletteOpen();
  const handlers: CommandHandlers = {};
  for (const command of CHAT_PANE_COMMANDS) {
    handlers[command] = (event) => {
      if (event.repeat && !REPEATS.has(command)) return;
      if (!COMMANDS[command]()) return false;
      event.preventDefault();
      event.stopPropagation();
    };
  }
  const stops = [
    registerCommands(handlers, { when: isLive }),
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
