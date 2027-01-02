import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { type Destination, defineDestination } from "./activation.ts";

import type { EnvironmentThreadShell } from "./state/models.ts";
import { selectTab } from "./workspaceTabs.ts";
import { filterSearchableThreads } from "./state/threadSearch.ts";

import {
  type ChatFocus,
  type ChatPane,
  chatPaneAt,
  chatPanes,
  chatTabPlace,
  type ChatTabPlace,
  chatTabs,
  CLOSED_PANE,
  closeChatTab,
  keepChatTab,
  openChatTab,
  paneWithChat,
  MIN_CHAT_HEIGHT,
  type PaneEdge,
  resolveChatFocus,
  showPageInLayout,
  splitChatPane,
  stepChatTabInPane,
  tabsetsOf,
  type WorkspaceLayout,
  workspaceTabId,
  type WorkspaceThread,
} from "./workspaceLayout.ts";

/**
 * The chats a mobile window has open, in the same layout a split web window has. The window's route
 * names the one it is on. A tablet draws that one and one beside it, and a phone one at a time. A
 * pane can have several chats as tabs, of which it shows one.
 */
export interface OpenChats {
  readonly layout: WorkspaceLayout | undefined;
  readonly focus: ChatFocus | undefined;
  /** Chats whose tabs closed, the latest first, to open again where they were. Kept in memory only. */
  readonly closed?: ReadonlyArray<ClosedChat>;
}

export interface ClosedChat {
  readonly thread: WorkspaceThread;
  readonly place: ChatTabPlace;
}

const threadOf = ({ environmentId, threadId }: WorkspaceThread): WorkspaceThread => ({
  environmentId,
  threadId,
});

/** As many closed chats as reopening goes back through. */
const MAX_CLOSED_CHATS = 20;

export const NO_OPEN_CHATS: OpenChats = { layout: undefined, focus: undefined };

export const openChatsAtom = Atom.make<OpenChats>(NO_OPEN_CHATS).pipe(
  Atom.keepAlive,
  Atom.withLabel("open-chats"),
);

/** As many panes as a phone's menu lists without scrolling. Tabs of a pane have no limit. */
const MAX_CHAT_PANES = 6;

/** A composer's buttons stay in one row at the width of the smallest phone. */
const MIN_MOBILE_CHAT_WIDTH = 320;

export interface ShownChats {
  /** What to keep as `openChatsAtom` once this is on screen. The same object when nothing changed. */
  readonly open: OpenChats;
  /** In the order a switcher lists them, the one the route names included. */
  readonly chats: ReadonlyArray<ChatPane>;
  /** There is more than one chat, in panes or as tabs of one, to switch between. */
  readonly hasOthers: boolean;
  /** The chat drawn with the route's, and the side of the route's chat it is on. */
  readonly beside: { readonly pane: ChatPane; readonly edge: PaneEdge } | undefined;
  /** The sides another chat can be opened at. None says that it would take the screen instead. */
  readonly roomAt: ReadonlyArray<"right" | "bottom">;
  /** Another chat can have a pane of its own. A chat can always open as a tab. */
  readonly canOpenPane: boolean;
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
    open: layout === open.layout && focus === open.focus ? open : { ...open, layout, focus },
    chats,
    hasOthers: chatTabs(layout).length > 1,
    beside: roomAt.length === 0 ? undefined : chatBeside(layout, paneId, fitsDown),
    roomAt,
    canOpenPane: chats.length < MAX_CHAT_PANES,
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

/** Shows a chat that waits as a tab of a pane other than the route's. */
export function showOpenChatTab(open: OpenChats, thread: WorkspaceThread): OpenChats {
  const next = open.layout && selectTab(open.layout, workspaceTabId(thread));
  return next === undefined ? open : { ...open, layout: next };
}

/** Opens a thread as a tab of the route's pane, which the route then goes to. */
export function openOpenChatTab(open: OpenChats, thread: WorkspaceThread): OpenChats {
  const paneId = open.focus?.paneId;
  const next =
    open.layout && paneId !== undefined ? openChatTab(open.layout, paneId, thread) : undefined;
  return next === undefined ? open : { ...open, layout: next };
}

/**
 * Adds a chat after the tabs of a pane and leaves the pane on the tab it showed. Undefined when the
 * thread is already open, or the pane has no chat to stay on.
 */
export function openChatTabBehind(
  layout: WorkspaceLayout,
  paneId: string,
  thread: WorkspaceThread,
): WorkspaceLayout | undefined {
  const pane = chatPanes(layout).find(({ id }) => id === paneId);
  if (pane?.tab === undefined || paneWithChat(layout, thread) !== undefined) return undefined;
  const next = openChatTab(layout, pane.id, thread, pane.chats.length);
  if (next === undefined) return undefined;
  const shownId = tabsetsOf(layout.root).find(({ id }) => id === pane.id)?.selectedId;
  return selectTab(next, shownId ?? pane.tab.id) ?? next;
}

/**
 * Opens a thread behind or beside the chat the route names. `show` is true when the route must go to
 * the thread as well: it is wanted focused, or there are no chats to keep. With as many panes as
 * there can be, a thread asked for beside takes a tab.
 */
export function openChatWithIntent(
  open: OpenChats,
  thread: WorkspaceThread,
  intent: "background" | "beside",
): { readonly open: OpenChats; readonly show: boolean } {
  const paneId = open.focus?.paneId;
  if (open.layout === undefined || paneId === undefined) return { open, show: true };
  if (intent === "beside") {
    const hasRoom = chatPanes(open.layout).length < MAX_CHAT_PANES;
    return {
      open: hasRoom ? openChatBeside(open, thread, "right") : openOpenChatTab(open, thread),
      show: true,
    };
  }
  const layout = openChatTabBehind(open.layout, paneId, thread);
  return { open: layout === undefined ? open : { ...open, layout }, show: false };
}

/**
 * A thread on a mobile client. `show` is what a plain tap does, and also runs where the thread is
 * wanted focused or there are no chats to keep.
 */
export function chatDestination(
  store: { readonly get: () => OpenChats; readonly set: (open: OpenChats) => void },
  thread: WorkspaceThread,
  show: () => void,
): Destination {
  const openAs = (intent: "background" | "beside") => () => {
    const opened = openChatWithIntent(store.get(), thread, intent);
    store.set(opened.open);
    if (opened.show) show();
  };
  return defineDestination({
    open: show,
    background: openAs("background"),
    beside: openAs("beside"),
  });
}

/**
 * Closes a chat's tab. `next` is the chat the route has to go to, when it is the one that closed:
 * the one its pane shows then, or the chat beside. The last chat stays.
 */
export function closeOpenChatTab(
  open: OpenChats,
  thread: WorkspaceThread,
  { remember = true }: { readonly remember?: boolean } = {},
): { readonly open: OpenChats; readonly next: WorkspaceThread | undefined } {
  const closed = open.layout && closeChatTab(open.layout, thread);
  const place = open.layout && chatTabPlace(open.layout, thread);
  if (closed === undefined || open.layout === undefined || place === undefined) {
    return { open, next: undefined };
  }
  const remembered = remember
    ? {
        closed: [{ thread: threadOf(thread), place }, ...(open.closed ?? [])].slice(
          0,
          MAX_CLOSED_CHATS,
        ),
      }
    : {};
  const routeTabId = chatPanes(open.layout).find(({ id }) => id === open.focus?.paneId)?.tab?.id;
  if (routeTabId !== workspaceTabId(thread)) {
    return { open: { ...open, ...remembered, layout: closed.layout }, next: undefined };
  }
  const next = chatPanes(closed.layout).find(({ id }) => id === closed.nextPaneId)?.tab;
  return {
    open: {
      ...open,
      ...remembered,
      layout: closed.layout,
      // Until the route gets there it still names the chat that closed, which must not open again.
      focus: { paneId: closed.nextPaneId, leaving: routeTabId },
    },
    next: next?.data,
  };
}

/** Closes every chat but one, in panes and as tabs. */
export function keepOpenChat(open: OpenChats, thread: WorkspaceThread): OpenChats {
  if (open.layout === undefined) return open;
  const keptId = workspaceTabId(thread);
  const layout = chatTabs(open.layout).reduce(
    (rest, tab) => (tab.id === keptId ? rest : (closeChatTab(rest, tab.data)?.layout ?? rest)),
    open.layout,
  );
  return layout === open.layout ? open : { ...open, layout };
}

/** Closes a chat whose thread is gone, wherever it is. It cannot be opened again. */
export function closeChatOf(open: OpenChats, thread: WorkspaceThread): OpenChats {
  const tabId = workspaceTabId(thread);
  const closed = open.closed?.some((chat) => workspaceTabId(chat.thread) === tabId)
    ? { ...open, closed: open.closed.filter((chat) => workspaceTabId(chat.thread) !== tabId) }
    : open;
  return closed.layout && paneWithChat(closed.layout, thread)
    ? closeOpenChatTab(closed, thread, { remember: false }).open
    : closed;
}

/**
 * Opens the chat that closed last where its tab was, or in the route's pane where that pane is gone.
 * `reopened` is the chat, which the route goes to. Chats open again elsewhere are passed over.
 */
export function reopenOpenChatTab(open: OpenChats): {
  readonly open: OpenChats;
  readonly reopened: WorkspaceThread | undefined;
} {
  const { layout } = open;
  const rest = (open.closed ?? []).filter(
    ({ thread }) => layout === undefined || paneWithChat(layout, thread) === undefined,
  );
  const [last, ...older] = rest;
  const routePaneId = open.focus?.paneId;
  if (layout === undefined || last === undefined || routePaneId === undefined) {
    return { open, reopened: undefined };
  }
  const hasPane = chatPanes(layout).some(({ id }) => id === last.place.paneId);
  const next = hasPane
    ? openChatTab(layout, last.place.paneId, last.thread, last.place.index)
    : openChatTab(layout, routePaneId, last.thread);
  return next === undefined
    ? { open, reopened: undefined }
    : { open: { ...open, layout: next, closed: older }, reopened: last.thread };
}

/** Whether a closed chat can be opened again. */
export const canReopenOpenChatTab = (open: OpenChats): boolean =>
  (open.closed ?? []).some(
    ({ thread }) => open.layout === undefined || paneWithChat(open.layout, thread) === undefined,
  );

/** What the menu of a chat's tab can do to it. */
export type ChatTabAction =
  | { readonly kind: "keep" }
  | { readonly kind: "move"; readonly step: 1 | -1 }
  /** `number` counts the chat panes from one, in reading order, to name the pane. */
  | { readonly kind: "to-pane"; readonly paneId: string; readonly number: number }
  | { readonly kind: "split"; readonly edge: "right" | "bottom" }
  | { readonly kind: "close" }
  | { readonly kind: "close-others" };

/** The actions of a chat tab's menu that would change something, in the order the menu lists them. */
export function chatTabActions(
  shown: ShownChats,
  thread: WorkspaceThread,
): ReadonlyArray<ChatTabAction> {
  const { layout } = shown.open;
  if (layout === undefined) return [];
  const pane = paneWithChat(layout, thread);
  if (pane === undefined) return [];
  const tabId = workspaceTabId(thread);
  const candidates: ReadonlyArray<ChatTabAction> = [
    { kind: "keep" },
    { kind: "move", step: -1 },
    { kind: "move", step: 1 },
    ...chatPanes(layout).flatMap(({ id }, index): ReadonlyArray<ChatTabAction> =>
      id === pane.id ? [] : [{ kind: "to-pane", paneId: id, number: index + 1 }],
    ),
    ...(shown.canOpenPane
      ? shown.roomAt.map((edge): ChatTabAction => ({ kind: "split", edge }))
      : []),
    { kind: "close" },
    { kind: "close-others" },
  ];
  return candidates.filter((action) => {
    switch (action.kind) {
      case "keep":
        return pane.chats.find(({ id }) => id === tabId)?.data.kept !== true;
      case "close":
        return chatTabs(layout).length > 1;
      case "close-others":
        return pane.chats.length > 1;
      default:
        return runChatTabAction(shown.open, thread, action).open !== shown.open;
    }
  });
}

/**
 * Does what a chat tab's menu chose. `next` is the chat the route has to go to: the one that closed
 * took the route's, or a chat moved into the route's pane, which shows it.
 */
export function runChatTabAction(
  open: OpenChats,
  thread: WorkspaceThread,
  action: ChatTabAction,
): { readonly open: OpenChats; readonly next: WorkspaceThread | undefined } {
  const { layout } = open;
  if (layout === undefined) return { open, next: undefined };
  const moved = (next: WorkspaceLayout | undefined, goTo?: WorkspaceThread) =>
    next === undefined
      ? { open, next: undefined }
      : { open: { ...open, layout: next }, next: goTo };
  switch (action.kind) {
    case "keep":
      return moved(keepChatTab(layout, thread));
    case "move":
      return moved(stepChatTabInPane(layout, thread, action.step));
    case "to-pane":
      return moved(
        openChatTab(layout, action.paneId, thread),
        action.paneId === open.focus?.paneId ? threadOf(thread) : undefined,
      );
    case "split": {
      const from = paneWithChat(layout, thread);
      return moved(from && splitChatPane(layout, from.id, action.edge, thread)?.layout);
    }
    case "close":
      return closeOpenChatTab(open, thread);
    case "close-others": {
      const pane = paneWithChat(layout, thread);
      const tabId = workspaceTabId(thread);
      const routeTabId = chatPanes(layout).find(({ id }) => id === open.focus?.paneId)?.tab?.id;
      const others = (pane?.chats ?? []).filter(({ id }) => id !== tabId);
      const closed = others.reduce(
        (rest, { data }) => closeOpenChatTab(rest, data).open,
        showOpenChatTab(open, thread),
      );
      // The route's chat was one of those that closed, so the route goes to the one kept.
      const wasRoute = others.some(({ id }) => id === routeTabId);
      return { open: closed, next: wasRoute ? threadOf(thread) : undefined };
    }
  }
}

/**
 * The chat a step away in the switcher's order, around the ends, or undefined when there is only one.
 * It goes through every chat, those waiting as tabs of a pane included.
 */
export function nextOpenChat(open: OpenChats, step: 1 | -1): WorkspaceThread | undefined {
  const { layout, focus } = open;
  if (layout === undefined || focus === undefined) return undefined;
  const tabs = chatTabs(layout);
  const routeTabId = chatPanes(layout).find(({ id }) => id === focus.paneId)?.tab?.id;
  const index = tabs.findIndex(({ id }) => id === routeTabId);
  if (tabs.length < 2 || index === -1) return undefined;
  const next = tabs[(index + step + tabs.length) % tabs.length];
  return next && threadOf(next.data);
}

/**
 * The chat thread commands act on: the one beside the route's while the user's last touch was in it.
 * Typing there leaves the route alone, since going there would close the keyboard.
 */
export const touchedChatAtom = Atom.make<WorkspaceThread | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("touched-chat"),
);

/** The threads another pane or tab can show: what search finds on connected machines, less what is open. */
export function threadsToOpenBeside(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  connected: ReadonlyArray<EnvironmentId>,
  chats: ReadonlyArray<ChatPane>,
): ReadonlyArray<EnvironmentThreadShell> {
  const open = new Set(chats.flatMap(({ chats: tabs }) => tabs.map(({ id }) => id)));
  return filterSearchableThreads(threads).filter(
    ({ environmentId, id }) =>
      connected.includes(environmentId) &&
      !open.has(workspaceTabId({ environmentId, threadId: id })),
  );
}
