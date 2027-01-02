import type { DesktopStageBridge, DesktopStagePlacement } from "@t3tools/contracts/ipc";

const stages = new Map<string, HTMLIFrameElement>();
const openWindow = window.open.bind(window);

/** The frame a browser test has in place of a stage's native view. */
export const stageFrame = (name: string): HTMLIFrameElement | undefined => stages.get(name);

/**
 * The desktop's stages for a browser test. Each is a frame over everything the page draws, as a
 * native view is, and out of reach of the page's own stacking. A frame ends its document when it
 * changes window, so a stage placed in a pop-out stays in this page.
 */
export const stageBridge: DesktopStageBridge = {
  allow: async (name) => {
    const frame = document.createElement("iframe");
    frame.dataset.testStage = name;
    stages.set(name, frame);
    window.open = (url, target, features) => {
      const requested = target === undefined ? undefined : stages.get(target);
      if (!requested || requested.isConnected) return openWindow(url, target, features);
      // Outside the body, whose children the app watches for what lies over a page.
      document.documentElement.append(requested);
      place(requested, { width: 1, height: 1, aside: false, shown: null });
      const child = requested.contentWindow;
      if (child) child.close = () => requested.remove();
      return child;
    };
  },
  place: async (name, placement) => {
    const frame = stages.get(name);
    if (frame?.isConnected) place(frame, placement);
  },
  enter: async (name) => stages.get(name)?.contentWindow?.focus(),
  leave: async () => window.focus(),
  capture: async () => null,
};

function place(frame: HTMLIFrameElement, { width, height, shown }: DesktopStagePlacement): void {
  Object.assign(frame.style, {
    position: "fixed",
    border: "0",
    width: `${width}px`,
    height: `${height}px`,
    left: `${shown?.x ?? 0}px`,
    top: `${shown?.y ?? 0}px`,
    zIndex: String(100_000 + (shown?.order ?? 0)),
    visibility: shown === null ? "hidden" : "visible",
  });
}
