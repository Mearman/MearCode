import "~/index.css";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  splitChatPane,
  stepChatPane,
  workspaceTabId,
} from "@t3tools/client-runtime/workspace-layout";
import { tabPanes } from "@t3tools/client-runtime/workspace-tabs";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { FILL_PREVIEW_VIEWPORT } from "@t3tools/contracts/preview";
import { type ReactNode, useEffect, useRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

// Preload gives the page its bridge before any module loads, and the modules look for it then.
vi.hoisted(() => {
  // A call the page makes that no test here is about is answered with nothing.
  const answering = <T extends object>(known: T): T =>
    new Proxy(known, {
      get: (target, key) => (key in target ? Reflect.get(target, key) : () => undefined),
    });
  const ready = () => Promise.resolve();
  const preview = answering({
    createTab: ready,
    closeTab: ready,
    registerWebview: ready,
    onStateChange: () => () => {},
    getPreviewConfig: () =>
      Promise.resolve({ partition: "persist:test", webPreferences: "", preloadUrl: null }),
  });
  Object.assign(window, {
    desktopBridge: answering({ preview, getWindowZoomFactor: () => 1 }),
  });
});

import { BrowserSurfaceSlot } from "~/browser/BrowserSurfaceSlot";
import { HostedBrowserWebview } from "~/browser/HostedBrowserWebview";
import { type RightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { webGhosttyHost } from "~/terminal/ghostty/host";
import { moveTabs, panesOf, type TabMove } from "~/threadTabs";
import { useTerminalUiStateStore } from "~/terminalUiStateStore";
import {
  mainWorkspaceWindowId,
  readWindowLayout,
  saveWindowLayout,
  useWorkspaceLayoutStore,
} from "~/workspaceLayoutStore";
import { usePaneContents, usePaneTabs } from "~/workspaceSurfaces";
import { GhosttyTerminalSurface } from "@t3tools/terminal-ghostty/surface";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import savedByLastBuild from "../../../test/fixtures/tabs-before-panes.json";
import { act, render } from "../../../test/render";
import { stageBridge } from "../../../test/stageBridge";
import { WorkspaceWindow } from "../../../test/workspaceWindow";
import {
  TabsPlace,
  tabsPlace,
  WorkspacePane,
  WorkspaceTab,
  WorkspaceTabPane,
} from "./WorkspaceWindow";
import { useWorkspaceWindow } from "./workspaceWindowContext";

Object.assign(window.desktopBridge!, { stages: stageBridge });

const threadRef = scopeThreadRef(EnvironmentId.make("machine"), ThreadId.make("panes"));
const PAGE = "page";
const TERMINAL: RightPanelSurface = {
  id: "terminal:one",
  kind: "terminal",
  resourceId: "one",
  terminalIds: ["one"],
  activeTerminalId: "one",
};
const BROWSER: RightPanelSurface = { id: `browser:${PAGE}`, kind: "preview", resourceId: PAGE };
const move = (tab: RightPanelSurface, to: TabMove) =>
  act(() => expect(moveTabs(threadRef, [tab], to)).toBe(true));
const toEdge = (edge: "left" | "right" | "top" | "bottom", paneId = "chat"): TabMove => ({
  to: "edge",
  paneId,
  edge,
});

function Terminal() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const white = { r: 255, g: 255, b: 255 };
    const created = GhosttyTerminalSurface.create(ref.current!, {
      host: webGhosttyHost,
      theme: { foreground: white, background: { r: 0, g: 0, b: 0 }, cursor: white },
      onData: () => {},
      onBinary: () => {},
      onReply: () => {},
      onResize: () => {},
      onSelectionChange: () => {},
      beforeKey: () => true,
      onLinkActivate: () => {},
    });
    return () => void created.then((surface) => surface.dispose());
  }, []);
  return (
    <>
      <div ref={ref} data-testid="terminal" className="relative min-h-0 flex-1" />
      {/* A frame that leaves the document, even for a moment, loads its page again. */}
      <iframe title="Beside the terminal" className="h-10" sandbox="allow-same-origin" />
    </>
  );
}

/** The drawer finds a terminal that the server has as it opens, in an effect like the window's own. */
function FoundTerminal() {
  const isOpen = useTerminalUiStateStore(
    (state) => state.terminalUiStateByThreadKey["machine:panes"]?.terminalOpen === true,
  );
  useEffect(() => {
    if (!isOpen) return;
    useTerminalUiStateStore.getState().reconcileTerminalIds(threadRef, ["found"], "first");
  }, [isOpen]);
  return null;
}

/** The thread's tabs, each pane's as the window has it. The panel is as wide as it makes itself. */
function Tabs() {
  const workspaceWindow = useWorkspaceWindow();
  const panes = usePaneTabs(threadRef);
  return (
    <>
      <WorkspacePane paneId="panel" window={workspaceWindow} className="flex w-75 flex-col">
        <TabsPlace place={tabsPlace({ windowId: workspaceWindow!.windowId, paneId: "panel" })} />
      </WorkspacePane>
      {panes.flatMap(({ windowId, paneId }) =>
        paneId === "panel" || paneId === "terminal" ? (
          []
        ) : (
          <WorkspaceTabPane key={paneId} windowId={windowId} paneId={paneId}>
            <div className="flex flex-1 flex-col">
              <TabsPlace place={tabsPlace({ windowId, paneId })} />
            </div>
          </WorkspaceTabPane>
        ),
      )}
      {usePaneContents(threadRef, panes).map(({ key, windowId, paneId, selected }) => (
        <WorkspaceTab key={key} windowId={windowId} place={tabsPlace({ windowId, paneId })}>
          {selected?.kind === "terminal" ? <Terminal /> : null}
          {selected?.kind === "preview" ? (
            <BrowserSurfaceSlot tabId={PAGE} visible className="min-h-0 flex-1" />
          ) : null}
        </WorkspaceTab>
      ))}
    </>
  );
}

/** Layouts of this test alone. The tabs of the next one would open where this one leaves them. */
function ownLayouts(): DisposableStack {
  const reset = () =>
    useWorkspaceLayoutStore.setState({ layouts: {}, threads: {}, windows: {}, focus: {} });
  reset();
  const stack = new DisposableStack();
  stack.defer(reset);
  return stack;
}

/** A window on a thread whose panel has a browser page and a terminal, over the page's own layer. */
async function openWindow(windowId = mainWorkspaceWindowId(), children: ReactNode = null) {
  await using stack = new AsyncDisposableStack();
  // Wide enough for panes beside the chat.
  await page.viewport(1400, 900);
  const panel = useRightPanelStore.getState();
  // The windows here are all the page's own, so that moves of their tabs find it.
  useTerminalUiStateStore.setState({
    terminalUiStateByThreadKey: {},
    serverObservationsByThreadKey: {},
  });
  panel.openBrowser(threadRef, PAGE);
  panel.openTerminal(threadRef, "one");
  const container = document.createElement("div");
  container.style.cssText = "display: flex; width: 1200px; height: 600px";
  stack.use(
    await render(
      <AppAtomRegistryProvider>
        <WorkspaceWindow windowId={windowId} threadRef={threadRef}>
          <Tabs />
          {children}
        </WorkspaceWindow>
        <HostedBrowserWebview
          threadRef={threadRef}
          tabId={PAGE}
          runtimeTabId={PAGE}
          initialUrl="about:blank"
          viewport={FILL_PREVIEW_VIEWPORT}
          pictureInPicture={false}
          profileId={undefined}
          zoomFactor={1}
        />
      </AppAtomRegistryProvider>,
      { container },
    ),
  );
  const canvas = await vi.waitFor(() => {
    const found = document.querySelector("[data-testid=terminal] canvas");
    expect(found).not.toBeNull();
    return found!;
  });
  const webview = await vi.waitFor(() => {
    const found = pageStage()?.contentDocument?.querySelector("webview");
    expect(found).toBeTruthy();
    return found!;
  });
  const resources = stack.move();
  return {
    container,
    canvas,
    webview,
    async [Symbol.asyncDispose]() {
      await resources.disposeAsync();
      const { windows } = useWorkspaceLayoutStore.getState();
      useWorkspaceLayoutStore.setState({ layouts: {}, threads: {}, windows });
      useRightPanelStore.setState({ byThreadKey: {} });
    },
  };
}

const pageStage = () => document.querySelector<HTMLIFrameElement>("[data-test-stage]");

/** The pane an element is drawn in; one that a split made has an id from the Workspace. */
const paneOf = (element: Element) =>
  element.closest("[data-tabset]")?.getAttribute("data-tabset-id");

/** The page is in a view of its own, which has to lie over its tab's slot. */
const expectPageOverSlot = (inPane: (pane: string | null | undefined) => boolean) =>
  vi.waitFor(() => {
    const slot = document.querySelector("[data-browser-surface-slot]")!;
    expect(inPane(paneOf(slot))).toBe(true);
    const { x, y, width, height } = slot.getBoundingClientRect();
    const layer = pageStage()!.getBoundingClientRect();
    expect(Math.min(width, height)).toBeGreaterThan(50);
    expect([layer.x, layer.y].map(Math.round)).toEqual([x, y].map(Math.round));
  });

it("keeps a terminal and a browser page when their tabs split off and move", async () => {
  await using app = await openWindow();
  const { canvas, webview } = app;
  const frame = document.querySelector("iframe")!;
  Object.assign(frame.contentWindow!, { loadedOnce: true });
  // Electron ends the page of a webview that leaves the document.
  const removed: Node[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) removed.push(...record.removedNodes);
  });
  observer.observe(pageStage()!.contentDocument!, { childList: true, subtree: true });

  await move(TERMINAL, toEdge("right"));
  await expectPageOverSlot((pane) => pane === "panel");
  const terminalPane = paneOf(canvas)!;
  expect(terminalPane).not.toBe("panel");

  // Nothing is left in the panel then, and both tabs still draw.
  await move(BROWSER, toEdge("bottom", terminalPane));
  await expectPageOverSlot((pane) => pane !== "panel" && pane !== terminalPane);

  await move(TERMINAL, { to: "pane", paneId: "panel" });
  await vi.waitFor(() => expect(paneOf(canvas)).toBe("panel"));

  // The chat's own pane mounts again, in a split with the page.
  await move(BROWSER, toEdge("top"));
  await expectPageOverSlot((pane) => pane !== "panel");
  await move(BROWSER, { to: "pane", paneId: "chat" });
  await expectPageOverSlot((pane) => pane === "chat");

  expect([...document.querySelectorAll("canvas")]).toEqual([canvas]);
  expect([...pageStage()!.contentDocument!.querySelectorAll("webview")]).toEqual([webview]);
  observer.takeRecords().forEach((record) => removed.push(...record.removedNodes));
  observer.disconnect();
  expect(removed.filter((node) => node.contains(webview))).toEqual([]);
  expect(frame.contentWindow).toHaveProperty("loadedOnce", true);
});

it("keeps a browser page over its tab when its pane moves without changing size", async () => {
  await using app = await openWindow();
  await move(TERMINAL, toEdge("right"));
  const terminalPane = paneOf(app.canvas)!;
  await move(BROWSER, toEdge("bottom", terminalPane));
  await expectPageOverSlot((pane) => pane !== "panel");

  const slot = document.querySelector("[data-browser-surface-slot]")!;
  const below = slot.getBoundingClientRect();
  await move(BROWSER, toEdge("top", terminalPane));
  await vi.waitFor(() => expect(slot.getBoundingClientRect().y).toBeLessThan(below.y));
  expect(slot.getBoundingClientRect().height).toBe(below.height);
  await expectPageOverSlot((pane) => pane !== "panel");
});

it("opens a window as it was left, and keeps the layouts of other windows", async () => {
  const later = { layout: { version: 2, from: "a later build" }, savedAt: 1 };
  useWorkspaceLayoutStore.setState({ windows: { later } });
  {
    await using app = await openWindow();
    await move(TERMINAL, toEdge("right"));
    await vi.waitFor(() => expect(paneOf(app.canvas)).not.toBe("panel"));
  }
  // A reload leaves only what was written to storage.
  useWorkspaceLayoutStore.setState({ layouts: {}, threads: {} });
  await useWorkspaceLayoutStore.persist.rehydrate();
  {
    await using app = await openWindow();
    await vi.waitFor(() => expect(paneOf(app.canvas)).not.toBe("panel"));
  }
  expect(useWorkspaceLayoutStore.getState().windows["later"]).toEqual(later);
});

it("keeps the panel closed for a tab in another pane, and closes it with its last tab", async () => {
  await using _app = await openWindow();
  const panel = () => useRightPanelStore.getState();
  const stateOf = () => panel().byThreadKey["machine:panes"]!;
  await move(TERMINAL, toEdge("bottom"));
  await act(() => panel().close(threadRef));
  await act(() => panel().openTerminal(threadRef, "one"));
  expect(stateOf()).toMatchObject({ isOpen: false, activeSurfaceId: TERMINAL.id });
  await act(() => panel().openBrowser(threadRef, PAGE));
  expect(stateOf().isOpen).toBe(true);

  await move(BROWSER, { to: "pane", paneId: "terminal" });
  expect(stateOf().isOpen).toBe(false);
  const drawer = () =>
    useTerminalUiStateStore.getState().terminalUiStateByThreadKey["machine:panes"];
  expect(drawer()?.terminalOpen).toBe(true);
  // The drawer's store has no terminal, and the drawer stays open for the tab it has.
  expect(drawer()?.terminalIds).toEqual([]);
  await act(() => panel().closeSurface(threadRef, BROWSER.id));
  expect(drawer()?.terminalOpen ?? false).toBe(false);
  expect(panesOf(threadRef).flatMap(({ surfaces }) => surfaces.map(({ id }) => id))).toEqual([
    TERMINAL.id,
  ]);
});

it("folds panes into the panel in a small window, and back once they fit without it", async () => {
  using _layouts = ownLayouts();
  await using app = await openWindow();
  await move(BROWSER, toEdge("right"));
  await move(TERMINAL, toEdge("left"));
  const isOpen = () => useRightPanelStore.getState().byThreadKey["machine:panes"]!.isOpen;
  const panes = () =>
    panesOf(threadRef).flatMap(({ paneId, surfaces }) => (surfaces.length > 0 ? [paneId] : []));
  const beside = panes();
  expect([beside.length, isOpen()]).toEqual([2, false]);
  app.container.style.width = "700px";
  await vi.waitFor(() => expect([panes(), isOpen()]).toEqual([["panel"], true]));
  // The panes need more than the panel leaves them here.
  app.container.style.width = "1000px";
  await vi.waitFor(() => expect([panes(), isOpen()]).toEqual([beside, false]));
});

it("keeps the panes of a chat in the panel while another chat's empty panel takes their room", async () => {
  using _layouts = ownLayouts();
  await using app = await openWindow();
  await move(BROWSER, toEdge("right"));
  await move(TERMINAL, toEdge("left"));
  const windowId = mainWorkspaceWindowId();
  const other = scopeThreadRef(threadRef.environmentId, ThreadId.make("other"));
  const split = splitChatPane(readWindowLayout(windowId)!, "chat", "right", other)!;
  await act(() => {
    useRightPanelStore.getState().show(other);
    const leaving = workspaceTabId(threadRef);
    saveWindowLayout(windowId, split.layout, { paneId: split.paneId, leaving });
  });
  const isFolded = () => useWorkspaceLayoutStore.getState().withoutTabPanes[windowId] === true;
  app.container.style.width = "800px";
  await vi.waitFor(() => expect(isFolded()).toBe(true));
  const unfoldedAt: string[] = [];
  using changes = new DisposableStack();
  changes.defer(
    useWorkspaceLayoutStore.subscribe(() => {
      if (!isFolded()) unfoldedAt.push(app.container.style.width);
    }),
  );
  // Enough for every pane only without the panel, which is open for the chat the user is in.
  app.container.style.width = "1300px";
  await new Promise<void>((resolve) => {
    const observer = changes.adopt(new ResizeObserver(() => resolve()), (it) => it.disconnect());
    observer.observe(app.container);
  });
  app.container.style.width = "1900px";
  await vi.waitFor(() => expect(isFolded()).toBe(false));
  expect(unfoldedAt[0]).toBe("1900px");
  expect(useRightPanelStore.getState().byThreadKey["machine:other"]?.isOpen).toBe(true);
});

it("keeps showing a tab in the drawer when a terminal opens there before the window saved its layout", async () => {
  await using _app = await openWindow(undefined, <FoundTerminal />);
  await move(BROWSER, { to: "pane", paneId: "terminal" });
  const drawer = panesOf(threadRef).find(({ paneId }) => paneId === "terminal");
  expect(drawer?.surfaces.map(({ id }) => id)).toEqual([BROWSER.id, "terminal:group-found"]);
  expect(drawer?.selected?.id).toBe(BROWSER.id);
});

it("keeps the panes of tabs when the chat's pane moves past them", async () => {
  await using _app = await openWindow();
  await move(TERMINAL, toEdge("right"));
  const layout = readWindowLayout(mainWorkspaceWindowId())!;
  expect(tabPanes(stepChatPane(layout, "chat", "right")!)).toHaveLength(1);
});

it("opens the tabs, splits and sizes that a build without panes of tabs saved", async () => {
  const windowId = mainWorkspaceWindowId();
  for (const [key, saved] of Object.entries(savedByLastBuild)) {
    localStorage.setItem(key, JSON.stringify(saved).replace("WINDOW", windowId));
  }
  const stores = [useRightPanelStore, useTerminalUiStateStore, useWorkspaceLayoutStore];
  await Promise.all(stores.map(({ persist }) => persist.rehydrate()));
  await using _disposed = {
    [Symbol.asyncDispose]: async () => {
      for (const { persist } of stores) persist.clearStorage();
      useRightPanelStore.setState({ byThreadKey: {} });
      useTerminalUiStateStore.setState({ terminalUiStateByThreadKey: {} });
      useWorkspaceLayoutStore.setState({ layouts: {}, threads: {}, windows: {} });
    },
  };
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <WorkspaceWindow windowId={windowId} threadRef={threadRef}>
        {null}
      </WorkspaceWindow>
    </AppAtomRegistryProvider>,
  );
  const drawer = useTerminalUiStateStore.getState().terminalUiStateByThreadKey["machine:panes"];
  expect(drawer).toMatchObject({ terminalOpen: true, terminalHeight: 333 });
  expect(useRightPanelStore.getState().byThreadKey["machine:panes"]).toMatchObject({
    isOpen: true,
    maximized: true,
  });
  expect(
    panesOf(threadRef).map(({ paneId, surfaces, selected }) => [
      paneId,
      surfaces.map((tab) => (tab.kind === "terminal" ? tab.terminalIds.join("+") : tab.id)),
      selected?.id,
    ]),
  ).toEqual([
    ["panel", ["diff", "file:src/index.ts", "term-4"], "diff"],
    ["terminal", ["term-1+term-2", "term-3"], "terminal:group-term-1"],
  ]);
});
