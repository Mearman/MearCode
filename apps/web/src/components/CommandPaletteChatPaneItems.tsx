import type { useGT } from "gt-react";
import {
  ArrowLeftRightIcon,
  Columns2Icon,
  Maximize2Icon,
  Minimize2Icon,
  PanelsTopLeftIcon,
  Rows2Icon,
  XIcon,
} from "lucide-react";

import {
  closeChat,
  goToNextChat,
  moveChat,
  readCanMaximize,
  readChatMoves,
  readFocusedChat,
  readHasChats,
  readIsChatMaximized,
  readIsSplit,
  toggleChatMaximized,
} from "../chatPanes";
import { openCommandPalette } from "../commandPaletteBus";
import { type CommandPaletteActionItem, ITEM_ICON_CLASS } from "./CommandPalette.logic";
import {
  canRunTabMove,
  isTabMoveCommand,
  readTabToMove,
  runTabMoveCommand,
  TAB_MOVE_COMMANDS,
} from "./workspace/tabMoves";

/** What the palette does with the window's chats. Read as it renders, which it does anew each time it opens. */
export function chatPaneItems(
  gt: ReturnType<typeof useGT>,
): ReadonlyArray<CommandPaletteActionItem> {
  if (!readHasChats()) return [];
  const searchTerms = ["pane", "split", "chat", "side by side", "tile"];
  const splits: ReadonlyArray<CommandPaletteActionItem> = [
    {
      kind: "action",
      value: "action:pane-split-right",
      title: gt`Split right…`,
      searchTerms: [...searchTerms, "right", "beside", "columns"],
      icon: <Columns2Icon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "pane.splitRight",
      keepOpen: true,
      run: async () => openCommandPalette({ open: "beside", edge: "right" }),
    },
    {
      kind: "action",
      value: "action:pane-split-down",
      title: gt`Split down…`,
      searchTerms: [...searchTerms, "down", "below", "rows", "stack"],
      icon: <Rows2Icon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "pane.splitDown",
      keepOpen: true,
      run: async () => openCommandPalette({ open: "beside", edge: "bottom" }),
    },
  ];
  const maximized = readIsChatMaximized();
  const maximize: ReadonlyArray<CommandPaletteActionItem> = readCanMaximize()
    ? [
        {
          kind: "action",
          value: "action:pane-maximize",
          title: maximized ? gt`Show all panes` : gt`Maximize pane`,
          searchTerms: [...searchTerms, "maximize", "restore", "zoom", "full"],
          icon: maximized ? (
            <Minimize2Icon className={ITEM_ICON_CLASS} />
          ) : (
            <Maximize2Icon className={ITEM_ICON_CLASS} />
          ),
          shortcutCommand: "pane.toggleMaximized",
          run: async () => void toggleChatMaximized(),
        },
      ]
    : [];
  const panes = [...splits, ...tabItems(gt), ...maximize];
  if (!readIsSplit()) return panes;
  const moves = {
    left: { title: gt`Move pane left`, command: "pane.moveLeft" },
    right: { title: gt`Move pane right`, command: "pane.moveRight" },
    top: { title: gt`Move pane up`, command: "pane.moveUp" },
    bottom: { title: gt`Move pane down`, command: "pane.moveDown" },
  } as const;
  return [
    ...panes,
    {
      kind: "action",
      value: "action:pane-close",
      title: gt`Close pane`,
      searchTerms: [...searchTerms, "close", "unsplit"],
      icon: <XIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "pane.close",
      run: async () => void closeChat(),
    },
    {
      kind: "action",
      value: "action:pane-next",
      title: gt`Go to next pane`,
      searchTerms: [...searchTerms, "focus", "next", "switch"],
      icon: <ArrowLeftRightIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "pane.focusNext",
      run: async () => void goToNextChat(1),
    },
    ...readChatMoves().map((edge): CommandPaletteActionItem => ({
      kind: "action",
      value: `action:pane-move-${edge}`,
      title: moves[edge].title,
      searchTerms: [...searchTerms, "move", edge],
      icon: <ArrowLeftRightIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: moves[edge].command,
      run: async () => void moveChat(edge),
    })),
  ];
}

/** The places the tab the user was in can go to, as its own menu offers them. */
function tabItems(gt: ReturnType<typeof useGT>): ReadonlyArray<CommandPaletteActionItem> {
  const threadRef = readFocusedChat();
  if (threadRef === undefined) return [];
  const surface = readTabToMove(threadRef);
  const titles = {
    "tab.moveEarlier": gt`Move tab before the previous one`,
    "tab.moveLater": gt`Move tab after the next one`,
    "tab.moveLeft": gt`Move tab to the left`,
    "tab.moveRight": gt`Move tab to the right`,
    "tab.moveUp": gt`Move tab up`,
    "tab.moveDown": gt`Move tab down`,
    "tab.splitRight": gt`Move tab to a new pane on the right`,
    "tab.splitDown": gt`Move tab to a new pane below`,
    "tab.moveToPanel": gt`Move tab to the panel`,
    "tab.moveToDrawer": gt`Move tab to the terminal drawer`,
    "tab.moveToChat": gt`Move tab next to the chat's own tab`,
    "tab.resetPlaces": gt`Put all tabs back`,
  };
  return Object.keys(titles)
    .filter(isTabMoveCommand)
    .filter((command) =>
      canRunTabMove(threadRef, surface === undefined ? [] : [surface], TAB_MOVE_COMMANDS[command]),
    )
    .map((command) => ({
      kind: "action",
      value: `action:${command}`,
      title: titles[command],
      searchTerms: ["tab", "move", "pane", "split", "panel", "terminal", "drawer"],
      icon: <PanelsTopLeftIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: command,
      run: async () => void runTabMoveCommand(threadRef, command),
    }));
}
