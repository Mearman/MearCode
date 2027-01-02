const stageWindows = new Map<Window, Window>();

/** Records which window shows a stage (`browser/stage.ts`), or that the stage is gone. */
export function setStageWindow(stage: Window, shownIn: Window | null): void {
  if (shownIn === null) stageWindows.delete(stage);
  else stageWindows.set(stage, shownIn);
}

export const isStageWindow = (view: Window | null): boolean =>
  view !== null && stageWindows.has(view);

/**
 * The window the user sees this one in. A stage is a window of its own to the browser and a part of
 * another window to the user, so its keys and presses count as that window's.
 */
export const visibleWindow = (view: Window): Window => stageWindows.get(view) ?? view;

/** The document with the keyboard in a window the user sees: its own, or that of a stage in it. */
export function keyboardDocument(view: Window = window): Document {
  for (const [stage, shownIn] of stageWindows) {
    if (shownIn === view && stage.document.hasFocus()) return stage.document;
  }
  return view.document;
}
