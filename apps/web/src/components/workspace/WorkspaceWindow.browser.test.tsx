import "~/index.css";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { WorkspaceTabData } from "@t3tools/client-runtime/workspace-layout";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { FILL_PREVIEW_VIEWPORT } from "@t3tools/contracts/preview";
import { useEffect, useRef } from "react";
import type { WorkspaceImperativeHandle } from "react-resizable-panels";
import { expect, it, vi } from "vite-plus/test";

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
  Object.assign(window, { desktopBridge: answering({ preview }) });
});

import { BrowserSurfaceSlot } from "~/browser/BrowserSurfaceSlot";
import { browserSurfaceElementId } from "~/browser/browserSurfaceStore";
import { HostedBrowserWebview } from "~/browser/HostedBrowserWebview";
import { type RightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { webGhosttyHost } from "~/terminal/ghostty/host";
import { useWorkspaceLayoutStore } from "~/workspaceLayoutStore";
import { panelTabId, usePlacedPanelTabs } from "~/workspaceSurfaces";
import { GhosttyTerminalSurface } from "@t3tools/terminal-ghostty/surface";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { render } from "../../../test/render";
import { PanelTabsPlace, WorkspacePane, WorkspaceTab, WorkspaceWindow } from "./WorkspaceWindow";
import { useWorkspaceWindow } from "./workspaceWindowContext";

const threadRef = scopeThreadRef(EnvironmentId.make("machine"), ThreadId.make("panes"));
const TERMINAL = panelTabId(threadRef, {
  id: "terminal:one",
  kind: "terminal",
  resourceId: "one",
  terminalIds: ["one"],
  activeTerminalId: "one",
});
const BROWSER = panelTabId(threadRef, { id: "browser:page", kind: "preview", resourceId: "page" });
const PAGE = "page";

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

/** The thread's panel, as wide as it makes itself, drawing its selected tab. */
function Panel() {
  const workspaceWindow = useWorkspaceWindow();
  const { surfaces, activeSurfaceId } = useRightPanelStore(
    (state) => state.byThreadKey[`${threadRef.environmentId}:${threadRef.threadId}`]!,
  );
  const { selected, moved } = usePlacedPanelTabs(
    workspaceWindow?.windowId,
    threadRef,
    surfaces,
    surfaces.find(({ id }) => id === activeSurfaceId) ?? null,
  );
  return (
    <WorkspacePane paneId="panel" window={workspaceWindow} className="flex w-75 flex-col">
      <PanelTabsPlace />
      {[...(selected ? [selected] : []), ...moved].map((surface: RightPanelSurface) => {
        const tabId = panelTabId(threadRef, surface);
        return (
          <WorkspaceTab key={tabId} tabId={tabId}>
            {surface.kind === "terminal" ? (
              <Terminal />
            ) : (
              <BrowserSurfaceSlot tabId={PAGE} visible className="min-h-0 flex-1" />
            )}
          </WorkspaceTab>
        );
      })}
    </WorkspacePane>
  );
}

const workspace: { handle: WorkspaceImperativeHandle<WorkspaceTabData> | null } = { handle: null };

/** A window on a thread whose panel has a browser page and a terminal, over the page's own layer. */
async function openWindow(windowId: string) {
  await using stack = new AsyncDisposableStack();
  const panel = useRightPanelStore.getState();
  panel.openBrowser(threadRef, PAGE);
  panel.openTerminal(threadRef, "one");
  const container = document.createElement("div");
  container.style.cssText = "display: flex; width: 1200px; height: 600px";
  stack.use(
    await render(
      <AppAtomRegistryProvider>
        <WorkspaceWindow
          windowId={windowId}
          threadRef={threadRef}
          canArrange
          workspaceRef={(handle) => {
            workspace.handle = handle;
          }}
        >
          <Panel />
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
    const found = document.querySelector("webview");
    expect(found).not.toBeNull();
    return found!;
  });
  const resources = stack.move();
  return { canvas, webview, [Symbol.asyncDispose]: () => resources.disposeAsync() };
}

/** The pane an element is drawn in; one that a split made has an id from the Workspace. */
const paneOf = (element: Element) =>
  element.closest("[data-tabset]")?.getAttribute("data-tabset-id");

/** The page is drawn in a layer of its own, which has to lie over its tab's slot. */
const expectPageOverSlot = (inPane: (pane: string | null | undefined) => boolean) =>
  vi.waitFor(() => {
    const slot = document.querySelector("[data-browser-surface-slot]")!;
    expect(inPane(paneOf(slot))).toBe(true);
    const { x, y, width, height } = slot.getBoundingClientRect();
    const layer = document.getElementById(browserSurfaceElementId(PAGE))!.getBoundingClientRect();
    expect(Math.min(width, height)).toBeGreaterThan(50);
    expect([layer.x, layer.y].map(Math.round)).toEqual([x, y].map(Math.round));
  });

it("keeps a terminal and a browser page when their tabs split off and move", async () => {
  await using app = await openWindow("split");
  const { canvas, webview } = app;
  const handle = workspace.handle!;
  const frame = document.querySelector("iframe")!;
  Object.assign(frame.contentWindow!, { loadedOnce: true });
  // Electron ends the page of a webview that leaves the document.
  const layer = document.getElementById(browserSurfaceElementId(PAGE))!;
  const removed: Node[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) removed.push(...record.removedNodes);
  });
  observer.observe(layer, { childList: true, subtree: true });

  handle.moveTab(TERMINAL, { tabsetId: "panel", region: "right" });
  await expectPageOverSlot((pane) => pane === "panel");
  const terminalPane = paneOf(canvas)!;
  expect(terminalPane).not.toBe("panel");

  // Nothing is left in the panel then, and both tabs still draw.
  handle.moveTab(BROWSER, { tabsetId: terminalPane, region: "bottom" });
  await expectPageOverSlot((pane) => pane !== "panel" && pane !== terminalPane);

  handle.moveTab(TERMINAL, { tabsetId: "panel", index: 0 });
  await vi.waitFor(() => expect(paneOf(canvas)).toBe("panel"));

  // The panel's own pane mounts again, in a split with the page.
  handle.moveTab(BROWSER, { tabsetId: "panel", region: "top" });
  await vi.waitFor(() => expect(document.querySelectorAll("[data-split]")).toHaveLength(3));
  await expectPageOverSlot((pane) => pane !== "panel");

  expect([...document.querySelectorAll("canvas")]).toEqual([canvas]);
  expect([...document.querySelectorAll("webview")]).toEqual([webview]);
  observer.takeRecords().forEach((record) => removed.push(...record.removedNodes));
  observer.disconnect();
  expect(removed.filter((node) => node.contains(webview))).toEqual([]);
  expect(frame.contentWindow).toHaveProperty("loadedOnce", true);
});

it("keeps a browser page over its tab when its pane moves without changing size", async () => {
  await using app = await openWindow("swap");
  const handle = workspace.handle!;
  handle.moveTab(TERMINAL, { tabsetId: "panel", region: "right" });
  await expectPageOverSlot((pane) => pane === "panel");
  const terminalPane = paneOf(app.canvas)!;
  handle.moveTab(BROWSER, { tabsetId: terminalPane, region: "bottom" });
  await expectPageOverSlot((pane) => pane !== "panel");

  const slot = document.querySelector("[data-browser-surface-slot]")!;
  const below = slot.getBoundingClientRect();
  handle.moveTabset(paneOf(slot)!, { tabsetId: terminalPane, region: "top" });
  await vi.waitFor(() => expect(slot.getBoundingClientRect().y).toBeLessThan(below.y));
  expect(slot.getBoundingClientRect().height).toBe(below.height);
  await expectPageOverSlot((pane) => pane !== "panel");
});

it("opens a window as it was left, and keeps the layouts of other windows", async () => {
  const later = { layout: { version: 2, from: "a later build" }, savedAt: 1 };
  useWorkspaceLayoutStore.setState({ windows: { later } });
  {
    await using app = await openWindow("left");
    workspace.handle!.moveTab(TERMINAL, { tabsetId: "panel", region: "right" });
    await vi.waitFor(() => expect(paneOf(app.canvas)).not.toBe("panel"));
  }
  // A reload leaves only what was written to storage.
  useWorkspaceLayoutStore.setState({ layouts: {} });
  await useWorkspaceLayoutStore.persist.rehydrate();
  {
    await using app = await openWindow("left");
    await vi.waitFor(() => expect(paneOf(app.canvas)).not.toBe("panel"));
  }
  await using other = await openWindow("other");
  expect(paneOf(other.canvas)).toBe("panel");
  expect(useWorkspaceLayoutStore.getState().windows["later"]).toEqual(later);
});

it("gives frames and browser pages no part in dragging a tab", async () => {
  await using app = await openWindow("drag");
  useRightPanelStore.getState().openBrowser(threadRef, PAGE);
  await expectPageOverSlot((pane) => pane === "panel");
  const source = document.createElement("div");
  const frame = document.createElement("iframe");
  document.body.append(source, frame);
  await using _elements = {
    [Symbol.asyncDispose]: async () => {
      source.remove();
      frame.remove();
    },
  };
  const takesPointer = () =>
    [frame, app.webview].map((element) => getComputedStyle(element).pointerEvents !== "none");
  const pointer = (type: string, clientX: number) =>
    new PointerEvent(type, {
      bubbles: true,
      button: type === "pointermove" ? -1 : 0,
      buttons: 1,
      clientX,
      clientY: 200,
      isPrimary: true,
      pointerId: 1,
      pointerType: "mouse",
    });
  source.addEventListener("pointerdown", (event) => {
    void workspace.handle!.startExternalDrag(event, {
      tab: { id: "dragged", data: { ...threadRef, surface: { kind: "diff" } } },
    });
  });
  expect(takesPointer()).toEqual([true, true]);

  source.dispatchEvent(pointer("pointerdown", 400));
  document.dispatchEvent(pointer("pointermove", 440));
  await vi.waitFor(() => expect(takesPointer()).toEqual([false, false]));

  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await vi.waitFor(() => expect(takesPointer()).toEqual([true, true]));
});
