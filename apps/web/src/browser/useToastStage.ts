import { useEffect, useLayoutEffect, useState } from "react";

import { isElectron } from "~/env";

import { useBrowserSurfaceStore } from "./browserSurfaceStore";
import { openStage, placeStage, type Stage } from "./stage";

/** Room around the toasts in their stage, for their shadow. */
export const TOAST_STAGE_MARGIN = 24;
/** The shadow falls further down than to the sides. */
const TOAST_STAGE_MARGIN_BELOW = 48;
/** Above every browser page, as toasts are above everything else of a window. */
const TOAST_STAGE_ORDER = 1_000;

/**
 * A browser page is a native view above everything its window draws, and it often lies where
 * toasts show. So while a window shows one, its toasts are drawn into a small view of their own,
 * and both stay usable. Null while the window shows no page, or before the view is ready.
 */
export function useToastStage(view: Window): Stage | null {
  const overPage = useBrowserSurfaceStore((state) =>
    Object.values(state.byTabId).some((page) => page.visible && page.window === view),
  );
  const [stage, setStage] = useState<Stage | null>(null);
  const wanted = isElectron && overPage;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens a native view for the toasts while a page could cover them
  useEffect(() => {
    if (!wanted) return;
    let current: Stage | null = null;
    let closed = false;
    void openStage().then((opened) => {
      if (closed) {
        opened?.close();
        return;
      }
      current = opened;
      setStage(opened);
    });
    return () => {
      closed = true;
      setStage(null);
      current?.close();
    };
  }, [wanted]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Base UI pauses toasts while their window has no focus, which for a view inside a window is that window's
  useEffect(() => {
    if (!stage) return;
    const resume = () => stage.window.dispatchEvent(new FocusEvent("focus"));
    view.addEventListener("focus", resume);
    return () => view.removeEventListener("focus", resume);
  }, [stage, view]);
  return stage;
}

/** Puts the toasts' stage where the window would draw them, or out of sight without any. */
export function usePlaceToastStage(
  stage: Stage | null,
  view: Window,
  toasts: {
    /** An element of the window where its toasts would be. */
    readonly place: HTMLElement | null;
    readonly height: number;
    readonly edge: "top" | "bottom";
  },
): void {
  const { place, height, edge } = toasts;
  const [viewportChange, setViewportChange] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the toasts' place moves with the size of their window
  useEffect(() => {
    if (!stage) return;
    const onResize = () => setViewportChange((change) => change + 1);
    view.addEventListener("resize", onResize);
    return () => view.removeEventListener("resize", onResize);
  }, [stage, view]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the native view to where the window's toasts go
  useLayoutEffect(() => {
    if (!stage) return;
    const box = place?.getBoundingClientRect();
    const size = {
      width: (box?.width ?? 0) + TOAST_STAGE_MARGIN * 2,
      height: height + TOAST_STAGE_MARGIN + TOAST_STAGE_MARGIN_BELOW,
    };
    void placeStage(
      stage,
      size,
      box && height > 0
        ? {
            window: view,
            x: box.left - TOAST_STAGE_MARGIN,
            y:
              edge === "top"
                ? box.top - TOAST_STAGE_MARGIN
                : box.bottom - height - TOAST_STAGE_MARGIN_BELOW,
            order: TOAST_STAGE_ORDER,
          }
        : null,
    );
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A resize moves `place` without changing it.
  }, [edge, height, place, stage, view, viewportChange]);
}
