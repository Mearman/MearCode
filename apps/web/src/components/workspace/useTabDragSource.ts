import { type DragEvent, type PointerEvent, useRef } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";

import { type DraggedTabs, dropTabs, endTabDrag, moveTabDrag, startNativeTabDrag } from "./tabDrag";

/** How far a press moves before it drags what it is on instead of clicking it. */
const DRAG_THRESHOLD = 4;

/**
 * Makes an element one that tabs are dragged by, for its props. `read` says which ones as the drag starts.
 * The element must not scroll under a finger (`touch-none`).
 */
export function useTabDragSource(read: () => DraggedTabs) {
  const press = useRef<{ readonly x: number; readonly y: number; dragging: boolean } | null>(null);
  const readDragged = useStableCallback(read);
  return {
    draggable: true,
    onDragStart: (event: DragEvent) => {
      // A browser also starts a drag for a finger that rests, which the presses below are for.
      if (press.current === null) startNativeTabDrag(event.nativeEvent, readDragged());
      else event.preventDefault();
    },
    onPointerDown: (event: PointerEvent) => {
      if (event.button !== 0 || event.pointerType === "mouse") return;
      press.current = { x: event.clientX, y: event.clientY, dragging: false };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove: (event: PointerEvent) => {
      const start = press.current;
      if (start === null) return;
      const moved = Math.hypot(event.clientX - start.x, event.clientY - start.y);
      if (!start.dragging && moved < DRAG_THRESHOLD) return;
      start.dragging = true;
      const point = { x: event.clientX, y: event.clientY };
      moveTabDrag(event.currentTarget.ownerDocument, point, readDragged());
    },
    onPointerUp: (event: PointerEvent) => {
      const start = press.current;
      press.current = null;
      if (start?.dragging !== true) return;
      event.preventDefault();
      const point = { x: event.clientX, y: event.clientY };
      dropTabs(event.currentTarget.ownerDocument, point, readDragged());
      // The click that follows a drag is not a press of the tab.
      event.currentTarget.addEventListener("click", stopClick, { capture: true, once: true });
    },
    onPointerCancel: () => {
      press.current = null;
      endTabDrag();
    },
  };
}

const stopClick = (event: Event) => {
  event.stopPropagation();
  event.preventDefault();
};
