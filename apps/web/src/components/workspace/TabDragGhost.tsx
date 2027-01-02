import { createPortal } from "react-dom";

import { cn } from "~/lib/utils";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { textDirection } from "~/textDirection";

import { useTabDrag } from "./tabDrag";

/** What a dragged tab draws over its window: its name at the pointer, and where it would go. */
export function TabDragGhost() {
  const drag = useTabDrag();
  const view = useOwnerWindow();
  if (drag === null || drag.document !== view.document) return null;
  const { drop } = drag;
  return createPortal(
    <>
      {drop === null ? null : (
        <div
          aria-hidden="true"
          data-tab-drop={drop.isLine ? "line" : "area"}
          className={cn(
            "pointer-events-none fixed z-[99]",
            drop.isLine
              ? "rounded-full bg-primary"
              : "rounded-lg border-2 border-primary/60 bg-primary/12",
          )}
          style={drop.rect}
        />
      )}
      {drag.isNative ? null : (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed left-0 top-0 z-[100] flex max-w-64 items-center gap-2 rounded-md border bg-popover px-2.5 py-1.5 text-xs shadow-lg"
          style={{ transform: `translate(${drag.x + 12}px, ${drag.y + 12}px)` }}
        >
          <span className="truncate" dir={textDirection(drag.title)}>
            {drag.title}
          </span>
          {drag.count > 1 ? (
            <span className="shrink-0 rounded-full bg-muted px-1.5 text-secondary-label">
              +{drag.count - 1}
            </span>
          ) : null}
        </div>
      )}
    </>,
    view.document.body,
  );
}
