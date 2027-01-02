import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { GhosttyTerminalSurface } from "@t3tools/terminal-ghostty/surface";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { commands, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { createWorkspaceTabs, pagePoint } from "../../test/workspaceTabs";
import { OwnerWindowContext, useOwnerWindow } from "../lib/ownerWindow";
import { webGhosttyHost } from "../terminal/ghostty/host";
import { closeAllThreadPopouts } from "../extraWindows";
import { openThreadPopout, useThreadPopoutStore } from "../threadPopoutStore";
import { ThreadPopoutHost } from "./ThreadPopoutHost";

const tabIn = (view: Window, id: string) => view.document.querySelector(`[data-tab-id="${id}"]`)!;
const panelsIn = (view: Window) => view.document.querySelector("[data-tab-panels]")!;
const pointIn = (view: Window, element: Element) => ({
  window: view === window ? null : view.name,
  ...pagePoint(element),
});
const dragTab = (id: string, from: Window, to: Window) =>
  commands.dragBetweenWindows(pointIn(from, tabIn(from, id)), pointIn(to, panelsIn(to)));

/** A thread's pop-out, with a Workspace in place of its chat. */
async function openPopout(WindowWorkspace: (props: { id: string }) => React.ReactNode) {
  const threadRef = {
    environmentId: EnvironmentId.make("away"),
    threadId: ThreadId.make("there"),
  };
  const Chat = () => <WindowWorkspace id="popout" />;
  await openThreadPopout(
    threadRef,
    async () => ({ LinkedThread: Chat, ensurePierreIconSprite: () => {} }) as never,
    { viaEnvironmentId: EnvironmentId.make("here"), ...threadRef, label: "Away", title: "Thread" },
  );
  const { window: view } = useThreadPopoutStore.getState().popouts[0]!;
  await vi.waitFor(() => expect(panelsIn(view)).not.toBeNull());
  return view;
}

function usePopoutWindow() {
  return useThreadPopoutStore((state) => state.popouts[0]?.window) ?? window;
}

it("keeps a tab mounted when it is dragged to a pop-out and back", async () => {
  const workspaces = createWorkspaceTabs({ main: ["draft", "left"], popout: ["other"] });
  const unmounted = vi.fn();
  function Draft({ id }: { readonly id: string }) {
    const [clicks, setClicks] = useState(0);
    const place = useOwnerWindow() === window ? "main" : "popout";
    useEffect(() => () => unmounted(id), [id]);
    return (
      <>
        <button type="button" onClick={() => setClicks(clicks + 1)}>
          {clicks} in {place}
        </button>
        <input />
      </>
    );
  }
  function App() {
    const popout = usePopoutWindow();
    return (
      <>
        <workspaces.WindowWorkspace id="main" />
        <ThreadPopoutHost />
        <workspaces.Tabs>
          {({ id, windowId }) => (
            <OwnerWindowContext value={windowId === "main" ? window : popout}>
              <Draft id={id} />
            </OwnerWindowContext>
          )}
        </workspaces.Tabs>
      </>
    );
  }
  await using stack = new AsyncDisposableStack();
  stack.defer(closeAllThreadPopouts);
  stack.use(await render(<App />));
  const popout = await openPopout(workspaces.WindowWorkspace);

  const button = workspaces.elementOf("draft").querySelector("button")!;
  const input = workspaces.elementOf("draft").querySelector("input")!;
  await userEvent.click(button);
  await userEvent.fill(input, "unsent");

  await dragTab("draft", window, popout);
  await vi.waitFor(() => expect(button.textContent).toBe("1 in popout"));
  expect(workspaces.tabIds("main")).toEqual(["left"]);
  expect(input.ownerDocument).toBe(popout.document);
  expect(input.value).toBe("unsent");

  await dragTab("draft", popout, window);
  await vi.waitFor(() => expect(button.textContent).toBe("1 in main"));
  expect(input.ownerDocument).toBe(document);
  expect(input.value).toBe("unsent");
  expect(unmounted).not.toHaveBeenCalled();
});

it("rebinds a terminal to the window its tab is dragged to", async () => {
  const workspaces = createWorkspaceTabs({ main: ["shell", "left"], popout: ["other"] });
  const created = Promise.withResolvers<GhosttyTerminalSurface>();
  const onData = vi.fn();
  const onResize = vi.fn();
  function Terminal() {
    const ref = useRef<HTMLDivElement>(null);
    const surface = useRef<GhosttyTerminalSurface>(null);
    useEffect(() => {
      void GhosttyTerminalSurface.create(ref.current!, {
        host: webGhosttyHost,
        theme: {
          foreground: { r: 255, g: 255, b: 255 },
          background: { r: 0, g: 0, b: 0 },
          cursor: { r: 255, g: 255, b: 255 },
        },
        onData,
        onBinary: () => {},
        onReply: () => {},
        onResize,
        onSelectionChange: () => {},
        beforeKey: () => true,
        onLinkActivate: () => {},
      }).then((next) => {
        surface.current = next;
        created.resolve(next);
      });
      return () => surface.current?.dispose();
    }, []);
    // Does nothing while the terminal stays in its document.
    useLayoutEffect(() => {
      void surface.current?.rebind();
    });
    return <div ref={ref} style={{ position: "relative", width: 380, height: 200 }} />;
  }
  function App() {
    const popout = usePopoutWindow();
    return (
      <>
        <workspaces.WindowWorkspace id="main" />
        <ThreadPopoutHost />
        <workspaces.Tabs>
          {({ id, windowId }) => (
            <OwnerWindowContext value={windowId === "main" ? window : popout}>
              {id === "shell" ? <Terminal /> : id}
            </OwnerWindowContext>
          )}
        </workspaces.Tabs>
      </>
    );
  }
  await using stack = new AsyncDisposableStack();
  stack.defer(closeAllThreadPopouts);
  stack.use(await render(<App />));
  const popout = await openPopout(workspaces.WindowWorkspace);
  const surface = await created.promise;
  const canvas = surface.canvas;
  surface.write(Array.from({ length: 80 }, (_, row) => `line ${row}`).join("\r\n"));
  surface.revealMatch(surface.findMatches("line 30")[0]!, "line 30");
  const scrolledTo = await vi.waitUntil(() => surface.scrollbar.getAttribute("aria-valuenow"));
  const { cols, rows } = surface;
  await vi.waitFor(() => expect(onResize).toHaveBeenCalled());
  onResize.mockClear();

  await dragTab("shell", window, popout);
  await vi.waitFor(() => expect(canvas.ownerDocument).toBe(popout.document));
  // Its fonts are loaded into the new document, which draws nothing with the old one's.
  await vi.waitFor(() =>
    expect([...popout.document.fonts].map(({ family }) => family.replaceAll('"', ""))).toContain(
      "Symbols Nerd Font Mono",
    ),
  );
  expect(surface.getSelection()).toBe("line 30");
  expect(surface.scrollbar.getAttribute("aria-valuenow")).toBe(scrolledTo);
  expect(surface.findMatches("line 30")).toHaveLength(1);
  expect([surface.cols, surface.rows]).toEqual([cols, rows]);
  // A resize would reach the shared session, and its program would redraw.
  expect(onResize).not.toHaveBeenCalled();

  // Keys and size changes of the new window reach it.
  surface.focus();
  expect(popout.document.activeElement).toBe(surface.input);
  surface.input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "a", code: "KeyA", bubbles: true, cancelable: true }),
  );
  await vi.waitFor(() => expect(onData).toHaveBeenCalledWith("a"));
  canvas.parentElement!.style.width = "250px";
  await vi.waitFor(() => expect(surface.cols).toBeLessThan(cols));
});

it("exchanges tabs between two web windows by drag", async () => {
  const open = async (name: string, tabs: ReadonlyArray<string>) => {
    const query = new URLSearchParams(tabs.map((id) => ["tab", id]));
    const view = window.open(
      `/test/fixtures/workspace-window/index.html?${query}`,
      name,
      "popup,width=420,height=320",
    )!;
    await vi.waitFor(() => expect(tabIn(view, tabs[0]!)).not.toBeNull());
    return view;
  };
  const tabs = (view: Window) =>
    [...view.document.querySelectorAll("[data-tab-id]")].map(
      (tab) => (tab as HTMLElement).dataset["tabId"],
    );
  using stack = new DisposableStack();
  const one = stack.adopt(await open("workspace-one", ["a", "b"]), (view) => view.close());
  const two = stack.adopt(await open("workspace-two", ["c", "d"]), (view) => view.close());

  await dragTab("a", one, two);
  await vi.waitFor(() => expect(tabs(two).toSorted()).toEqual(["a", "c", "d"]));
  await vi.waitFor(() => expect(tabs(one)).toEqual(["b"]));
  await vi.waitFor(() => expect(two.document.body.textContent).toContain("content of a"));

  await dragTab("c", two, one);
  await vi.waitFor(() => expect(tabs(one).toSorted()).toEqual(["b", "c"]));
  await vi.waitFor(() => expect(tabs(two).toSorted()).toEqual(["a", "d"]));
});
