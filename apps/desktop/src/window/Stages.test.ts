import type * as Electron from "electron";
import { expect, it, vi } from "vite-plus/test";

import {
  FakeView,
  FakeWebContentsView,
  makeFakeStageContents,
  stageOptions,
} from "./fakeViews.testing.ts";
import { makeStages } from "./Stages.ts";

function makeWindow(zoom = 1) {
  const listeners = new Map<string, () => void>();
  const pageListeners = new Map<string, () => void>();
  let focused = true;
  let destroyed = false;
  const contentView = new FakeView();
  const window = {
    contentView,
    isDestroyed: () => destroyed,
    isFocused: () => focused,
    on: (event: string, listener: () => void) => listeners.set(event, listener),
    webContents: {
      focus: vi.fn(),
      getZoomFactor: () => zoom,
      on: (event: string, listener: () => void) => pageListeners.set(event, listener),
    },
  };
  return {
    window: window as unknown as Electron.BrowserWindow,
    contentView,
    focusPage: () => pageListeners.get("focus")?.(),
    /** Away from the window and back, as macOS reports it: its own page is focused first. */
    switchAwayAndBack: () => {
      focused = false;
      listeners.get("blur")?.();
      focused = true;
      pageListeners.get("focus")?.();
      listeners.get("focus")?.();
    },
    leave: () => {
      focused = false;
    },
    destroy: () => {
      destroyed = true;
    },
  };
}

function setup() {
  const main = makeWindow(1.5);
  const popout = makeWindow();
  const stages = makeStages(
    main.window,
    (name) => (name === "popout" ? popout.window : undefined),
    { View: FakeView, WebContentsView: FakeWebContentsView } as never,
  );
  const open = (name: string) => {
    const contents = makeFakeStageContents();
    stages.adopt(name, stageOptions(contents));
    const view = () => {
      const find = (parent: FakeView): FakeView | undefined =>
        parent.children.find((child) => "webContents" in child && child.webContents === contents) ??
        parent.children.map(find).find((found) => found !== undefined);
      return find(main.contentView) ?? find(popout.contentView);
    };
    return { contents, view };
  };
  return { main, popout, stages, open };
}

const at = (popout: string | null, order = 30) => ({
  width: 101,
  height: 50,
  aside: false,
  shown: { popout, x: 11, y: 20, order },
});

it("moves a stage between windows and takes it out of one that closes", () => {
  const { main, popout, stages, open } = setup();
  const page = open("page");
  const parking = page.view()?.parent;
  expect(parking?.bounds).toMatchObject({ width: 1, height: 1 });

  stages.place("page", at(null));
  expect(page.view()?.parent).toBe(main.contentView);
  // Edges are rounded at the app's zoom, so the stage ends where its neighbour starts.
  expect(page.view()?.bounds).toEqual({ x: 17, y: 30, width: 151, height: 75 });

  stages.place("page", at("popout"));
  expect(page.view()?.parent).toBe(popout.contentView);

  popout.destroy();
  stages.evacuate(popout.window);
  expect(page.view()?.parent).toBe(parking);
  // The page may still ask for the window it is no longer in.
  stages.place("page", at("popout"));
  expect(page.view()?.parent).toBe(parking);
});

it("parks a stage outside of the window but for a pixel, so a drag does not find it", () => {
  const { popout, stages, open } = setup();
  const page = open("page");
  stages.place("page", at(null));
  stages.place("page", { ...at(null), aside: true, shown: null });
  expect(page.view()?.bounds).toEqual({ x: -151, y: -74, width: 152, height: 75 });

  stages.place("page", at("popout"));
  stages.evacuate(popout.window);
  expect(page.view()?.bounds).toEqual({ x: -150, y: -74, width: 151, height: 75 });
});

it("stacks a window's stages by their order, whichever was placed last", () => {
  const { main, stages, open } = setup();
  const toasts = open("toasts");
  const page = open("page");
  stages.place("toasts", at(null, 1_000));
  stages.place("page", at(null, 30));
  expect(main.contentView.children.slice(-2)).toEqual([page.view(), toasts.view()]);
});

it("gives a page the keyboard back when its window returns to the front, and only then", () => {
  const { main, stages, open } = setup();
  const page = open("page");
  stages.place("page", at(null));

  page.contents.emit("focus");
  main.switchAwayAndBack();
  expect(page.contents.focus).toHaveBeenCalledOnce();

  main.focusPage();
  main.switchAwayAndBack();
  expect(page.contents.focus).toHaveBeenCalledOnce();

  // Electron would bring the window to the front.
  main.leave();
  stages.enter("page", undefined);
  expect(page.contents.focus).toHaveBeenCalledOnce();
});

it("lends the keyboard to what covers a page, and returns it only to a page that had it or asked", () => {
  const { main, popout, stages, open } = setup();
  const page = open("page");
  const aside = { ...at(null), aside: true, shown: null };
  stages.place("page", at(null));
  page.contents.emit("focus");

  // A dialog opens over the page being typed in.
  stages.place("page", aside);
  expect(main.window.webContents.focus).toHaveBeenCalledOnce();
  main.focusPage();
  stages.place("page", at(null));
  expect(page.contents.focus).toHaveBeenCalledTimes(1);

  // A menu opened from the app opens the page's find bar, which asks while the menu is still there.
  main.focusPage();
  stages.place("page", aside);
  stages.enter("page", undefined);
  stages.place("page", at(null));
  expect(page.contents.focus).toHaveBeenCalledTimes(2);

  // A page that was hidden meanwhile must not take the keyboard from the composer later.
  page.contents.emit("focus");
  stages.place("page", aside);
  stages.place("page", { ...aside, aside: false });
  stages.place("page", at(null));
  expect(page.contents.focus).toHaveBeenCalledTimes(2);

  // A page in a pop-out waits there. The main window does not have the keyboard.
  stages.place("page", at("popout"));
  main.leave();
  stages.place("page", aside);
  expect(popout.contentView.children).toContain(page.view()?.parent);
  stages.enter("page", undefined);
  stages.place("page", at("popout"));
  expect(page.contents.focus).toHaveBeenCalledTimes(3);
});
