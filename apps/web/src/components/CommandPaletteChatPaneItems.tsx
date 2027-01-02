import type { useGT } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowLeftRightIcon,
  ArrowRightIcon,
  PinIcon,
  PlusIcon,
  Columns2Icon,
  Maximize2Icon,
  Minimize2Icon,
  PanelsTopLeftIcon,
  Rows2Icon,
  XIcon,
} from "lucide-react";

import {
  closeChat,
  closeChatTabOf,
  goToNextChat,
  goToNextChatTab,
  keepChatTabOf,
  readIsChatTabPreview,
  readOtherChatsOf,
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
  canRunTabMoveCommand,
  isTabMoveCommand,
  runTabMoveCommand,
  canRunWindowMove,
  runWindowMove,
} from "./workspace/tabMoves";
import { readUserPane } from "~/extraWindows";
import { mainWorkspaceWindowId } from "~/workspaceLayoutStore";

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
  const panes = [
    ...splits,
    ...chatTabItems(gt),
    ...tabItems(gt),
    ...maximize,
    ...windowItems(gt, searchTerms),
  ];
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

/** The moves of the whole pane the user is in to other windows. */
function windowItems(
  gt: ReturnType<typeof useGT>,
  searchTerms: ReadonlyArray<string>,
): ReadonlyArray<CommandPaletteActionItem> {
  const pane = readUserPane(mainWorkspaceWindowId());
  if (pane === undefined) return [];
  const titles = {
    "new-window": { title: gt`Move pane to a new window`, command: "pane.moveToNewWindow" },
    "next-window": { title: gt`Move pane to the next window`, command: "pane.moveToNextWindow" },
  } as const;
  return (["new-window", "next-window"] as const)
    .filter((action) => canRunWindowMove(pane, action))
    .map((action) => ({
      kind: "action",
      value: `action:pane-${action}`,
      title: titles[action].title,
      searchTerms: [...searchTerms, "move", "window"],
      icon: <PanelsTopLeftIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: titles[action].command,
      run: async () => void runWindowMove(pane, action),
    }));
}

/** What the palette does with the chats of the pane the user is in, as tabs. */
function chatTabItems(gt: ReturnType<typeof useGT>): ReadonlyArray<CommandPaletteActionItem> {
  const searchTerms = ["tab", "chat", "thread", "pane"];
  const open: CommandPaletteActionItem = {
    kind: "action",
    value: "action:pane-open-tab",
    title: gt`Open thread in new tab…`,
    searchTerms: [...searchTerms, "open", "new"],
    icon: <PlusIcon className={ITEM_ICON_CLASS} />,
    shortcutCommand: "pane.openTab",
    keepOpen: true,
    run: async () => openCommandPalette({ open: "beside", edge: "tab" }),
  };
  const threadRef = readFocusedChat();
  if (threadRef === undefined) return [open];
  const others = readOtherChatsOf(threadRef).length;
  const keep: ReadonlyArray<CommandPaletteActionItem> = readIsChatTabPreview(threadRef)
    ? [
        {
          kind: "action",
          value: "action:tab-keep-open",
          title: gt`Keep tab open`,
          searchTerms: [...searchTerms, "keep", "pin", "preview"],
          icon: <PinIcon className={ITEM_ICON_CLASS} />,
          shortcutCommand: "tab.keepOpen",
          run: async () => void keepChatTabOf(threadRef),
        },
      ]
    : [];
  if (others === 0) return [open, ...keep];
  return [
    open,
    ...keep,
    {
      kind: "action",
      value: "action:pane-next-tab",
      title: gt`Show next chat tab`,
      searchTerms: [...searchTerms, "next", "switch"],
      icon: <ArrowRightIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "pane.nextTab",
      run: async () => void goToNextChatTab(1),
    },
    {
      kind: "action",
      value: "action:pane-previous-tab",
      title: gt`Show previous chat tab`,
      searchTerms: [...searchTerms, "previous", "switch"],
      icon: <ArrowLeftIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "pane.previousTab",
      run: async () => void goToNextChatTab(-1),
    },
    {
      kind: "action",
      value: "action:tab-close-chat",
      title: gt`Close chat tab`,
      searchTerms: [...searchTerms, "close"],
      icon: <XIcon className={ITEM_ICON_CLASS} />,
      run: async () => void closeChatTabOf(threadRef),
    },
  ];
}

/** The places the tab the user was in can go to, as its own menu offers them. */
function tabItems(gt: ReturnType<typeof useGT>): ReadonlyArray<CommandPaletteActionItem> {
  const threadRef = readFocusedChat();
  if (threadRef === undefined) return [];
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
    "tab.moveToNewWindow": gt`Move tab to a new window`,
    "tab.moveToNextWindow": gt`Move tab to the next window`,
  };
  return Object.keys(titles)
    .filter(isTabMoveCommand)
    .filter((command) => canRunTabMoveCommand(threadRef, command))
    .map((command) => ({
      kind: "action",
      value: `action:${command}`,
      title: titles[command],
      searchTerms: ["tab", "move", "pane", "split", "panel", "terminal", "drawer", "window"],
      icon: <PanelsTopLeftIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: command,
      run: async () => void runTabMoveCommand(threadRef, command),
    }));
}
