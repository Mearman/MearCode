import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  chatPanes,
  type WorkspaceTab,
  workspaceTabId,
} from "@t3tools/client-runtime/workspace-layout";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react";
import { MessageSquareIcon, XIcon } from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { useEffect } from "react";

import {
  closeChatTabOf,
  keepChatTabOf,
  readIsChatTabPreview,
  readOtherChatsOf,
  showChatTab,
} from "~/chatPanes";
import { contextMenuSourceOf, openContextMenuFromKeyboard } from "~/contextMenuSource";
import { readLocalApi } from "~/localApi";
import { cn } from "~/lib/utils";
import { useQuietThreadShell } from "~/state/entities";
import { environmentShell } from "~/state/shell";
import { textDirection } from "~/textDirection";
import { showChatInPane } from "~/threadTabs";
import { useUiStateStore } from "~/uiStateStore";

import { resolveThreadLastVisitedAt, resolveThreadStatusPill } from "../Sidebar.logic";
import { chatTabMoveMenu, runChatTabMove, type TabMoveAction } from "./tabMoves";
import { useTabDragSource } from "./useTabDragSource";
import { useDrawnWindow } from "./workspaceWindowContext";

/**
 * The chats of a chat pane as tabs. The one the pane shows is pressed while the chat itself is in front; the others wait, unmounted, and show when chosen.
 */
export function ChatTabs({
  paneId,
  showsChat,
}: {
  readonly paneId: string;
  /** The pane shows the chat, not one of its other tabs. */
  readonly showsChat: boolean;
}) {
  const layout = useDrawnWindow()?.layout;
  const panes = layout === undefined ? [] : chatPanes(layout);
  const pane = panes.find(({ id }) => id === paneId);
  if (pane === undefined) return null;
  // The last chat of a window stays.
  const canClose = panes.length > 1 || pane.chats.length > 1;
  return pane.chats.map((tab) => (
    <ChatTab
      key={tab.id}
      tab={tab}
      shown={tab.id === pane.tab?.id}
      pressed={tab.id === pane.tab?.id && showsChat}
      preview={tab.data.kept !== true && pane.chats.length > 1}
      canClose={canClose}
    />
  ));
}

type ChatTabMenuAction = "keep-open" | "close" | "close-others" | "move" | TabMoveAction;

function ChatTab({
  tab,
  shown,
  pressed,
  preview,
  canClose,
}: {
  readonly tab: WorkspaceTab;
  /** The chat the pane shows. */
  readonly shown: boolean;
  readonly pressed: boolean;
  /** Opened as a preview, which the next thread opened in the pane replaces. */
  readonly preview: boolean;
  readonly canClose: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const threadRef = scopeThreadRef(tab.data.environmentId, tab.data.threadId);
  const shell = useQuietThreadShell(threadRef);
  const localLastVisitedAt = useUiStateStore(
    (state) => state.threadLastVisitedAtById[scopedThreadKey(threadRef)],
  );
  const title = shell?.title || gt`New thread`;
  const status =
    shell === null
      ? null
      : resolveThreadStatusPill({
          thread: {
            ...shell,
            lastVisitedAt: resolveThreadLastVisitedAt(shell.lastVisitedAt, localLastVisitedAt),
          },
          goal: shell.goal?.status === "active",
        });
  const statusLabel = status === null ? null : m(status.label);
  const removed = useAtomValue(
    environmentShell.stateValueAtom(tab.data.environmentId),
    (state) => state?.removedAt.has(tab.data.threadId) === true,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a removed thread's tab closes where it waits, as its route would close it when shown, since no chat of it is mounted
  useEffect(() => {
    if (removed && shell === null)
      closeChatTabOf(scopeThreadRef(tab.data.environmentId, tab.data.threadId));
  }, [removed, shell, tab.data.environmentId, tab.data.threadId]);
  const dragSource = useTabDragSource(() => ({
    moved: { kind: "chat", threadRef },
    title,
    count: 1,
  }));

  const show = () => (shown ? showChatInPane(threadRef) : showChatTab(threadRef));
  const openMenu = async (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const api = readLocalApi();
    if (!api) return;
    const moves = chatTabMoveMenu(threadRef, gt);
    const items: ContextMenuItem<ChatTabMenuAction>[] = [
      ...(readIsChatTabPreview(threadRef)
        ? [{ id: "keep-open" as const, label: gt`Keep open` }]
        : []),
      ...(moves.length > 0 ? [{ id: "move" as const, label: gt`Move tab`, children: moves }] : []),
      { id: "close", label: gt`Close`, disabled: !canClose },
      { id: "close-others", label: gt`Close others` },
    ];
    const action = await api.contextMenu.show(
      items,
      { x: event.clientX, y: event.clientY },
      contextMenuSourceOf(event),
    );
    switch (action) {
      case null:
        return;
      case "keep-open":
        keepChatTabOf(threadRef);
        return;
      case "close":
        closeChatTabOf(threadRef);
        return;
      case "close-others":
        closeOtherChatTabs(threadRef);
        return;
      case "move":
        return;
      default:
        runChatTabMove(threadRef, action);
    }
  };

  return (
    <div
      role="tab"
      tabIndex={0}
      aria-selected={pressed}
      aria-label={statusLabel === null ? title : `${title}, ${statusLabel}`}
      data-chat-tab={workspaceTabId(tab.data)}
      data-active-tab={pressed ? "" : undefined}
      className={cn(
        "group/chat-tab flex h-6 max-w-44 shrink-0 cursor-pointer touch-none items-center gap-1 rounded-md ps-1.5 pe-0.5 text-xs select-none [-webkit-app-region:no-drag]",
        pressed
          ? "bg-accent text-foreground"
          : shown
            ? "text-foreground hover:bg-accent/60"
            : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
      onClick={show}
      onKeyDown={(event) => {
        openContextMenuFromKeyboard(event);
        if (event.defaultPrevented) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          show();
        }
      }}
      onDoubleClick={() => keepChatTabOf(threadRef)}
      onAuxClick={(event) => {
        if (event.button !== 1) return;
        event.preventDefault();
        if (canClose) closeChatTabOf(threadRef);
      }}
      onContextMenu={(event) => void openMenu(event)}
      {...dragSource}
    >
      {status === null ? (
        <MessageSquareIcon className="size-3 shrink-0" />
      ) : (
        <span
          role="img"
          aria-label={statusLabel ?? undefined}
          className={cn(
            "mx-0.5 size-1.5 shrink-0 rounded-full",
            status.dotClass,
            status.pulse && "motion-safe:animate-status-pulse",
          )}
        />
      )}
      <span className={cn("truncate", preview && "italic")} dir={textDirection(title)}>
        {title}
      </span>
      {canClose ? (
        <button
          type="button"
          aria-label={gt`Close ${{ title }}`}
          tabIndex={-1}
          className={cn(
            "flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground",
            pressed
              ? "opacity-100"
              : "opacity-0 group-hover/chat-tab:opacity-100 focus-visible:opacity-100",
          )}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            closeChatTabOf(threadRef);
          }}
        >
          <XIcon className="size-3" />
        </button>
      ) : null}
    </div>
  );
}

/** Closes every other chat of a thread's pane. */
function closeOtherChatTabs(threadRef: ScopedThreadRef): void {
  showChatTab(threadRef);
  for (const other of readOtherChatsOf(threadRef)) closeChatTabOf(other);
}
