import type { DesktopStagePlacement } from "@t3tools/contracts/ipc";

import { setStageWindow, visibleWindow } from "../lib/stageWindow";
import { ensureKeydownListener } from "../shortcuts/dispatcher";
import {
  createDrawnContainer,
  markWorkingWindow,
  prepareDrawnWindow,
  stylesLoaded,
} from "../threadPopoutStore";

/** A native view this page draws into, which can move between windows. See `DesktopStageBridge`. */
export interface Stage {
  readonly name: string;
  readonly window: Window;
  /** Where React draws what the stage shows. */
  readonly root: HTMLElement;
  /** Where its menus and tooltips mount. They stay inside the stage. */
  readonly popups: HTMLElement;
  readonly place: (placement: DesktopStagePlacement) => Promise<void>;
  readonly close: () => void;
}

export interface StageSpot {
  readonly window: Window;
  readonly x: number;
  readonly y: number;
  readonly order: number;
}

let openedStages = 0;

/** Null without the desktop app, or if the stage closed before it was ready. */
export async function openStage(): Promise<Stage | null> {
  const bridge = window.desktopBridge?.stages;
  if (!bridge) return null;
  openedStages += 1;
  const name = `t3-stage:${openedStages}`;
  await bridge.allow(name);
  const child = window.open("about:blank", name);
  if (child === null) return null;
  const stopMirroringStyles = prepareDrawnWindow(child);
  // What the stage does not draw shows the window under it. The app's own styles colour the page.
  const clear = document.createElement("style");
  clear.textContent = "html, body { background: transparent !important; }";
  child.document.head.append(clear);
  setStageWindow(child, window);
  ensureKeydownListener(child);
  child.addEventListener("focus", () => markWorkingWindow(visibleWindow(child)));
  const close = () => {
    stopMirroringStyles();
    setStageWindow(child, null);
    child.close();
  };
  await stylesLoaded(child.document);
  if (child.closed) {
    close();
    return null;
  }
  let placed = "";
  return {
    name,
    window: child,
    root: createDrawnContainer(child.document, "data-app-root"),
    popups: createDrawnContainer(child.document, "data-popup-root"),
    place: async (placement) => {
      const next = JSON.stringify(placement);
      if (next === placed) return;
      placed = next;
      await bridge.place(name, placement).catch(() => undefined);
    },
    close,
  };
}

/**
 * Puts a stage of this size in a window, or out of sight, and sends its keys to that window.
 * `aside` is out of sight until what lies over it goes away.
 */
export function placeStage(
  stage: Stage,
  size: { readonly width: number; readonly height: number },
  spot: StageSpot | "aside" | null,
): Promise<void> {
  const shown = spot === "aside" ? null : spot;
  if (shown !== null) setStageWindow(stage.window, shown.window);
  return stage.place({
    width: Math.max(1, size.width),
    height: Math.max(1, size.height),
    aside: spot === "aside",
    shown: shown && {
      popout: shown.window === window ? null : shown.window.name,
      x: shown.x,
      y: shown.y,
      order: shown.order,
    },
  });
}

/** Gives the stage the keyboard. Focusing an element of it does not move the keyboard there. */
export const enterStage = (stage: Stage, tab?: "forward" | "backward"): Promise<void> =>
  window.desktopBridge?.stages.enter(stage.name, tab).catch(() => undefined) ?? Promise.resolve();

/** Gives the keyboard back to the page around the stage. */
export const leaveStage = (stage: Stage): Promise<void> =>
  window.desktopBridge?.stages.leave(stage.name).catch(() => undefined) ?? Promise.resolve();

/** An object URL of what the stage shows; the caller revokes it. */
export async function captureStage(stage: Stage): Promise<string | null> {
  const jpeg = await window.desktopBridge?.stages.capture(stage.name).catch(() => null);
  return jpeg
    ? URL.createObjectURL(new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }))
    : null;
}

/**
 * A pointer's place for a drag that moves the window it happens in. A stage moves with what it
 * shows, so positions inside one stand still; those on the screen do not.
 */
export function dragPoint(event: {
  readonly clientX: number;
  readonly clientY: number;
  readonly screenX: number;
  readonly screenY: number;
  readonly view: unknown;
}): { readonly clientX: number; readonly clientY: number } {
  const view = event.view as Window | null;
  if (view === null || visibleWindow(view) === view) return event;
  // Screen positions ignore page zoom; positions in the page count in its pixels.
  const zoom = window.desktopBridge?.getWindowZoomFactor() ?? 1;
  return { clientX: event.screenX / zoom, clientY: event.screenY / zoom };
}
