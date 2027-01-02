import type { PaneEdge } from "@t3tools/client-runtime/workspace-layout";
import {
  isHomePaneId,
  isChatPaneId,
  workspaceTabId,
} from "@t3tools/client-runtime/workspace-layout";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useSyncExternalStore } from "react";

import { type DropRect, dropRect } from "~/components/chat/threadContextDrag";
import type { RightPanelSurface } from "~/rightPanelStore";
import { canMoveChatTab, type ChatTabMove, moveChatTab, readChatTabPlace } from "~/chatPanes";
import { canMoveTabs, moveTabs, paneOfSurface, type TabMove } from "~/threadTabs";

// Dragging tabs out of the strip they are in. Within it `@dnd-kit` sorts them.

/** How much of a pane, from each side, takes a dropped tab to that side. */
const EDGE_SHARE = 0.3;
/** How far from its strip a tab still sorts, so that a shaky hand does not pull it out. */
const STRIP_SLOP = 10;

interface TabDrop<Move = TabMove> {
  readonly move: Move;
  readonly rect: DropRect;
  /** The tab goes between others, at a line, and not in place of a part of a pane. */
  readonly isLine: boolean;
}

interface TabDrag {
  readonly document: Document;
  readonly x: number;
  readonly y: number;
  readonly title: string;
  readonly count: number;
  readonly drop: TabDrop<TabMove | ChatTabMove> | null;
}

let drag: TabDrag | null = null;
const listeners = new Set<() => void>();

function setDrag(next: TabDrag | null) {
  if (drag === next) return;
  // A page in a frame would take the pointer, and the drop with it. The browser pages of every
  // window read the mark of this page's own document.
  for (const marked of new Set([document, (next ?? drag)?.document])) {
    marked?.documentElement.toggleAttribute("data-workspace-tab-drag", next !== null);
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

/** Where the tabs would go, if they were let go at a point. Null where no pane takes them. */
function findTabDrop(
  document: Document,
  point: Point,
  threadRef: ScopedThreadRef,
  surfaces: ReadonlyArray<RightPanelSurface>,
): TabDrop | null {
  const at = document.elementFromPoint(point.x, point.y);
  const [first] = surfaces;
  if (!at || first === undefined) return null;
  const allowed = (drop: TabDrop): TabDrop | null =>
    canMoveTabs(threadRef, surfaces, drop.move) ? drop : null;
  const pane = at.closest<HTMLElement>(TAB_PANE_SELECTOR);
  const strip = at.closest<HTMLElement>(STRIP_SELECTOR);
  const tabPaneId = pane?.dataset["tabPane"];
  if (pane && strip && tabPaneId !== undefined) {
    const line = lineIn(strip, point);
    return allowed({
      move: { to: "pane", paneId: tabPaneId, index: line.index },
      rect: line.rect,
      isLine: true,
    });
  }
  const frame = at.closest<HTMLElement>("[data-tabset-id]");
  const paneId = tabPaneId ?? frame?.dataset["tabsetId"];
  if (paneId === undefined) return null;
  const rect = (isHomePaneId(paneId) ? pane : (frame ?? pane))?.getBoundingClientRect();
  if (rect === undefined) return null;
  const into = (): TabDrop | null =>
    paneOfSurface(threadRef, first.id)?.paneId === paneId
      ? null
      : allowed({ move: { to: "pane", paneId }, rect: dropRect(rect, "center"), isLine: false });
  if (isHomePaneId(paneId)) return into();
  const moveTo = (edge: PaneEdge) => ({ to: "edge", paneId, edge }) as const;
  const beside = (edge: PaneEdge): TabDrop => ({
    move: moveTo(edge),
    rect: dropRect(rect, edge),
    isLine: false,
  });
  const edges = edgesByDistance(point, rect);
  const nearest = edges.find(({ edge }) => canMoveTabs(threadRef, surfaces, moveTo(edge)));
  if (nearest !== undefined && nearest.distance < EDGE_SHARE) return beside(nearest.edge);
  // Another chat does not take the tab in its pane, only next to it.
  return into() ?? (nearest === undefined || !isChatPaneId(paneId) ? null : beside(nearest.edge));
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

/** The place between the tabs of a strip that is nearest to a point. */
function lineIn(strip: HTMLElement, point: Point): { index: number; rect: DropRect } {
  const tabs = Array.from(strip.querySelectorAll("[data-active-tab]"), (tab) =>
    tab.getBoundingClientRect(),
  );
  const index = tabs.filter(({ left, width }) => point.x > left + width / 2).length;
  const bar = strip.getBoundingClientRect();
  const next = tabs[index];
  const last = tabs[index - 1];
  const left = next ? next.left - 2 : last ? last.right + 1 : bar.left + 8;
  return { index, rect: { left, top: bar.top + 4, width: 2, height: bar.height - 8 } };
}

export function moveTabDrag(
  document: Document,
  point: Point,
  label: { readonly title: string; readonly count: number },
  threadRef: ScopedThreadRef,
  surfaces: ReadonlyArray<RightPanelSurface>,
): void {
  setDrag({
    document,
    ...point,
    ...label,
    drop: findTabDrop(document, point, threadRef, surfaces),
  });
}

export const endTabDrag = (): void => setDrag(null);

/** Moves the tabs to where they were let go. Says whether a pane took them. */
export function dropTabs(
  document: Document,
  point: Point,
  threadRef: ScopedThreadRef,
  surfaces: ReadonlyArray<RightPanelSurface>,
): boolean {
  const drop = findTabDrop(document, point, threadRef, surfaces);
  endTabDrag();
  return drop !== null && moveTabs(threadRef, surfaces, drop.move);
}

// A chat's own tab goes among the chats of a pane, into a pane, or to an edge of one.

const CHAT_TAB_SELECTOR = "[data-chat-tab]";

/** The place between the chats of a strip that is nearest to a point, and its index without the dragged one. */
function chatLineIn(
  strip: HTMLElement,
  point: Point,
  threadRef: ScopedThreadRef,
): { index: number; rect: DropRect } {
  const draggedId = workspaceTabId(threadRef);
  const tabs = Array.from(strip.querySelectorAll<HTMLElement>(CHAT_TAB_SELECTOR), (tab) => ({
    isDragged: tab.dataset["chatTab"] === draggedId,
    rect: tab.getBoundingClientRect(),
  }));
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

function findChatTabDrop(
  document: Document,
  point: Point,
  threadRef: ScopedThreadRef,
): TabDrop<ChatTabMove> | null {
  const at = document.elementFromPoint(point.x, point.y);
  if (!at) return null;
  const allowed = (drop: TabDrop<ChatTabMove>): TabDrop<ChatTabMove> | null =>
    canMoveChatTab(threadRef, drop.move) ? drop : null;
  const strip = at.closest<HTMLElement>(STRIP_SELECTOR);
  const stripPaneId = strip?.closest<HTMLElement>(TAB_PANE_SELECTOR)?.dataset["tabPane"];
  if (strip && stripPaneId !== undefined && isChatPaneId(stripPaneId)) {
    const line = chatLineIn(strip, point, threadRef);
    return allowed({
      move: { to: "pane", paneId: stripPaneId, index: line.index },
      rect: line.rect,
      isLine: true,
    });
  }
  const frame = at.closest<HTMLElement>("[data-tabset-id]");
  const paneId = frame?.dataset["tabsetId"];
  if (frame === null || paneId === undefined || isHomePaneId(paneId)) return null;
  const rect = frame.getBoundingClientRect();
  const edge = edgesByDistance(point, rect).find(
    (candidate) =>
      candidate.distance < EDGE_SHARE &&
      canMoveChatTab(threadRef, { to: "edge", paneId, edge: candidate.edge }),
  );
  if (edge !== undefined) {
    return {
      move: { to: "edge", paneId, edge: edge.edge },
      rect: dropRect(rect, edge.edge),
      isLine: false,
    };
  }
  // Only a chat pane takes a chat as a tab, and not the one it is in already.
  if (!isChatPaneId(paneId) || readChatTabPlace(threadRef)?.paneId === paneId) return null;
  return allowed({ move: { to: "pane", paneId }, rect: dropRect(rect, "center"), isLine: false });
}

export function moveChatTabDrag(
  document: Document,
  point: Point,
  title: string,
  threadRef: ScopedThreadRef,
): void {
  setDrag({
    document,
    ...point,
    title,
    count: 1,
    drop: findChatTabDrop(document, point, threadRef),
  });
}

/** Moves a chat's tab to where it was let go. Says whether a pane took it. */
export function dropChatTab(document: Document, point: Point, threadRef: ScopedThreadRef): boolean {
  const drop = findChatTabDrop(document, point, threadRef);
  endTabDrag();
  return drop !== null && moveChatTab(threadRef, drop.move);
}
