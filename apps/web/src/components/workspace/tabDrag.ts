import type { PaneEdge } from "@t3tools/client-runtime/workspace-layout";
import {
  MIN_TAB_PANE_HEIGHT,
  MIN_TAB_PANE_WIDTH,
  isHomePaneId,
  isChatPaneId,
} from "@t3tools/client-runtime/workspace-layout";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useSyncExternalStore } from "react";

import { type DropRect, dropRect } from "~/components/chat/threadContextDrag";
import type { RightPanelSurface } from "~/rightPanelStore";
import { canMoveTabs, moveTabs, paneOfSurface, type TabMove } from "~/threadTabs";

// Dragging tabs out of the strip they are in. Within it `@dnd-kit` sorts them.

/** How much of a pane, from each side, takes a dropped tab to that side. */
const EDGE_SHARE = 0.3;
/** How far from its strip a tab still sorts, so that a shaky hand does not pull it out. */
const STRIP_SLOP = 10;

interface TabDrop {
  readonly move: TabMove;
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
  readonly drop: TabDrop | null;
}

let drag: TabDrag | null = null;
const listeners = new Set<() => void>();

function setDrag(next: TabDrag | null) {
  if (drag === next) return;
  // A page in a frame would take the pointer, and the drop with it.
  (next ?? drag)?.document.documentElement.toggleAttribute(
    "data-workspace-tab-drag",
    next !== null,
  );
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
  const beside = (edge: PaneEdge) =>
    allowed({ move: { to: "edge", paneId, edge }, rect: dropRect(rect, edge), isLine: false });
  const { nearest, isNear } = nearestEdge(point, rect);
  if (isNear && nearest !== undefined) return beside(nearest);
  // Another chat does not take the tab in its pane, only next to it.
  return into() ?? (nearest === undefined || !isChatPaneId(paneId) ? null : beside(nearest));
}

function nearestEdge(point: Point, pane: DOMRect) {
  const across = (point.x - pane.left) / pane.width;
  const down = (point.y - pane.top) / pane.height;
  const isWide = pane.width >= 2 * MIN_TAB_PANE_WIDTH;
  const isHigh = pane.height >= 2 * MIN_TAB_PANE_HEIGHT;
  const edges = [
    { edge: "left", distance: across, fits: isWide },
    { edge: "right", distance: 1 - across, fits: isWide },
    { edge: "top", distance: down, fits: isHigh },
    { edge: "bottom", distance: 1 - down, fits: isHigh },
  ] as const;
  const [nearest] = edges
    .filter(({ fits }) => fits)
    .toSorted((left, right) => left.distance - right.distance);
  return {
    nearest: nearest?.edge,
    isNear: nearest !== undefined && nearest.distance < EDGE_SHARE,
  };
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
