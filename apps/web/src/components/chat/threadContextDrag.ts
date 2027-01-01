import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isChatPaneId,
  isHomePaneId,
  type PaneEdge,
} from "@t3tools/client-runtime/workspace-layout";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type RefObject, useEffect, useEffectEvent, useSyncExternalStore } from "react";

import { chatDropEdge, openChatBeside, openChatInNewTab } from "../../chatPanes";
import type { ThreadContextDropRef } from "./threadContextDrop.logic";

export const THREAD_CONTEXT_DROP_EVENT = "t3-thread-context-drop";

export function useThreadContextDrop(
  targetRef: RefObject<EventTarget | null>,
  environmentId: EnvironmentId,
  targetKey: string,
  onDrop: (refs: ReadonlyArray<ThreadContextDropRef>, isActive: () => boolean) => void,
) {
  const handleDrop = useEffectEvent(onDrop);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes the target element to thread-context drop events and marks old drops inactive
  useEffect(() => {
    const target = targetRef.current;
    if (!target) return;
    let active = true;
    const listener = (event: Event) =>
      handleDrop((event as CustomEvent<ReadonlyArray<ThreadContextDropRef>>).detail, () => active);
    target.addEventListener(THREAD_CONTEXT_DROP_EVENT, listener);
    return () => {
      active = false;
      target.removeEventListener(THREAD_CONTEXT_DROP_EVENT, listener);
    };
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new environment or target ends the previous listener, so isActive reports false to drops still in flight for it.
    environmentId,
    targetKey,
    targetRef,
  ]);
}

const DROP_TARGET_ATTRIBUTE = "data-thread-context-drop";
const DROP_OVER_ATTRIBUTE = "data-thread-context-over";

export interface ThreadContextDragGhost {
  readonly x: number;
  readonly y: number;
  readonly title: string;
  readonly count: number;
  /** Where the thread would open, if it is let go here. */
  readonly pane: PaneDrop | null;
}

export interface DropRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

interface PaneDrop {
  readonly paneId: string;
  readonly edge: PaneEdge | "center";
  readonly rect: DropRect;
}

let ghost: ThreadContextDragGhost | null = null;
const listeners = new Set<() => void>();

function setGhost(next: ThreadContextDragGhost | null) {
  if (ghost === next) return;
  ghost = next;
  for (const listener of listeners) listener();
}

export function useThreadContextDragGhost(): ThreadContextDragGhost | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => ghost,
    () => null,
  );
}

let overTarget: HTMLElement | null = null;

function findDropTarget(point: { x: number; y: number }): HTMLElement | null {
  return (
    document
      .elementFromPoint(point.x, point.y)
      ?.closest<HTMLElement>(`[${DROP_TARGET_ATTRIBUTE}]`) ?? null
  );
}

/** A composer takes threads as context. The rest of a chat opens one thread at its nearest edge. */
function findPaneDrop(point: { x: number; y: number }, count: number): PaneDrop | null {
  if (count !== 1 || findDropTarget(point) !== null) return null;
  const pane = document
    .elementFromPoint(point.x, point.y)
    ?.closest("[data-chat-pane], [data-tab-pane]")
    ?.closest<HTMLElement>("[data-tabset-id]");
  const paneId = pane?.dataset["tabsetId"];
  if (!pane || paneId === undefined || isHomePaneId(paneId)) return null;
  const rect = pane.getBoundingClientRect();
  const edge = chatDropEdge(point, rect);
  // A pane without a chat has none to replace.
  if (edge === "center" && !isChatPaneId(paneId)) return null;
  return { paneId, edge, rect: dropRect(rect, edge) };
}

/** The part of a pane that something dropped there would take. */
export function dropRect(
  { left, top, width, height }: DropRect,
  edge: PaneEdge | "center",
): DropRect {
  switch (edge) {
    case "left":
      return { left, top, width: width / 2, height };
    case "right":
      return { left: left + width / 2, top, width: width / 2, height };
    case "top":
      return { left, top, width, height: height / 2 };
    case "bottom":
      return { left, top: top + height / 2, width, height: height / 2 };
    case "center":
      return { left, top, width, height };
  }
}

// A page in a frame would take the pointer, and the drop with it.
const markDragging = (dragging: boolean) =>
  document.documentElement.toggleAttribute("data-workspace-tab-drag", dragging);

export function moveThreadContextDrag(
  point: { x: number; y: number },
  label: { title: string; count: number },
  opensPanes = true,
) {
  markDragging(true);
  const target = findDropTarget(point);
  if (target !== overTarget) {
    overTarget?.removeAttribute(DROP_OVER_ATTRIBUTE);
    target?.setAttribute(DROP_OVER_ATTRIBUTE, "true");
    overTarget = target;
  }
  setGhost({
    x: point.x,
    y: point.y,
    ...label,
    pane: opensPanes ? findPaneDrop(point, label.count) : null,
  });
}

export function endThreadContextDrag() {
  overTarget?.removeAttribute(DROP_OVER_ATTRIBUTE);
  overTarget = null;
  markDragging(false);
  setGhost(null);
}

export function dropThreadContext(
  point: { x: number; y: number },
  threads: ReadonlyArray<ThreadContextDropRef>,
): boolean {
  const target = findDropTarget(point);
  const pane = findPaneDrop(point, threads.length);
  const [thread] = threads;
  if (pane !== null && thread !== undefined) {
    const threadRef = scopeThreadRef(thread.environmentId, thread.threadId);
    if (pane.edge === "center") openChatInNewTab(threadRef, pane.paneId);
    else openChatBeside(threadRef, pane.edge, pane.paneId);
    return true;
  }
  if (!target || threads.length === 0) return false;
  target.dispatchEvent(new CustomEvent(THREAD_CONTEXT_DROP_EVENT, { detail: threads }));
  return true;
}

export function threadContextDropTargetProps() {
  return { [DROP_TARGET_ATTRIBUTE]: "true" } as const;
}
