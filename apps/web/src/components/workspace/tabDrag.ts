import {
  isChatPaneId,
  isHomePaneId,
  type PaneEdge,
  workspaceTabId,
} from "@t3tools/client-runtime/workspace-layout";
import type { WindowPlace } from "@t3tools/client-runtime/workspace-windows";
import { useSyncExternalStore } from "react";

import { type DropRect, dropRect } from "~/components/chat/threadContextDrag";
import { canMoveTo, type MovedTabs, moveTo, windowOfMoved } from "~/extraWindows";
import { threadPopoutsSupported, useThreadPopoutStore } from "~/threadPopoutStore";
import { paneOfSurface } from "~/threadTabs";
import { mainWorkspaceWindowId } from "~/workspaceLayoutStore";
import { readChatTabPlace } from "~/chatPanes";

import { openNewWindow } from "./tabMoves";

// Dragging tabs out of the strip they are in. Within it `@dnd-kit` sorts them. A mouse drags them as the
// browser drags any element, which reaches every window of the app, on every system. A finger or a pen
// does not leave its window that way, and moves them by its own events.

/** How much of a pane, from each side, takes a dropped tab to that side. */
const EDGE_SHARE = 0.3;
/** How far from its strip a tab still sorts, so that a shaky hand does not pull it out. */
const STRIP_SLOP = 10;

interface TabDrop {
  readonly windowId: string;
  /** Undefined for where the window has room. */
  readonly place: WindowPlace | undefined;
  readonly rect: DropRect;
  /** The tab goes between others, at a line, and not in place of a part of a pane. */
  readonly isLine: boolean;
}

export interface DraggedTabs {
  readonly moved: MovedTabs;
  readonly title: string;
  readonly count: number;
  /** The strip that sorts the tabs itself while they are over it. */
  readonly strip?: Element | null | undefined;
}

interface TabDrag extends Pick<DraggedTabs, "title" | "count"> {
  /** The document of the window the pointer is over. */
  readonly document: Document;
  readonly x: number;
  readonly y: number;
  /** The system draws what is dragged at the pointer, also outside of the windows. */
  readonly isNative: boolean;
  readonly drop: TabDrop | null;
}

let drag: TabDrag | null = null;
const listeners = new Set<() => void>();

function setDrag(next: TabDrag | null) {
  if (drag === next) return;
  // A page in a frame would take the pointer, and the drop with it. The browser pages of every
  // window read the mark of this page's own document, which the other windows copy.
  for (const marked of new Set([document, (next ?? drag)?.document])) {
    marked?.documentElement.toggleAttribute("data-workspace-tab-drag", isMarked || next !== null);
  }
  drag = next;
  for (const listener of listeners) listener();
}

export function useTabDrag(): TabDrag | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => drag,
    () => null,
  );
}

const TAB_PANE_SELECTOR = "[data-tab-pane]";
const STRIP_SELECTOR = "[data-right-panel-tabbar]";
const CHAT_TAB_SELECTOR = "[data-chat-tab]";

/** Whether a point is at the strip a tab is dragged from, where the strip itself sorts it. */
export function isAtStrip(strip: Element | null | undefined, point: Point): boolean {
  const bar = strip?.closest(STRIP_SELECTOR)?.getBoundingClientRect();
  return (
    bar !== undefined &&
    point.x >= bar.left - STRIP_SLOP &&
    point.x <= bar.right + STRIP_SLOP &&
    point.y >= bar.top - STRIP_SLOP &&
    point.y <= bar.bottom + STRIP_SLOP
  );
}

interface Point {
  readonly x: number;
  readonly y: number;
}

const windowIdOf = (document: Document): string =>
  useThreadPopoutStore.getState().popouts.find(({ window }) => window.document === document)?.key ??
  mainWorkspaceWindowId();

/** Whether the tabs are chats, which go among other chats, and not a chat's tabs. */
const isOfChats = (moved: MovedTabs): boolean =>
  moved.kind === "chat" || (moved.kind === "pane" && isChatPaneId(moved.paneId));

/** The pane that has the tabs now, if it is in this window. */
function paneOfMoved(moved: MovedTabs, windowId: string): string | undefined {
  if (windowOfMoved(moved) !== windowId) return undefined;
  if (moved.kind === "pane") return moved.paneId;
  if (moved.kind === "chat") return readChatTabPlace(moved.threadRef)?.paneId;
  const [first] = moved.surfaces;
  return first && paneOfSurface(moved.threadRef, first.id)?.paneId;
}

/** Where the tabs would go, if they were let go at a point of a window. Null where nothing takes them. */
function findDrop(document: Document, point: Point, moved: MovedTabs): TabDrop | null {
  const windowId = windowIdOf(document);
  const at = document.elementFromPoint(point.x, point.y);
  if (!at) return null;
  const isAway = windowOfMoved(moved) !== windowId;
  return (
    dropOnPane(windowId, at, point, moved) ??
    (isAway ? dropOnWindow(windowId, document, moved) : null)
  );
}

function dropOnPane(windowId: string, at: Element, point: Point, moved: MovedTabs): TabDrop | null {
  const allowed = (place: WindowPlace, rect: DropRect, isLine = false): TabDrop | null =>
    canMoveTo(moved, windowId, place) ? { windowId, place, rect, isLine } : null;
  const ofChats = isOfChats(moved);
  const pane = at.closest<HTMLElement>(TAB_PANE_SELECTOR);
  const strip = at.closest<HTMLElement>(STRIP_SELECTOR);
  const tabPaneId = pane?.dataset["tabPane"];
  if (pane && strip && tabPaneId !== undefined && (!ofChats || isChatPaneId(tabPaneId))) {
    const line = lineIn(strip, point, ofChats ? moved : undefined);
    return allowed({ paneId: tabPaneId, index: line.index }, line.rect, true);
  }
  const frame = at.closest<HTMLElement>("[data-tabset-id]");
  const paneId = (ofChats ? undefined : tabPaneId) ?? frame?.dataset["tabsetId"];
  if (paneId === undefined) return null;
  const isHome = isHomePaneId(paneId);
  const rect = (isHome ? pane : (frame ?? pane))?.getBoundingClientRect();
  if (rect === undefined) return null;
  const into = (): TabDrop | null =>
    paneOfMoved(moved, windowId) === paneId ? null : allowed({ paneId }, dropRect(rect, "center"));
  if (isHome) return into();
  const edges = edgesByDistance(point, rect);
  const nearest = edges.find(({ edge }) => canMoveTo(moved, windowId, { paneId, edge }));
  const beside = (edge: PaneEdge) => allowed({ paneId, edge }, dropRect(rect, edge));
  if (nearest !== undefined && nearest.distance < EDGE_SHARE) return beside(nearest.edge);
  // A pane of other tabs does not take them, only next to it.
  const isOther = isChatPaneId(paneId) !== ofChats || !ofChats;
  return into() ?? (nearest === undefined || !isOther ? null : beside(nearest.edge));
}

/** For a place of another window that is no pane for them: where that window has room. */
function dropOnWindow(windowId: string, document: Document, moved: MovedTabs): TabDrop | null {
  if (!canMoveTo(moved, windowId)) return null;
  const panes = [
    ...document.querySelectorAll<HTMLElement>("[data-workspace-window] [data-tabset-id]"),
  ].filter(({ dataset }) => !isHomePaneId(dataset["tabsetId"] ?? ""));
  const chat = panes.find(({ dataset }) => isChatPaneId(dataset["tabsetId"] ?? ""));
  // As `giveChat` and `giveTabs` have it: a chat goes among the others, and tabs beside the last pane.
  const ofChats = isOfChats(moved);
  const pane = ofChats ? (chat ?? panes[0]) : panes.at(-1);
  const edge =
    pane === undefined || (ofChats && pane === chat) ? "center" : ofChats ? "left" : "right";
  const rect = dropRect((pane ?? document.body).getBoundingClientRect(), edge);
  return { windowId, place: undefined, rect, isLine: false };
}

function edgesByDistance(point: Point, pane: DOMRect) {
  const across = (point.x - pane.left) / pane.width;
  const down = (point.y - pane.top) / pane.height;
  return (
    [
      { edge: "left", distance: across },
      { edge: "right", distance: 1 - across },
      { edge: "top", distance: down },
      { edge: "bottom", distance: 1 - down },
    ] as const
  ).toSorted((left, right) => left.distance - right.distance);
}

/**
 * The place between the tabs of a strip that is nearest to a point. For `chats` it is among the chats there,
 * and its index leaves the dragged one out.
 */
function lineIn(
  strip: HTMLElement,
  point: Point,
  chats: MovedTabs | undefined,
): { index: number; rect: DropRect } {
  const draggedId = chats?.kind === "chat" ? workspaceTabId(chats.threadRef) : undefined;
  const tabs = Array.from(
    strip.querySelectorAll<HTMLElement>(
      chats === undefined ? `[data-active-tab]:not(${CHAT_TAB_SELECTOR})` : CHAT_TAB_SELECTOR,
    ),
    (tab) => ({
      isDragged: draggedId !== undefined && tab.dataset["chatTab"] === draggedId,
      rect: tab.getBoundingClientRect(),
    }),
  );
  const before = tabs.filter(({ rect }) => point.x > rect.left + rect.width / 2);
  const bar = strip.getBoundingClientRect();
  const next = tabs[before.length]?.rect;
  const last = before.at(-1)?.rect;
  const left = next ? next.left - 2 : last ? last.right + 1 : bar.left + 8;
  return {
    index: before.filter(({ isDragged }) => !isDragged).length,
    rect: { left, top: bar.top + 4, width: 2, height: bar.height - 8 },
  };
}

/** Draws where the tabs would go at a point, unless their own strip sorts them there. Says whether it does not. */
export function moveTabDrag(
  document: Document,
  point: Point,
  { moved, title, count, strip }: DraggedTabs,
  isNative = false,
): boolean {
  if (strip?.ownerDocument === document && isAtStrip(strip, point)) {
    setDrag(null);
    return false;
  }
  setDrag({ document, ...point, title, count, isNative, drop: findDrop(document, point, moved) });
  return true;
}

export const endTabDrag = (): void => setDrag(null);

/** Moves the tabs to where they were let go. Says whether anything took them. */
export function dropTabs(document: Document, point: Point, { moved }: DraggedTabs): boolean {
  const drop = findDrop(document, point, moved);
  endTabDrag();
  return drop !== null && moveTo(moved, drop.windowId, drop.place);
}

// The browser's own drags.

/** Names the drag for what else listens to drags, such as a composer that takes files. */
const TAB_DRAG_TYPE = "application/x-mearcode-tab";

interface NativeDrag extends DraggedTabs {
  /** Where the pointer is, or null outside of the app's windows. */
  over: { readonly document: Document; readonly point: Point } | null;
  /** Hears that the drag is over, and whether the tabs were let go where their own strip sorts them. */
  readonly onEnd: (isInStrip: boolean) => void;
}
let native: NativeDrag | null = null;
/** A frame has to let go of the pointer before it is over it, so the mark is there from the start. */
let isMarked = false;

/** A label that the system draws at the pointer. It is a picture from then on. */
function setDragLabel(event: DragEvent, { title, count }: DraggedTabs): void {
  const source = event.target as Element;
  const label = source.ownerDocument.body.appendChild(source.ownerDocument.createElement("div"));
  label.className =
    "pointer-events-none fixed -left-[9999px] top-0 max-w-64 truncate rounded-md border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground";
  label.textContent = count > 1 ? `${title} +${count - 1}` : title;
  event.dataTransfer?.setDragImage(label, -12, -12);
  setTimeout(() => label.remove());
}

/** Starts a drag of tabs with the mouse, for the `dragstart` of what shows them. */
export function startNativeTabDrag(
  event: DragEvent,
  dragged: DraggedTabs,
  onEnd: NativeDrag["onEnd"] = () => {},
): void {
  const { dataTransfer } = event;
  const source = (event.target as Element).ownerDocument;
  if (dataTransfer === null) return;
  event.stopPropagation();
  dataTransfer.effectAllowed = "move";
  dataTransfer.setData(TAB_DRAG_TYPE, "");
  setDragLabel(event, dragged);
  const point = { x: event.clientX, y: event.clientY };
  const started: NativeDrag = { ...dragged, over: { document: source, point }, onEnd };
  native = started;
  // Chromium ends a drag whose start changes what is under the pointer.
  setTimeout(() => {
    if (native !== started) return;
    isMarked = true;
    document.documentElement.toggleAttribute("data-workspace-tab-drag", true);
  });
  source.addEventListener(
    "dragend",
    (ended) => {
      const { over } = started;
      // Windows says this before the `drop` of what a window accepted.
      if (over !== null && ended.dataTransfer?.dropEffect === "move") {
        dropNativeTabDrag(started, over);
        return;
      }
      if (!endNativeTabDrag(started, false)) return;
      // Let go outside of every window. A drag that is cancelled there looks the same.
      if (over === null && threadPopoutsSupported) {
        void openNewWindow(started.moved, { atPointer: true });
      }
    },
    { capture: true, once: true },
  );
}

/** Ends a drag where the tabs were let go, unless it has ended. */
function dropNativeTabDrag(
  dropped: NativeDrag,
  { document, point }: NonNullable<NativeDrag["over"]>,
): void {
  const isInStrip = dropped.strip?.ownerDocument === document && isAtStrip(dropped.strip, point);
  if (endNativeTabDrag(dropped, isInStrip) && !isInStrip) dropTabs(document, point, dropped);
}

/** Says whether the drag was still on. */
function endNativeTabDrag(ended: NativeDrag, isInStrip: boolean): boolean {
  if (native !== ended) return false;
  native = null;
  isMarked = false;
  document.documentElement.toggleAttribute("data-workspace-tab-drag", false);
  endTabDrag();
  ended.onEnd(isInStrip);
  return true;
}

/** Has a window take tabs that are dragged over it, until the returned function is called. */
export function takeTabDrops(view: Window): () => void {
  const { document } = view;
  const pointOf = ({ clientX, clientY }: DragEvent): Point => ({ x: clientX, y: clientY });
  const onDragOver = (event: DragEvent) => {
    if (native === null) return;
    native.over = { document, point: pointOf(event) };
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    moveTabDrag(document, pointOf(event), native, true);
  };
  const onDragLeave = (event: DragEvent) => {
    // Null when the pointer leaves the window, and not for another element in it.
    if (native === null || event.relatedTarget !== null) return;
    if (native.over?.document === document) native.over = null;
    if (drag?.document === document) endTabDrag();
  };
  const onDrop = (event: DragEvent) => {
    if (native === null) return;
    event.preventDefault();
    event.stopPropagation();
    // Here, since a tab that leaves its window takes the `dragend` with it that its document would hear.
    dropNativeTabDrag(native, { document, point: pointOf(event) });
  };
  const events = [
    ["dragenter", onDragOver],
    ["dragover", onDragOver],
    ["dragleave", onDragLeave],
    ["drop", onDrop],
  ] as const;
  for (const [type, listener] of events) document.addEventListener(type, listener, true);
  return () => {
    for (const [type, listener] of events) document.removeEventListener(type, listener, true);
  };
}
