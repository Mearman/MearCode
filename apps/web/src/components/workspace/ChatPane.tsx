import type {
  ChatPane as ChatPaneInLayout,
  WorkspaceThread,
} from "@t3tools/client-runtime/workspace-layout";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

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
  type WorkspaceChatValue,
  WorkspaceWindowContext,
  type WorkspaceWindowValue,
} from "./workspaceWindowContext";

/** A chat on screen. `key` stays with what draws it, not with the thread or the pane. */
interface ChatSlot {
  readonly key: number;
  readonly paneId: string;
  readonly tab: ChatPaneInLayout["tab"];
}

/**
 * The chats of a window with React keys. A chat that moves to another pane keeps its key, and the
 * next thread to open in a pane takes over the key of the last one, so neither mounts a chat again.
 */
export function useChatSlots(chats: ReadonlyArray<ChatPaneInLayout>): ReadonlyArray<ChatSlot> {
  const [shown, setShown] = useState<{
    readonly slots: ReadonlyArray<ChatSlot>;
    readonly lastKey: number;
  }>({ slots: [], lastKey: 0 });
  const isSame =
    shown.slots.length === chats.length &&
    shown.slots.every(
      ({ paneId, tab }, index) => paneId === chats[index]?.id && tab?.id === chats[index]?.tab?.id,
    );
  if (isSame) return shown.slots;
  const stays = (slot: ChatSlot) =>
    slot.tab !== undefined && chats.some(({ tab }) => tab?.id === slot.tab?.id);
  const kept = chats.map(({ id, tab }) => {
    const own = shown.slots.find((slot) => slot.tab !== undefined && slot.tab.id === tab?.id);
    return (own ?? shown.slots.find((slot) => slot.paneId === id && !stays(slot)))?.key;
  });
  const slots = chats.map(({ id, tab }, index): ChatSlot => {
    const added = kept.slice(0, index + 1).filter((key) => key === undefined).length;
    return { key: kept[index] ?? shown.lastKey + added, paneId: id, tab };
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
function createPaneComposer(app: ComposerHandleRef | null) {
  let handle: ComposerHandleRef["current"] = null;
  let focused = false;
  const publish = () => {
    if (focused && app !== null) app.current = handle;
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
    setFocused: (next: boolean) => {
      focused = next;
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
  paneId,
  thread,
  focused,
  split,
  solo,
  hidden,
  onScreen,
  atLeftCorner,
  atRightCorner,
  besidePanel,
  covered,
  behindTab,
  children,
}: Omit<WorkspaceChatValue, "element"> &
  Omit<WorkspaceWindowValue, "chat"> & {
    readonly thread: WorkspaceThread;
    /** It is drawn, or one of its tabs is. */
    readonly onScreen: boolean;
    /** The maximized panel lies over the chats. */
    readonly covered: boolean;
    /** The pane shows one of the chat's tabs. */
    readonly behindTab: boolean;
    readonly children: ReactNode;
  }) {
  const view = useOwnerWindow();
  const [element] = useState(() => elements.createChat());
  const appComposer = useComposerHandleContext();
  const [composer] = useState(() => createPaneComposer(appComposer));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- gives the app the composer of the chat the user is in
  useLayoutEffect(() => composer.setFocused(focused), [composer, focused]);
  const pressing = useRef(false);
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
      atLeftCorner,
      atRightCorner,
      besidePanel,
    },
  };
  const goHere = () => {
    if (!focused) goToChatPane(paneId, { windowId });
  };
  const isControl = (target: EventTarget) =>
    isElementOfAnyWindow(target) && target.closest("[data-chat-pane-controls]") !== null;
  /** Keeps which pane of tabs the user is in. Menus are in none, and act on the one they opened in. */
  const noteTabPane = (target: EventTarget) => {
    if (!isElementOfAnyWindow(target)) return;
    const tabPane = target.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane;
    if (tabPane !== undefined || root?.contains(target)) enterPane(threadRefOf(thread), tabPane);
  };
  return (
    <WorkspaceWindowContext value={value}>
      <ChatAnchor
        elements={elements}
        element={element}
        paneId={paneId}
        focused={focused}
        covered={covered}
        behindTab={behindTab}
      />
      <div
        className="contents"
        onPointerDownCapture={(event) => {
          noteTabPane(event.target);
          if (focused || isControl(event.target)) return;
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
          if (!pressing.current && !isControl(event.target)) goHere();
        }}
      >
        <ComposerHandleContext value={composer.ref}>
          {onScreen ? children : null}
        </ComposerHandleContext>
      </div>
    </WorkspaceWindowContext>
  );
}

/** First in the pane, so that what it draws is in the page when it measures itself. */
function ChatAnchor({
  elements,
  element,
  paneId,
  focused,
  covered,
  behindTab,
}: {
  readonly elements: WorkspaceElements;
  readonly element: HTMLElement;
  readonly paneId: string;
  readonly focused: boolean;
  readonly covered: boolean;
  readonly behindTab: boolean;
}) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- puts the chat's element in the pane the window's layout has it in
  useLayoutEffect(() => elements.showPane(paneId, element), [element, elements, paneId]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- marks the element, which React does not draw, for area focus and styles
  useLayoutEffect(
    () => elements.markChat(element, { focused, covered, behindTab }),
    [behindTab, covered, element, elements, focused],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes the element out of the page with the chat it draws
  useLayoutEffect(() => () => element.remove(), [element]);
  return null;
}
