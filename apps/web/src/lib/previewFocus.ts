import { isStageWindow, keyboardDocument } from "./stageWindow";

export const FILE_PREVIEW_DIALOG_ID = "file-preview-dialog";
export const COMPOSER_FILE_PREVIEW_DIALOG_ID = "composer-file-preview-dialog";

/** `doc` is the window to ask about: each thread pop-out has its own focus. */
export function isPreviewFocused(doc: Document = keyboardDocument()): boolean {
  if (isStageWindow(doc.defaultView)) return true;
  // File dialogs are modal: keys pressed in a menu over them are not for the chat behind them either.
  // Looked up by id because this runs on key presses, where a selector would walk the whole thread.
  if (
    doc.getElementById(FILE_PREVIEW_DIALOG_ID) ||
    doc.getElementById(COMPOSER_FILE_PREVIEW_DIALOG_ID)
  ) {
    return true;
  }
  const activeElement = doc.activeElement;
  if (!(activeElement instanceof HTMLElement)) return false;
  if (!activeElement.isConnected) return false;
  // Side chats and terminals share the preview's right panel but are not the preview.
  return (
    activeElement.closest("[data-preview-panel-mode]") !== null &&
    activeElement.closest("[data-side-chat-pane], [data-terminal-owner]") === null
  );
}

/** Narrower than isPreviewFocused, whose panel also hosts PR, diff, files and other surfaces. */
export function isBrowserSurfaceFocused(doc: Document = keyboardDocument()): boolean {
  if (isStageWindow(doc.defaultView)) return true;
  const activeElement = doc.activeElement;
  if (!(activeElement instanceof HTMLElement) || !activeElement.isConnected) return false;
  const panel = activeElement.closest("[data-preview-panel-mode]");
  return panel?.querySelector("[data-preview-view]") != null;
}

export function isPanelFindAvailable(): boolean {
  if (isBrowserSurfaceFocused()) return true;
  const panel = document.activeElement?.closest("[data-preview-panel-mode]");
  if (!panel) return false;
  return Array.from(panel.querySelectorAll("[data-panel-find-responder]")).some(
    (responder) => responder.getClientRects().length > 0,
  );
}
