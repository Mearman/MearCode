import {
  type ChatPane as ChatPaneInLayout,
  cornerChatPanes,
  topPanes,
  type WorkspaceLayout,
  type WorkspaceThread,
} from "@t3tools/client-runtime/workspace-layout";
import { type ReactNode, use, useLayoutEffect, useRef, useState } from "react";

import { goToChatPane } from "~/chatPanes";
import {
  ComposerHandleContext,
  type ComposerHandleRef,
  useComposerHandleContext,
} from "~/composerHandleContext";
import { isElementOfAnyWindow, useOwnerWindow } from "~/lib/ownerWindow";
import { enterPane, threadRefOf } from "~/threadTabs";

import type { WorkspaceElements } from "./workspaceElements";
import {
  DrawnWindowsContext,
  type WorkspaceChatValue,
  WorkspaceWindowContext,
  type WorkspaceWindowValue,
} from "./workspaceWindowContext";

/** A chat that draws: in a pane of a window, or only its tabs in windows that do not show it. */
export interface ChatToDraw {
  readonly windowId: string;
  /** Empty for a chat that has no pane on screen. */
  readonly paneId: string;
  readonly tab: ChatPaneInLayout["tab"];
  /** The chat itself draws in another window. */
  readonly away: boolean;
  readonly tabsOnly: boolean;
}

/** `key` stays with what draws it, not with the thread, the pane or the window. */
interface ChatSlot extends ChatToDraw {
  readonly key: number;
}

/**
 * The chats of all windows with React keys. A chat that moves to another pane or window keeps its key, and
 * the next thread to open in a pane takes over the key of the last one, so neither mounts a chat again.
 */
export function useChatSlots(chats: ReadonlyArray<ChatToDraw>): ReadonlyArray<ChatSlot> {
  const [shown, setShown] = useState<{
    readonly slots: ReadonlyArray<ChatSlot>;
    readonly lastKey: number;
  }>({ slots: [], lastKey: 0 });
  const isSame =
    shown.slots.length === chats.length &&
    shown.slots.every((slot, index) => {
      const chat = chats[index];
      return (
        chat !== undefined &&
        slot.windowId === chat.windowId &&
        slot.paneId === chat.paneId &&
        slot.tab?.id === chat.tab?.id &&
        slot.away === chat.away &&
        slot.tabsOnly === chat.tabsOnly
      );
    });
  if (isSame) return shown.slots;
  const isChat = (slot: ChatToDraw, chat: ChatToDraw) =>
    slot.tab !== undefined && slot.tab.id === chat.tab?.id && slot.away === chat.away;
  const stays = (slot: ChatSlot) => chats.some((chat) => isChat(slot, chat));
  const used = new Set<number>();
  const kept = chats.map((chat) => {
    const key = (
      shown.slots.find((slot) => isChat(slot, chat)) ??
      shown.slots.find(
        (slot) =>
          slot.windowId === chat.windowId &&
          slot.paneId === chat.paneId &&
          !chat.tabsOnly &&
          !used.has(slot.key) &&
          !stays(slot),
      )
    )?.key;
    if (key !== undefined) used.add(key);
    return key;
  });
  const slots = chats.map((chat, index): ChatSlot => {
    const added = kept.slice(0, index + 1).filter((key) => key === undefined).length;
    return { ...chat, key: kept[index] ?? shown.lastKey + added };
  });
  setShown({
    slots,
    lastKey: shown.lastKey + kept.filter((key) => key === undefined).length,
  });
  return slots;
}

/**
 * The composer of one chat. The app reaches the composer of the chat the user is in through `app`, so
 * the focused chat's is there too, and a change of chat gives neither of them another handle.
 */
function createPaneComposer() {
  let handle: ComposerHandleRef["current"] = null;
  let app: ComposerHandleRef | null = null;
  const publish = () => {
    if (app !== null) app.current = handle;
  };
  return {
    ref: {
      get current() {
        return handle;
      },
      set current(next) {
        handle = next;
        publish();
      },
    } satisfies ComposerHandleRef,
    /** Gives its handle to the app while the user is in this chat, and with null no longer. */
    publishTo: (next: ComposerHandleRef | null) => {
      app = next;
      publish();
    },
  };
}

/**
 * Draws one chat into its pane. The chat is unmounted while it is off screen: its draft and the place
 * it was read to are kept by thread, and an editor cannot stay mounted in a hidden `<Activity>`.
 */
export function ChatPane({
  windowId,
  elements,
  root,
  layout,
  paneId,
  thread,
  focused,
  split,
  solo,
  soloPaneId,
  hidden,
  besidePanel,
  covered,
  behindTab,
  isLinked,
  tabsOnly,
  children,
}: Omit<WorkspaceChatValue, "element" | "atLeftCorner" | "atRightCorner"> &
  Omit<WorkspaceWindowValue, "chat"> & {
    readonly thread: WorkspaceThread;
    /** The window's panes as they are on screen. */
    readonly layout: WorkspaceLayout;
    readonly soloPaneId: string | undefined;
    /** The maximized panel lies over the chats. */
    readonly covered: boolean;
    /** The pane shows one of the chat's tabs. */
    readonly behindTab: boolean;
    /** The window's link follows the chat the user is in, as the app's menus and palette do. */
    readonly isLinked: boolean;
    readonly children: ReactNode;
  }) {
  const view = useOwnerWindow();
  const windows = use(DrawnWindowsContext);
  const [element] = useState(() => elements.createChat());
  const appComposer = useComposerHandleContext();
  const [composer] = useState(createPaneComposer);
  const publishesTo = focused && isLinked ? appComposer : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- gives the app the composer of the chat the user is in
  useLayoutEffect(() => composer.publishTo(publishesTo), [composer, publishesTo]);
  const pressing = useRef(false);
  const corners = paneCorners(layout, soloPaneId);
  const value: WorkspaceWindowValue = {
    windowId,
    elements,
    root,
    chat: {
      paneId,
      element,
      focused,
      split,
      solo,
      hidden,
      atLeftCorner: paneId === corners.left,
      atRightCorner: paneId === corners.right,
      besidePanel,
      tabsOnly,
    },
  };
  const goHere = () => {
    if (!focused && !tabsOnly) goToChatPane(paneId, { windowId });
  };
  const isControl = (target: EventTarget) =>
    isElementOfAnyWindow(target) && target.closest("[data-chat-pane-controls]") !== null;
  /** Keeps which pane of tabs the user is in. Menus are in none, and act on the one they opened in. */
  const noteTabPane = (target: EventTarget) => {
    if (!isElementOfAnyWindow(target)) return;
    const tabPane = target.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane;
    const shownIn = Object.values(windows).find((other) => other.root?.contains(target));
    if (tabPane !== undefined || shownIn !== undefined) {
      enterPane(threadRefOf(thread), tabPane, shownIn?.windowId ?? windowId);
    }
  };
  /** In one of the chat's tabs that is in another window, which leaves the user where they are here. */
  const isElsewhere = (target: EventTarget) =>
    isElementOfAnyWindow(target) && target.ownerDocument !== view.document;
  return (
    <WorkspaceWindowContext value={value}>
      <ChatAnchor
        elements={elements}
        element={element}
        paneId={paneId}
        focused={focused}
        covered={covered}
        behindTab={behindTab}
        tabsOnly={tabsOnly}
      />
      <div
        className="contents"
        onPointerDownCapture={(event) => {
          noteTabPane(event.target);
          if (focused || isControl(event.target) || isElsewhere(event.target)) return;
          // The user is here once they let go. Before that the panel of this chat would open, and the
          // button under the pointer would move away from it.
          pressing.current = true;
          const done = () => {
            pressing.current = false;
            view.removeEventListener("pointerup", done, true);
            view.removeEventListener("pointercancel", done, true);
            goHere();
          };
          view.addEventListener("pointerup", done, true);
          view.addEventListener("pointercancel", done, true);
        }}
        onFocusCapture={(event) => {
          noteTabPane(event.target);
          if (!pressing.current && !isControl(event.target) && !isElsewhere(event.target)) goHere();
        }}
      >
        <ComposerHandleContext value={composer.ref}>{children}</ComposerHandleContext>
      </div>
    </WorkspaceWindowContext>
  );
}

/** The panes along a window's top, and at its corners, where the window draws controls of its own. */
export function paneCorners(
  layout: WorkspaceLayout,
  soloPaneId: string | undefined,
): {
  readonly left: string | undefined;
  readonly right: string | undefined;
  readonly top: ReadonlyArray<string>;
} {
  return soloPaneId === undefined
    ? { ...cornerChatPanes(layout), top: topPanes(layout) }
    : { left: soloPaneId, right: soloPaneId, top: [soloPaneId] };
}

/** First in the pane, so that what it draws is in the page when it measures itself. */
function ChatAnchor({
  elements,
  element,
  paneId,
  focused,
  covered,
  behindTab,
  tabsOnly,
}: {
  readonly elements: WorkspaceElements;
  readonly element: HTMLElement;
  readonly paneId: string;
  readonly focused: boolean;
  readonly covered: boolean;
  readonly behindTab: boolean;
  readonly tabsOnly: boolean;
}) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- puts the chat's element in the pane the window's layout has it in
  useLayoutEffect(
    () => (tabsOnly ? undefined : elements.showPane(paneId, element)),
    [element, elements, paneId, tabsOnly],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- marks the element, which React does not draw, for area focus and styles
  useLayoutEffect(
    () => elements.markChat(element, { focused, covered, behindTab }),
    [behindTab, covered, element, elements, focused],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes the element out of the page with the chat it draws
  useLayoutEffect(() => () => element.remove(), [element]);
  return null;
}
