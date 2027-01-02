import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { guestTabIds } from "@t3tools/client-runtime/workspace-windows";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { KeybindingCommand, ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { use, useEffect, useEffectEvent } from "react";

import { onWindowMenuAction } from "../../browser/windowMenuAction";
import { resolveShortcutCommand, type ShortcutMatchContext } from "../../keybindings";
import { getTerminalFocusOwner } from "../../lib/terminalFocus";
import { readUserTabPane } from "../../threadTabs";
import { isTabMoveCommand, TAB_MOVE_COMMANDS } from "../workspace/tabMoves";
import { DrawnWindowsContext, useWorkspaceWindow } from "../workspace/workspaceWindowContext";
import type { ChatShortcutCommands } from "./useChatShortcuts";

/** What the keys of a window do with the tab the user is in, whichever chat it is of. */
const TAB_COMMANDS: ReadonlySet<KeybindingCommand> = new Set([
  "rightPanel.close",
  "terminal.split",
  "terminal.splitVertical",
  "terminal.new",
  "terminal.close",
  "terminal.previous",
  "terminal.next",
  ...Object.keys(TAB_MOVE_COMMANDS).filter(isTabMoveCommand),
]);

/** Whether a command is for a tab of another thread that the user is in, in the window of a chat. */
export function isForOtherTab(
  command: KeybindingCommand,
  windowId: string | undefined,
  threadKey: string | null,
): boolean {
  const user = windowId === undefined ? undefined : readUserTabPane(windowId);
  return (
    TAB_COMMANDS.has(command) && user !== undefined && scopedThreadKey(user.threadRef) !== threadKey
  );
}

/**
 * The keys for the tabs of a chat in windows that do not show the chat, while the user is in one. The
 * chat there, if any, has the other keys.
 */
export function useGuestTabShortcuts({
  threadRef,
  keybindings,
  getShortcutContext,
  commands,
}: {
  readonly threadRef: ScopedThreadRef | null;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly getShortcutContext: (
    target: EventTarget | null,
    ownerDocument: Document,
  ) => ShortcutMatchContext;
  readonly commands: ChatShortcutCommands;
}): void {
  const windows = use(DrawnWindowsContext);
  const own = useWorkspaceWindow();
  const isInTab = (windowId: string) => {
    const user = readUserTabPane(windowId);
    return (
      threadRef !== null &&
      user !== undefined &&
      scopedThreadKey(user.threadRef) === scopedThreadKey(threadRef)
    );
  };
  const onKeyDown = useEffectEvent((event: KeyboardEvent, windowId: string, view: Window) => {
    if (event.defaultPrevented || !isInTab(windowId)) return;
    const command = resolveShortcutCommand(event, keybindings, {
      matchCommand: (candidate) => TAB_COMMANDS.has(candidate),
      context: getShortcutContext(event.target, view.document),
    });
    const run = command === null ? undefined : commands[command];
    const terminalFocusOwner = getTerminalFocusOwner(view.document);
    if (!run || run({ event, terminalFocusOwner }) === false) return;
    event.preventDefault();
    event.stopPropagation();
  });
  const onMenuAction = useEffectEvent((action: string, windowId: string) => {
    const command = [...TAB_COMMANDS].find((candidate) => candidate === action);
    if (command === undefined || !isInTab(windowId)) return;
    const event = new KeyboardEvent("keydown");
    commands[command]?.({ event, terminalFocusOwner: null });
  });
  const guests = Object.values(windows).filter(
    ({ windowId, layout }) =>
      threadRef !== null &&
      (windowId !== own?.windowId || own.chat.tabsOnly) &&
      guestTabIds(layout, threadRef).length > 0,
  );
  const guestWindowIds = guests.map(({ windowId }) => windowId).join(" ");
  const readGuests = useEffectEvent(() => guests.map(({ windowId, view }) => ({ windowId, view })));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for keys in the other windows that have tabs of this chat
  useEffect(() => {
    if (guestWindowIds === "") return;
    const stops = readGuests().map(({ windowId, view }) => {
      const listener = (event: KeyboardEvent) => onKeyDown(event, windowId, view);
      view.addEventListener("keydown", listener, true);
      const stopMenu = onWindowMenuAction(view, (action) => onMenuAction(action, windowId));
      return () => {
        view.removeEventListener("keydown", listener, true);
        stopMenu();
      };
    });
    return () => {
      for (const stop of stops) stop();
    };
  }, [guestWindowIds]);
}
