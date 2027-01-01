import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentThreadShell } from "./state/models.ts";
import { filterSearchableThreads } from "./state/threadSearch.ts";

import {
  type ChatFocus,
  type ChatPane,
  chatPaneAt,
  chatPanes,
  CLOSED_PANE,
  closeChatPane,
  MIN_CHAT_HEIGHT,
  nextChatPane,
  type PaneEdge,
  resolveChatFocus,
  showPageInLayout,
  splitChatPane,
  type WorkspaceLayout,
  workspaceTabId,
  type WorkspaceThread,
} from "./workspaceLayout.ts";

/**
 * The chats a mobile window has open, in the same layout a split web window has. The window's route
 * names the one it is on. A tablet draws that one and one beside it, and a phone one at a time.
 */
export interface OpenChats {
  readonly layout: WorkspaceLayout | undefined;
  readonly focus: ChatFocus | undefined;
}

export const NO_OPEN_CHATS: OpenChats = { layout: undefined, focus: undefined };

export const openChatsAtom = Atom.make<OpenChats>(NO_OPEN_CHATS).pipe(
  Atom.keepAlive,
  Atom.withLabel("open-chats"),
);

/** As many as a phone's menu lists without scrolling. */
const MAX_OPEN_CHATS = 6;

/** A composer's buttons stay in one row at the width of the smallest phone. */
const MIN_MOBILE_CHAT_WIDTH = 320;

export interface ShownChats {
  /** What to keep as `openChatsAtom` once this is on screen. The same object when nothing changed. */
  readonly open: OpenChats;
  /** In the order a switcher lists them, the one the route names included. */
  readonly chats: ReadonlyArray<ChatPane>;
  /** The chat drawn with the route's, and the side of the route's chat it is on. */
  readonly beside: { readonly pane: ChatPane; readonly edge: PaneEdge } | undefined;
  /** The sides another chat can be opened at. None says that it would take the screen instead. */
  readonly roomAt: ReadonlyArray<"right" | "bottom">;
  readonly canOpenMore: boolean;
}

/** The chats of a window whose route names `linked`, drawn in this many points. */
export function showOpenChats(
  open: OpenChats,
  linked: WorkspaceThread,
  { width, height }: { readonly width: number; readonly height: number },
): ShownChats {
  // A chat that just closed can still be named by the route for a moment.
  const { paneId, thread } = resolveChatFocus(open.layout, open.focus, linked);
  const isLeaving = workspaceTabId(thread) !== workspaceTabId(linked);
  const layout = showPageInLayout(
    open.layout,
    { thread, panel: CLOSED_PANE, terminal: CLOSED_PANE },
    paneId,
  );
  const chats = chatPanes(layout);
  const fitsAcross = width >= 2 * MIN_MOBILE_CHAT_WIDTH;
  const fitsDown = width >= MIN_MOBILE_CHAT_WIDTH && height >= 2 * MIN_CHAT_HEIGHT;
  const roomAt = [
    ...(fitsAcross ? (["right"] as const) : []),
    // A phone held upright is tall enough, but its keyboard leaves room for one chat.
    ...(fitsDown && fitsAcross ? (["bottom"] as const) : []),
  ];
  const focus =
    open.focus?.paneId === paneId && (isLeaving || open.focus.leaving === undefined)
      ? open.focus
      : { paneId };
  return {
    open: layout === open.layout && focus === open.focus ? open : { layout, focus },
    chats,
    beside: roomAt.length === 0 ? undefined : chatBeside(layout, paneId, fitsDown),
    roomAt,
    canOpenMore: chats.length < MAX_OPEN_CHATS,
  };
}

function chatBeside(
  layout: WorkspaceLayout,
  paneId: string,
  fitsDown: boolean,
): ShownChats["beside"] {
  const chats = chatPanes(layout);
  for (const edge of ["right", "left", "bottom", "top"] as const) {
    const pane = chats.find(({ id }) => id === chatPaneAt(layout, paneId, edge));
    if (pane === undefined) continue;
    const isStacked = edge === "top" || edge === "bottom";
    return { pane, edge: isStacked && !fitsDown ? (edge === "top" ? "left" : "right") : edge };
  }
  return undefined;
}

/** Opens a thread beside the chat the route names. It is at the back where there is no room for two. */
export function openChatBeside(
  open: OpenChats,
  thread: WorkspaceThread,
  edge: PaneEdge,
): OpenChats {
  const paneId = open.focus?.paneId;
  const next =
    open.layout && paneId !== undefined
      ? splitChatPane(open.layout, paneId, edge, thread)
      : undefined;
  return next === undefined ? open : { ...open, layout: next.layout };
}

/**
 * Closes a chat. `next` is the chat the route has to go to, when it is the one that closed. The last
 * chat stays.
 */
export function closeOpenChat(
  open: OpenChats,
  paneId: string,
): { readonly open: OpenChats; readonly next: WorkspaceThread | undefined } {
  const closed = open.layout && closeChatPane(open.layout, paneId);
  if (closed === undefined) return { open, next: undefined };
  if (open.focus?.paneId !== paneId)
    return { open: { ...open, layout: closed.layout }, next: undefined };
  const before = open.layout && chatPanes(open.layout).find(({ id }) => id === paneId)?.tab;
  const next = chatPanes(closed.layout).find(({ id }) => id === closed.nextPaneId)?.tab;
  return {
    open: {
      layout: closed.layout,
      // Until the route gets there it still names the chat that closed, which must not open again.
      focus: { paneId: closed.nextPaneId, leaving: before?.id },
    },
    next: next?.data,
  };
}

/** Closes a chat whose thread is gone, wherever it is. */
export function closeChatOf(open: OpenChats, thread: WorkspaceThread): OpenChats {
  const tabId = workspaceTabId(thread);
  const pane = open.layout && chatPanes(open.layout).find(({ tab }) => tab?.id === tabId);
  return pane === undefined ? open : closeOpenChat(open, pane.id).open;
}

/** The chat a step away in the switcher's order, or undefined when there is only one. */
export function nextOpenChat(open: OpenChats, step: 1 | -1): ChatPane | undefined {
  const { layout, focus } = open;
  if (layout === undefined || focus === undefined || chatPanes(layout).length < 2) return undefined;
  return nextChatPane(layout, focus.paneId, step);
}

/**
 * The chat thread commands act on: the one beside the route's while the user's last touch was in it.
 * Typing there leaves the route alone, since going there would close the keyboard.
 */
export const touchedChatAtom = Atom.make<WorkspaceThread | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("touched-chat"),
);

/** The threads another pane can show: what search finds on connected machines, less what is open. */
export function threadsToOpenBeside(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  connected: ReadonlyArray<EnvironmentId>,
  chats: ReadonlyArray<ChatPane>,
): ReadonlyArray<EnvironmentThreadShell> {
  const open = new Set(chats.map(({ tab }) => tab?.id));
  return filterSearchableThreads(threads).filter(
    ({ environmentId, id }) =>
      connected.includes(environmentId) &&
      !open.has(workspaceTabId({ environmentId, threadId: id })),
  );
}
