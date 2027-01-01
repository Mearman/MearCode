import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { GhosttyTerminalSurface } from "@t3tools/terminal-ghostty/surface";
import { DndContext, useDraggable, useSensor, useSensors } from "@dnd-kit/core";
import type { Editor } from "@tiptap/core";
import { Activity, createRef, Profiler, useLayoutEffect, useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { create } from "zustand";
import { expect, it, vi } from "vite-plus/test";
import { commands, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { createWorkspaceTabs, pagePoint } from "../../test/workspaceTabs";
import { OwnerWindowContext, useOwnerWindow } from "../lib/ownerWindow";
import { webGhosttyHost } from "../terminal/ghostty/host";
import {
  closeAllThreadPopouts,
  openThreadPopout,
  useThreadPopoutStore,
} from "../threadPopoutStore";
import { ThreadPopoutHost } from "./ThreadPopoutHost";
import { PortalContainerContext } from "./ui/portal-container";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "./ui/menu";
import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from "./ComposerPromptEditorTiptap";
import { SidebarPointerSensor } from "./Sidebar.pointer";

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
    async () => ({ ChatView: Chat, LinkedThread: Chat, ensurePierreIconSprite: () => {} }) as never,
    { viaEnvironmentId: EnvironmentId.make("here"), ...threadRef, label: "Away", title: "Thread" },
  );
  const { window: view } = useThreadPopoutStore.getState().popouts[0]!;
  await vi.waitFor(() => expect(panelsIn(view)).not.toBeNull());
  return view;
}

function usePopoutWindow() {
  return useThreadPopoutStore((state) => state.popouts[0]?.window) ?? window;
}

/** What a pop-out gives the content of its window; the contexts stay mounted when a tab moves. */
function InWindow({ windowId, children }: { windowId: string; children: React.ReactNode }) {
  const popout = useThreadPopoutStore((state) => state.popouts[0]);
  const away = windowId !== "main" && popout !== undefined;
  return (
    <OwnerWindowContext value={away ? popout.window : window}>
      <PortalContainerContext value={away ? popout.popups : undefined}>
        {children}
      </PortalContainerContext>
    </OwnerWindowContext>
  );
}

it("PROOF split keeps the canvas and the page of a frame", async () => {
  const workspaces = createWorkspaceTabs({ main: ["shell", "left"] });
  const created = Promise.withResolvers<GhosttyTerminalSurface>();
  const unmounted = vi.fn();
  function Shell() {
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => {
      void GhosttyTerminalSurface.create(ref.current!, {
        host: webGhosttyHost,
        theme: {
          foreground: { r: 255, g: 255, b: 255 },
          background: { r: 0, g: 0, b: 0 },
          cursor: { r: 255, g: 255, b: 255 },
        },
        onData: () => {},
        onBinary: () => {},
        onReply: () => {},
        onResize: () => {},
        onSelectionChange: () => {},
        beforeKey: () => true,
        onLinkActivate: () => {},
      }).then(created.resolve);
      return () => unmounted();
    }, []);
    return (
      <>
        <div ref={ref} style={{ position: "relative", width: 300, height: 100 }} />
        <iframe title="page" />
      </>
    );
  }
  await using _screen = await render(
    <>
      <workspaces.WindowWorkspace id="main" />
      <workspaces.Tabs>{({ id }) => (id === "shell" ? <Shell /> : id)}</workspaces.Tabs>
    </>,
  );
  const surface = await created.promise;
  const frame = workspaces.elementOf("shell").querySelector("iframe")!;
  const page = frame.contentWindow!;
  Object.assign(page, { marked: true });
  expect(
    workspaces.handle("main").moveTab("shell", { tabsetId: "main-tabs", region: "right" }),
  ).not.toBe(false);
  await vi.waitFor(() => expect(document.querySelectorAll("[data-tab-panels]")).toHaveLength(2));
  expect(surface.canvas.isConnected).toBe(true);
  expect(workspaces.elementOf("shell").contains(surface.canvas)).toBe(true);
  expect(frame.contentWindow).toBe(page);
  expect(frame.contentWindow).toHaveProperty("marked", true);
  expect(unmounted).not.toHaveBeenCalled();
});

it("PROOF a pop-out Workspace has styles, popups and keyboard", async () => {
  const workspaces = createWorkspaceTabs({ main: ["left"], popout: ["one", "two"] });
  await using stack = new AsyncDisposableStack();
  stack.defer(closeAllThreadPopouts);
  stack.use(
    await render(
      <>
        <workspaces.WindowWorkspace id="main" />
        <ThreadPopoutHost />
        <workspaces.Tabs>
          {({ id, windowId }) => (
            <InWindow windowId={windowId}>
              <p className="text-muted-foreground">{id}</p>
              <Menu>
                <MenuTrigger>Open {id}</MenuTrigger>
                <MenuPopup>
                  <MenuItem>Entry {id}</MenuItem>
                </MenuPopup>
              </Menu>
            </InWindow>
          )}
        </workspaces.Tabs>
      </>,
    ),
  );
  const view = await openPopout(workspaces.WindowWorkspace);
  await vi.waitFor(() => expect(workspaces.elementOf("one").ownerDocument).toBe(view.document));
  const colour = (owner: Window, id: string) =>
    owner.getComputedStyle(workspaces.elementOf(id).querySelector("p")!).color;
  expect(colour(view, "one")).toBe(colour(window, "left"));
  expect(colour(view, "one")).not.toBe(view.getComputedStyle(view.document.body).color);

  const middle = (e: Element) => pagePoint(e);
  // Trusted keys: arrows move between tabs, Ctrl+M moves a tab without a pointer.
  await commands.typeInWindow(view.name, middle(tabIn(view, "one")), "ArrowRight");
  expect(view.document.activeElement).toBe(tabIn(view, "two"));
  await commands.typeInWindow(view.name, middle(tabIn(view, "two")), "Control+m|ArrowRight|Enter");
  await vi.waitFor(() => expect(workspaces.model("popout").root.type).toBe("split"));
  const separator = view.document.querySelector("[role=separator]")!;
  const before = panelsIn(view).getBoundingClientRect().width;
  await commands.typeInWindow(view.name, middle(separator), "ArrowLeft|ArrowLeft");
  await vi.waitFor(() => expect(panelsIn(view).getBoundingClientRect().width).toBeLessThan(before));
  await commands.typeInWindow(
    view.name,
    middle(workspaces.elementOf("one").querySelector("button")!),
    "ArrowDown",
  );
  await vi.waitFor(() => expect(view.document.body.textContent).toContain("Entry one"));
  expect(document.body.textContent).not.toContain("Entry one");
});

it("PROOF the composer keeps text and undo across windows and while hidden", async () => {
  const workspaces = createWorkspaceTabs({ main: ["write", "left"], popout: ["other"] });
  const editorRef = createRef<ComposerPromptEditorHandle>();
  const useDrafts = create(() => ({ value: "", cursor: 0 }));
  const editor = () =>
    workspaces.elementOf("write").querySelector<HTMLElement & { editor: Editor }>(".tiptap")!;
  function Composer() {
    const prompt = useDrafts();
    const view = useOwnerWindow();
    useLayoutEffect(() => {
      if (view !== window) editor()?.editor.view.updateRoot();
    }, [view]);
    return (
      <ComposerPromptEditorTiptap
        editorRef={editorRef}
        draftKey="proof-draft"
        value={prompt.value}
        cursor={prompt.cursor}
        richTextEnabled
        contextRecords={new Map()}
        skills={[]}
        disabled={false}
        placeholder=""
        onChange={(value, cursor) => useDrafts.setState({ value, cursor })}
        onPaste={() => {}}
        onCommandKeyDown={() => false}
      />
    );
  }
  await using stack = new AsyncDisposableStack();
  stack.defer(closeAllThreadPopouts);
  stack.use(
    await render(
      <>
        <workspaces.WindowWorkspace id="main" />
        <ThreadPopoutHost />
        <workspaces.Tabs>
          {({ id, windowId, visible }) => (
            <InWindow windowId={windowId}>{id === "write" ? visible && <Composer /> : id}</InWindow>
          )}
        </workspaces.Tabs>
      </>,
    ),
  );
  const view = await openPopout(workspaces.WindowWorkspace);
  await vi.waitFor(() => expect(editor()).not.toBeNull());
  const element = editor();
  const instance = element.editor;
  await userEvent.click(element);
  await userEvent.keyboard("hello");

  await dragTab("write", window, view);
  await vi.waitFor(() => expect(element.ownerDocument).toBe(view.document));
  await vi.waitFor(() => expect(workspaces.tabIds("popout")).toContain("write"));
  expect(editor().editor).toBe(instance);
  expect(instance.view.root).toBe(view.document);
  // Trusted typing in the new window, in the middle of the text, then undo back past the move.
  await commands.typeInWindow(view.name, pagePoint(element), "End|ArrowLeft|ArrowLeft|X");
  await vi.waitFor(() => expect(element.textContent).toBe("helXlo"));
  expect(instance.view.hasFocus()).toBe(true);
  instance.commands.undo();
  expect(element.textContent).toBe("hello");
  instance.commands.undo();
  expect(element.textContent).toBe("");
  instance.commands.redo();
  await vi.waitFor(() => expect(useDrafts.getState().value).toBe("hello"));

  workspaces.handle("popout").selectTab("other");
  await vi.waitFor(() => expect(editor()).toBeNull());
  workspaces.handle("popout").selectTab("write");
  await vi.waitFor(() => expect(editor()?.textContent).toBe("hello"));
  editor().editor.commands.undo();
  expect(editor().textContent).toBe("");
});

it("PROOF a sidebar row dragged with dnd-kit drops into the Workspace", async () => {
  const workspaces = createWorkspaceTabs({ main: ["left"] });
  const ended = vi.fn();
  const over = (point: { x: number; y: number }) =>
    document.elementFromPoint(point.x, point.y)?.closest("[data-workspace]") != null;
  function Row() {
    const { listeners, setNodeRef } = useDraggable({ id: "row" });
    return (
      <div
        ref={setNodeRef}
        data-row
        style={{ width: 200, height: 30, touchAction: "none" }}
        onPointerDown={(event) => {
          listeners?.["onPointerDown"]?.(event);
          void workspaces
            .handle("main")
            .startExternalDrag(event, { tab: { id: "thread", title: "thread", data: undefined } })
            .then((result) => ended(result === null ? "refused" : "added"));
        }}
      >
        Row
      </div>
    );
  }
  function Sidebar() {
    const sensors = useSensors(
      useSensor(SidebarPointerSensor, {
        distance: 6,
        onAttach: () => {},
        onFinish: () => {},
        onMove: over,
        onDrop: over,
      }),
    );
    return (
      <DndContext
        sensors={sensors}
        onDragEnd={() => ended("sorted")}
        onDragCancel={() => ended("cancelled")}
      >
        <Row />
      </DndContext>
    );
  }
  await using screen = await render(
    <>
      <Sidebar />
      <workspaces.WindowWorkspace id="main" />
      <workspaces.Tabs>{({ id }) => id}</workspaces.Tabs>
    </>,
  );
  await userEvent.dragAndDrop(screen.container.querySelector("[data-row]")!, panelsIn(window), {
    steps: 8,
  } as never);
  await vi.waitFor(() => expect(workspaces.tabIds("main")).toEqual(["left", "thread"]));
  await vi.waitFor(() =>
    expect(ended.mock.calls.flat().toSorted()).toEqual(["added", "cancelled"]),
  );
});

it("PROOF a stream renders as often as outside a Workspace, and not while hidden", async () => {
  const workspaces = createWorkspaceTabs({ main: ["shown", "covered"] });
  const useStream = create(() => ({ text: "" }));
  const renders = vi.fn();
  const commits = vi.fn();
  function Stream({ id }: { id: string }) {
    const { text } = useStream();
    renders(id);
    return <p data-stream={id}>{text}</p>;
  }
  await using screen = await render(
    <>
      <Stream id="plain" />
      <Profiler id="workspace" onRender={commits}>
        <workspaces.WindowWorkspace id="main" />
      </Profiler>
      <workspaces.Tabs>
        {({ id, visible }) => (
          <Activity mode={visible ? "visible" : "hidden"}>
            <Stream id={id} />
          </Activity>
        )}
      </workspaces.Tabs>
    </>,
  );
  const count = (id: string) => renders.mock.calls.filter(([name]) => name === id).length;
  // Hidden content is first drawn at idle priority, so let that finish.
  await vi.waitFor(() => expect(count("covered")).toBeGreaterThan(0));
  await new Promise((resolve) => setTimeout(resolve, 200));
  renders.mockClear();
  commits.mockClear();
  for (let index = 0; index < 40; index += 1)
    flushSync(() => useStream.setState(({ text }) => ({ text: `${text} word${index}` })));
  await new Promise((resolve) => setTimeout(resolve, 300));
  console.log(
    "RENDERS",
    JSON.stringify({
      plain: count("plain"),
      shown: count("shown"),
      covered: count("covered"),
      workspace: commits.mock.calls.length,
    }),
  );
  expect(count("plain")).toBe(40);
  expect(count("shown")).toBe(40);
  expect(count("covered")).toBe(0);
  expect(commits).not.toHaveBeenCalled();
  workspaces.handle("main").selectTab("covered");
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-stream=covered]")?.textContent).toContain(
      "word39",
    ),
  );
});

it.each(["auto", "none"] as const)("PROOF a drop on a frame is lost unless it ignores the pointer: %s", async (pointerEvents) => {
  const workspaces = createWorkspaceTabs({ main: ["draft", "left"], popout: ["page"] });
  await using stack = new AsyncDisposableStack();
  stack.defer(closeAllThreadPopouts);
  stack.use(await render(<><workspaces.WindowWorkspace id="main" /><ThreadPopoutHost /><workspaces.Tabs>{({ id }) =>
    id === "page" ? <iframe title="page" srcDoc="page" style={{ width: "100%", height: "100%", pointerEvents }} /> : id
  }</workspaces.Tabs></>));
  const view = await openPopout(workspaces.WindowWorkspace);
  const frame = await vi.waitUntil(() => view.document.querySelector("iframe"));
  await vi.waitFor(() => expect(frame.contentDocument?.body?.textContent).toBe("page"));
  await dragTab("draft", window, view);
  const moved = await vi.waitUntil(() => workspaces.tabIds("popout").includes("draft"), 500).catch(() => false);
  expect(moved).toBe(pointerEvents === "none");
});
