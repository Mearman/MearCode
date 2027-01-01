import {
  isChatPaneId,
  MIN_CHAT_HEIGHT,
  MIN_CHAT_WIDTH,
  MIN_TAB_PANE_HEIGHT,
  MIN_TAB_PANE_WIDTH,
} from "@t3tools/client-runtime/workspace-layout";
import { useGT } from "gt-react";
import { type KeyboardEvent, type PointerEvent, use, useRef, useState } from "react";

import { resizeChats } from "~/chatPanes";
import { isHTMLElementOfAnyWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";

import { WorkspaceIdContext } from "./workspaceWindowContext";

const KEYBOARD_STEP = 0.05;

interface Neighbours {
  readonly before: HTMLElement;
  readonly after: HTMLElement;
}

/** The two panes a divider is between, as the library draws them. */
function neighboursOf(divider: HTMLElement) {
  const before = divider.previousElementSibling;
  const after = divider.nextElementSibling;
  const splitId = divider.parentElement?.dataset["splitId"];
  if (!isHTMLElementOfAnyWindow(before) || !isHTMLElementOfAnyWindow(after) || !splitId) {
    return undefined;
  }
  const siblings = Array.from(divider.parentElement?.children ?? []);
  const index = siblings.filter((element) => element.matches("[data-panel]")).indexOf(before);
  return { before, after, splitId, index };
}

/**
 * The line between two panes. The library's own separator counts in shares of a split that the drawer
 * is part of, whose height is not a share. So this one measures the two panes, sizes them in place
 * while they are dragged, which renders nothing, and saves their shares at the end.
 */
export function ChatDivider({ orientation }: { readonly orientation: "horizontal" | "vertical" }) {
  const gt = useGT();
  const windowId = use(WorkspaceIdContext);
  const divider = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const isRow = orientation === "horizontal";
  const sizeOf = (element: HTMLElement) => {
    const { width, height } = element.getBoundingClientRect();
    return isRow ? width : height;
  };
  const minimumOf = (element: HTMLElement) => {
    const hasChat = Array.from(element.querySelectorAll<HTMLElement>("[data-tabset-id]")).some(
      ({ dataset }) => isChatPaneId(dataset["tabsetId"] ?? ""),
    );
    if (isRow) return hasChat ? MIN_CHAT_WIDTH : MIN_TAB_PANE_WIDTH;
    return hasChat ? MIN_CHAT_HEIGHT : MIN_TAB_PANE_HEIGHT;
  };
  const clamp = (size: number, total: number, { before, after }: Neighbours) => {
    const [first, second] = [minimumOf(before), minimumOf(after)];
    // Panes without room for both share what there is.
    return first + second > total
      ? (total * first) / (first + second)
      : Math.min(Math.max(size, first), total - second);
  };
  const save = (share: number) => {
    const between = divider.current && neighboursOf(divider.current);
    if (between && windowId !== null) {
      resizeChats(windowId, between.splitId, between.index, share);
    }
  };
  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    const between = neighboursOf(event.currentTarget);
    if (event.button !== 0 || between === undefined) return;
    event.preventDefault();
    const { currentTarget, pointerId } = event;
    currentTarget.setPointerCapture(pointerId);
    const { before, after } = between;
    const first = sizeOf(before);
    const total = first + sizeOf(after);
    const grow = Number(before.style.flexGrow) + Number(after.style.flexGrow);
    const start = isRow ? event.clientX : event.clientY;
    let share = first / total;
    const move = (moved: globalThis.PointerEvent) => {
      const size = clamp(first + (isRow ? moved.clientX : moved.clientY) - start, total, between);
      share = size / total;
      before.style.flexGrow = String(grow * share);
      after.style.flexGrow = String(grow * (1 - share));
    };
    const stop = (ended: globalThis.PointerEvent) => {
      currentTarget.removeEventListener("pointermove", move);
      currentTarget.removeEventListener("pointerup", stop);
      currentTarget.removeEventListener("pointercancel", stop);
      if (ended.type === "pointercancel") share = first / total;
      setDragging(false);
      save(share);
    };
    currentTarget.addEventListener("pointermove", move);
    currentTarget.addEventListener("pointerup", stop);
    currentTarget.addEventListener("pointercancel", stop);
    setDragging(true);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = isRow
      ? { ArrowLeft: -1, ArrowRight: 1 }[event.key]
      : { ArrowUp: -1, ArrowDown: 1 }[event.key];
    const between = neighboursOf(event.currentTarget);
    if (step === undefined || between === undefined) return;
    event.preventDefault();
    const first = sizeOf(between.before);
    const total = first + sizeOf(between.after);
    save(clamp(first + step * KEYBOARD_STEP * total, total, between) / total);
  };
  return (
    <div
      ref={divider}
      role="separator"
      aria-orientation={isRow ? "vertical" : "horizontal"}
      aria-label={gt`Resize panes`}
      tabIndex={0}
      data-chat-divider
      data-dragging={dragging || undefined}
      className={cn(
        "relative z-20 shrink-0 touch-none bg-border outline-none select-none after:absolute focus-visible:bg-ring data-dragging:bg-ring",
        isRow
          ? "w-px cursor-col-resize after:inset-y-0 after:-left-1 after:w-2.5"
          : "h-px cursor-row-resize after:inset-x-0 after:-top-1 after:h-2.5",
      )}
      onPointerDown={startDrag}
      onDoubleClick={() => save(0.5)}
      onKeyDown={onKeyDown}
    />
  );
}
