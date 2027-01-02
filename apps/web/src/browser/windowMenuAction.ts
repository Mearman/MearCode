import { useBrowserSurfaceStore } from "./browserSurfaceStore";

/**
 * Menu actions for one window. A browser page with the keyboard sends the app's shortcuts as menu
 * actions, and those are for the window that shows the page. The rest are for the main window.
 */
export function onWindowMenuAction(view: Window, listener: (action: string) => void): () => void {
  const unsubscribe = window.desktopBridge?.onMenuAction((action, previewTabId) => {
    const shownIn =
      previewTabId === undefined
        ? window
        : (useBrowserSurfaceStore.getState().byTabId[previewTabId]?.window ?? window);
    if (shownIn === view) listener(action);
  });
  return () => unsubscribe?.();
}
