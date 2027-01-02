import type * as Electron from "electron";
import { vi } from "vite-plus/test";

type Listener = (...args: readonly unknown[]) => void;

/** Electron's `View` as far as the main process can read it back: what is in what, and where. */
export class FakeView {
  parent: FakeView | null = null;
  children: FakeView[] = [];
  bounds = { x: 0, y: 0, width: 0, height: 0 };
  addChildView(child: FakeView): void {
    child.parent?.removeChildView(child);
    child.parent = this;
    this.children.push(child);
  }
  removeChildView(child: FakeView): void {
    this.children = this.children.filter((entry) => entry !== child);
    child.parent = null;
  }
  setBounds(bounds: typeof this.bounds): void {
    this.bounds = bounds;
  }
  getBounds(): typeof this.bounds {
    return this.bounds;
  }
  setBackgroundColor(): void {}
}

export function makeFakeStageContents(isFocused = () => false) {
  const listeners = new Map<string, Listener[]>();
  const listen = (event: string, listener: Listener) => {
    listeners.set(event, [...(listeners.get(event) ?? []), listener]);
  };
  return {
    listeners,
    emit: (event: string, ...args: readonly unknown[]) => {
      for (const listener of listeners.get(event) ?? []) listener(...args);
    },
    on: listen,
    once: listen,
    isDestroyed: () => false,
    isFocused,
    focus: vi.fn(),
    close: vi.fn(),
    executeJavaScript: vi.fn(() => Promise.resolve()),
    sendInputEvent: vi.fn(),
    setIgnoreMenuShortcuts: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    setZoomLevel: vi.fn(),
  };
}

export class FakeWebContentsView extends FakeView {
  readonly webContents: unknown;
  constructor(options: { readonly webContents?: unknown }) {
    super();
    this.webContents = options.webContents;
  }
}

/** Passes a fake's contents as the options Electron gives `createWindow`. */
export const stageOptions = (
  contents: ReturnType<typeof makeFakeStageContents>,
): Electron.BrowserWindowConstructorOptions => ({ webContents: contents }) as never;
