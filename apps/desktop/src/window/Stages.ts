import type { DesktopStagePlacement } from "@t3tools/contracts/ipc";
import type * as Electron from "electron";

const STAGE_JPEG_QUALITY = 90;

interface Stage {
  readonly view: Electron.WebContentsView;
  window: Electron.BrowserWindow;
  parent: Electron.View;
  /** Null while parked. */
  order: number | null;
  /** Parked only until what is over it goes away. */
  aside: boolean;
  /** Takes the keyboard once it is back from that. */
  wantsKeyboard: boolean;
}

/**
 * Where a parked view goes in its clip: its last pixel shows, and the rest is outside of the window.
 * Chromium looks past the clip for what a drag is over, so a view that reached into the window would
 * take the drops meant for the page.
 */
const parkedBounds = (width: number, height: number): Electron.Rectangle => ({
  x: 1 - width,
  y: 1 - height,
  width,
  height,
});

/**
 * The native views of one app window, as `DesktopStageBridge` describes them. A parked one is
 * clipped to one pixel, because Chromium stops drawing a view that is in no window or is hidden,
 * and screenshots, recording and picture in picture all read pages that are out of sight.
 */
export function makeStages(
  main: Electron.BrowserWindow,
  popout: (name: string) => Electron.BrowserWindow | undefined,
  { View, WebContentsView }: Pick<typeof Electron, "View" | "WebContentsView">,
) {
  const stages = new Map<string, Stage>();
  const clips = new WeakMap<Electron.BrowserWindow, Electron.View>();
  const clipIn = (window: Electron.BrowserWindow): Electron.View => {
    const existing = clips.get(window);
    if (existing) return existing;
    const clip = new View();
    clip.setBounds({ x: 0, y: 0, width: 1, height: 1 });
    window.contentView.addChildView(clip);
    clips.set(window, clip);
    return clip;
  };

  /** What last had the keyboard in each window: a stage, or the window's own page as null. */
  const keyboard = new WeakMap<Electron.BrowserWindow, Stage | null>();

  // On macOS Electron gives the keyboard to the window's own page each time the window comes back.
  const keepKeyboard = (window: Electron.BrowserWindow) => {
    if (keyboard.has(window)) return;
    keyboard.set(window, null);
    let left: Stage | null = null;
    window.webContents.on("focus", () => keyboard.set(window, null));
    window.on("blur", () => {
      left = keyboard.get(window) ?? null;
    });
    window.on("focus", () => {
      if (left === null || left.window !== window || left.order === null) return;
      const { webContents } = left.view;
      if (!webContents.isDestroyed() && !webContents.isFocused()) webContents.focus();
    });
  };

  const setParent = (stage: Stage, window: Electron.BrowserWindow, parent: Electron.View) => {
    if (stage.parent === parent) return;
    // A view that leaves its window takes the keyboard with it, to nowhere.
    if (keyboard.get(stage.window) === stage) {
      stage.wantsKeyboard = true;
      keyboard.set(stage.window, null);
      if (!stage.window.isDestroyed() && stage.window.isFocused()) {
        stage.window.webContents.focus();
      }
    }
    if (!stage.window.isDestroyed()) stage.parent.removeChildView(stage.view);
    parent.addChildView(stage.view);
    stage.parent = parent;
    stage.window = window;
  };

  const park = (stage: Stage) => {
    stage.order = null;
    setParent(stage, main, clipIn(main));
    stage.aside = false;
    stage.wantsKeyboard = false;
    const { width, height } = stage.view.getBounds();
    stage.view.setBounds(parkedBounds(width, height));
  };

  const stack = (window: Electron.BrowserWindow) => {
    const shown = [...stages.values()].filter((stage) => stage.parent === window.contentView);
    const wanted = shown.toSorted((left, right) => (left.order ?? 0) - (right.order ?? 0));
    const views = new Set<Electron.View>(shown.map(({ view }) => view));
    const current = window.contentView.children.filter((child) => views.has(child));
    if (wanted.every(({ view }, index) => view === current[index])) return;
    // Adding a child again moves it to the top.
    for (const { view } of wanted) window.contentView.addChildView(view);
  };

  return {
    /** `options` are what Electron passes to `createWindow`, which include the page it has made. */
    adopt: (
      name: string,
      options: Electron.BrowserWindowConstructorOptions,
    ): Electron.WebContents => {
      const view = new WebContentsView(options);
      view.setBackgroundColor("#00000000");
      clipIn(main).addChildView(view);
      const stage: Stage = {
        view,
        window: main,
        parent: clipIn(main),
        order: null,
        aside: false,
        wantsKeyboard: false,
      };
      stages.set(name, stage);
      const contents = view.webContents;
      contents.on("focus", () => keyboard.set(stage.window, stage));
      contents.once("destroyed", () => {
        stages.delete(name);
        if (!stage.window.isDestroyed()) stage.parent.removeChildView(view);
      });
      return contents;
    },
    place: (name: string, { width, height, aside, shown }: DesktopStagePlacement): void => {
      const stage = stages.get(name);
      if (!stage || main.isDestroyed()) return;
      const zoom = main.webContents.getZoomFactor();
      const window =
        shown === null
          ? aside
            ? stage.window
            : main
          : shown.popout === null
            ? main
            : popout(shown.popout);
      // The pop-out closed while the page still drew into it.
      if (window === undefined || window.isDestroyed()) return park(stage);
      setParent(stage, window, shown === null ? clipIn(window) : window.contentView);
      stage.order = shown?.order ?? null;
      stage.aside = shown === null && aside;
      if (shown === null && !aside) stage.wantsKeyboard = false;
      if (shown === null) {
        stage.view.setBounds(parkedBounds(Math.round(width * zoom), Math.round(height * zoom)));
        return;
      }
      // Round the far edges, not the lengths, so a stage ends where its neighbour starts.
      const x = Math.round(shown.x * zoom);
      const y = Math.round(shown.y * zoom);
      stage.view.setBounds({
        x,
        y,
        width: Math.round((shown.x + width) * zoom) - x,
        height: Math.round((shown.y + height) * zoom) - y,
      });
      keepKeyboard(window);
      stack(window);
      if (!stage.wantsKeyboard) return;
      stage.wantsKeyboard = false;
      if (window.isFocused()) stage.view.webContents.focus();
    },
    enter: (name: string, tab: "forward" | "backward" | undefined): void => {
      const stage = stages.get(name);
      // Electron raises the window of the page it focuses, so an app in the background stays there.
      if (!stage || stage.window.isDestroyed() || !stage.window.isFocused()) return;
      if (stage.order === null) {
        stage.wantsKeyboard = stage.aside;
        return;
      }
      const { webContents } = stage.view;
      webContents.focus();
      if (tab === undefined) return;
      const modifiers: Electron.KeyboardInputEvent["modifiers"] =
        tab === "backward" ? ["shift"] : [];
      webContents.sendInputEvent({ type: "keyDown", keyCode: "Tab", modifiers });
      webContents.sendInputEvent({ type: "keyUp", keyCode: "Tab", modifiers });
    },
    leave: (name: string): void => {
      const stage = stages.get(name);
      if (!stage) return;
      stage.wantsKeyboard = false;
      if (!stage.window.isDestroyed() && stage.window.isFocused()) {
        stage.window.webContents.focus();
      }
    },
    capture: async (name: string): Promise<Uint8Array | null> => {
      const stage = stages.get(name);
      if (!stage) return null;
      // A page that has drawn nothing yet has nothing to read.
      const image = await stage.view.webContents.capturePage().catch(() => null);
      return image === null || image.isEmpty() ? null : image.toJPEG(STAGE_JPEG_QUALITY);
    },
    /** Takes the stages out of a window that is closing. */
    evacuate: (window: Electron.BrowserWindow): void => {
      if (main.isDestroyed()) return;
      for (const stage of stages.values()) if (stage.window === window) park(stage);
    },
    setZoomLevel: (level: number): void => {
      for (const { view } of stages.values()) view.webContents.setZoomLevel(level);
    },
    /** A stage outlives the page that draws it, so that page going away has to close it. */
    closeAll: (): void => {
      for (const { view } of stages.values()) view.webContents.close();
    },
  };
}

export type Stages = ReturnType<typeof makeStages>;
