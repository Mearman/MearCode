import { useOwnerWindow } from "~/lib/ownerWindow";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useWorkspaceWindow } from "../components/workspace/workspaceWindowContext";
import { observeResize } from "../lib/observeResize";

import { connectBrowserSurfaceFocus } from "./browserSurfaceFocus";
import { acquireBrowserSurface, useBrowserSurfaceStore } from "./browserSurfaceStore";
import { type PageCover, readPageCover, watchPageCovers } from "./pageCovers";
import { StageContent } from "./StageContent";

interface BrowserSurfaceSlotProps {
  readonly tabId: string;
  readonly visible: boolean;
  readonly cornerRadius?: number;
  readonly zIndex?: number;
  readonly layoutVersion?: string | number;
  readonly className?: string;
  readonly fitSourceContent?: boolean;
  /** Drawn over the page, in its stage: the find bar, the agent's cursor. */
  readonly children?: ReactNode;
}

/**
 * Where a desktop-hosted browser page shows. The page is in a stage, a native view that follows
 * this element into whichever window it is drawn in. A native view is above everything its window
 * draws, so while something lies over the slot a picture of the page takes its place.
 */
export function BrowserSurfaceSlot({
  tabId,
  visible,
  cornerRadius = 0,
  zIndex = 30,
  layoutVersion,
  className,
  fitSourceContent = false,
  children,
}: BrowserSurfaceSlotProps) {
  const workspaceElements = useWorkspaceWindow()?.elements;
  const presentationRef = useRef({ visible, cornerRadius, zIndex });
  const updateRef = useRef<(() => void) | null>(null);
  const [cover, setCover] = useState<PageCover>("none");
  /** The page is back over a cover that only comments on a control. */
  const [pageBack, setPageBack] = useState(false);
  const covered = cover === "covered" || (cover === "passing" && !pageBack);
  const coveredRef = useRef(covered);
  const coverRef = useRef<{ kind: PageCover; uncoveredAt: number }>({
    kind: "none",
    uncoveredAt: 0,
  });
  const stage = useBrowserSurfaceStore((state) => state.stageByTabId[tabId]);
  const still = useBrowserSurfaceStore((state) => state.stillByTabId[tabId]);

  // The lease lives as long as this element for one tab, so the ref callback owns it.
  // Of the element's own document, which is another one once its tab moves to another window.
  const view = useOwnerWindow();
  const attachSurface = (element: HTMLDivElement) => {
    let lease = acquireBrowserSurface(tabId, fitSourceContent);
    // The page goes above the sheet that holds its slot, and above what that sheet covers.
    const sheet = element.closest('[data-slot="sheet-viewport"]');
    const minZIndex = sheet ? Number(view.getComputedStyle(sheet).zIndex) + 1 || 0 : 0;
    const update = () => {
      const rect = element.getBoundingClientRect();
      const presentation = presentationRef.current;
      const order = Math.max(presentation.zIndex, minZIndex);
      const shown = presentation.visible && rect.width > 0 && rect.height > 0;
      const nextCover = shown ? readPageCover(element, order) : "none";
      const last = coverRef.current;
      const now = performance.now();
      const uncoveredAt =
        last.kind === "covered" && nextCover !== "covered" ? now : last.uncoveredAt;
      coverRef.current = { kind: nextCover, uncoveredAt };
      // A menu that closes gives its button focus, which opens the button's tooltip.
      const afterMenu =
        nextCover === "passing" &&
        last.kind !== "passing" &&
        now - uncoveredAt < TOOLTIP_AFTER_MENU_MS;
      setCover(nextCover);
      if (afterMenu) setPageBack(true);
      else if (nextCover !== "passing") setPageBack(false);
      const present = () =>
        lease.present(
          {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.max(1, Math.round(rect.width)),
            height: Math.max(1, Math.round(rect.height)),
          },
          shown,
          presentation.cornerRadius,
          order,
          view,
          nextCover === "covered" || (nextCover === "passing" && !afterMenu && coveredRef.current),
        );
      if (present() || !presentation.visible) return;
      lease.release();
      lease = acquireBrowserSurface(tabId, fitSourceContent);
      present();
    };
    updateRef.current = update;
    update();
    const observed: Element[] = [element];
    // Inline shells animate without resizing the slot, so observe the shell too.
    const panel = element.closest('[data-preview-panel-mode="inline"]');
    if (panel) observed.push(panel);
    // Sidebar width changes move the slot without changing its size or column offset.
    observed.push(...view.document.querySelectorAll('[data-slot="sidebar-gap"]'));
    // Nor does a neighbouring pane that changes size, or a tab that moves to a pane as large.
    const workspaceRoot = element.closest("[data-workspace-window]");
    const observePanes = () =>
      observeResize(
        [...observed, ...(workspaceRoot?.querySelectorAll("[data-split] > [data-panel]") ?? [])],
        update,
      );
    let stopObserving = observePanes();
    const stopListening = workspaceElements?.onMoved(() => {
      stopObserving();
      stopObserving = observePanes();
      update();
    });
    const stopWatchingCovers = watchPageCovers(view, update);
    view.addEventListener("resize", update);
    view.addEventListener("scroll", update, true);
    // A sheet slides in with a transform, which moves the slot without resizing anything.
    sheet?.addEventListener("transitionend", update);
    const disconnectFocus = connectBrowserSurfaceFocus(element, tabId);
    return () => {
      stopListening?.();
      stopObserving();
      stopWatchingCovers();
      disconnectFocus();
      sheet?.removeEventListener("transitionend", update);
      view.removeEventListener("resize", update);
      view.removeEventListener("scroll", update, true);
      if (updateRef.current === update) updateRef.current = null;
      lease.release();
    };
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes visibility, radius, stacking and covering to the desktop browser surface after layout
  useLayoutEffect(() => {
    presentationRef.current = { visible, cornerRadius, zIndex };
    coveredRef.current = covered;
    updateRef.current?.();
  }, [
    cornerRadius,
    covered,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A layoutVersion bump means the slot moved without resizing, so it re-presents at the new position.
    layoutVersion,
    visible,
    zIndex,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a tooltip stays for as long as its control has focus, which must not hold the page still
  useEffect(() => {
    if (cover !== "passing" || pageBack) return;
    const timer = window.setTimeout(() => setPageBack(true), PASSING_COVER_MS);
    return () => window.clearTimeout(timer);
  }, [cover, pageBack]);

  return (
    <>
      <div
        ref={attachSurface}
        className={className}
        data-browser-surface-slot={tabId}
        data-browser-surface-visible={visible ? "" : undefined}
        data-browser-surface-covered={covered ? "" : undefined}
        onPointerMove={(event) => {
          if (cover !== "passing" || pageBack) return;
          setPageBack(true);
          // The page takes the pointer from here, so the next move this window sees is off it.
          const view = event.currentTarget.ownerDocument.defaultView ?? window;
          view.setTimeout(() => {
            view.addEventListener("pointermove", () => setPageBack(false), { once: true });
          }, POINTER_HANDOVER_MS);
        }}
      >
        {still && visible ? (
          <img
            alt=""
            src={still}
            draggable={false}
            className="size-full"
            style={{ borderRadius: cornerRadius }}
          />
        ) : null}
      </div>
      {stage && visible && children
        ? createPortal(
            <StageContent stage={stage}>
              <div
                className="pointer-events-none fixed inset-0 z-10 overflow-hidden"
                data-browser-surface-overlay={tabId}
              >
                {children}
              </div>
            </StageContent>,
            stage.root,
          )
        : null}
    </>
  );
}

const TOOLTIP_AFTER_MENU_MS = 1_000;
// Long enough to read a tooltip.
const PASSING_COVER_MS = 2_500;
// Moves of the pointer still reach this window until the page is back over the slot.
const POINTER_HANDOVER_MS = 150;
