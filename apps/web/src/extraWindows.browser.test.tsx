import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
// The route loads ChatView lazily, and its first transform is longer than a test's timeout.
import "~/components/ChatView";
import {
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
  threadWithHistory,
} from "../test/fakeEnvironment";
import { openApp } from "../test/openApp";
import { act } from "../test/render";
import { pagePoint } from "../test/workspaceTabs";
import { openChatInNewTab } from "./chatPanes";
import { readComposerDraftPrompt } from "./composerDraftStore";
import {
  canMoveTo,
  closeAllThreadPopouts,
  closeExtraWindow,
  isWholeWindow,
  type MovedTabs,
  moveTo,
  moveToNewWindow,
  restoreExtraWindows,
  windowOfMoved,
} from "./extraWindows";
import { type RightPanelSurface, useRightPanelStore } from "./rightPanelStore";
import { useThreadPopoutStore } from "./threadPopoutStore";
import { panesOf } from "./threadTabs";
import { mainWorkspaceWindowId, useWorkspaceLayoutStore } from "./workspaceLayoutStore";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the app runs against the fake server every test of the whole app uses
vi.mock("../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- only the desktop app has other windows, and a test page opens them as it does
vi.mock(import("./threadPopoutStore"), async (importOriginal) => ({
  ...(await importOriginal()),
  threadPopoutsSupported: true,
}));

const MAIN = mainWorkspaceWindowId();
const popouts = () => useThreadPopoutStore.getState().popouts;
const refOf = (id: ThreadId) => scopeThreadRef(ENVIRONMENT_ID, id);
const chat = (threadRef: ScopedThreadRef): MovedTabs => ({ kind: "chat", threadRef });
const viewOf = (windowId: string): Window =>
  popouts().find(({ key }) => key === windowId)?.window ?? window;
const pointAt = (element: Element) => {
  const view = element.ownerDocument.defaultView!;
  return { window: view === window ? null : view.name, ...pagePoint(element) };
};
const chatTab = (threadRef: ScopedThreadRef, windowId: string) =>
  viewOf(windowId).document.querySelector(
    `[data-chat-tab="chat:${threadRef.environmentId}:${threadRef.threadId}"]`,
  );
const paneIn = (windowId: string) =>
  viewOf(windowId).document.querySelector("[data-workspace-window] [data-tabset-id^=chat]")!;
/** What a chat is dragged by: its tab, or the grip of its pane where it is alone and has no tab. */
const handleOf = (threadRef: ScopedThreadRef, windowId: string) =>
  chatTab(threadRef, windowId) ??
  viewOf(windowId).document.querySelector("[data-chat-header] [data-pane-grip]")!;
const editorOf = (windowId: string) =>
  viewOf(windowId).document.querySelector<HTMLElement>('[data-testid="composer-editor"]')!;
const textIn = (windowId: string) => viewOf(windowId).document.body.textContent;

/** The app with two threads as tabs of one pane, the second one shown. */
async function openTwoChats() {
  await using stack = new AsyncDisposableStack();
  await page.viewport(1400, 900);
  const threads = ["one", "two", "three"].map((name) => threadWithHistory(`windows-${name}`, 40));
  const [one, two, three] = threads.map(({ id }) => refOf(id)) as [
    ScopedThreadRef,
    ScopedThreadRef,
    ScopedThreadRef,
  ];
  stack.use(installFakeEnvironment(threads));
  stack.use(await openApp(`/${ENVIRONMENT_ID}/${one.threadId}`));
  stack.defer(async () => {
    await act(() => closeAllThreadPopouts());
    useRightPanelStore.setState({ byThreadKey: {} });
  });
  await expect.element(page.getByText(`Answer 39 for ${one.threadId}.`)).toBeVisible();
  await act(() => openChatInNewTab(one));
  await act(() => openChatInNewTab(two));
  await expect.element(page.getByText(`Answer 39 for ${two.threadId}.`)).toBeVisible();
  const resources = stack.move();
  return { one, two, three, [Symbol.asyncDispose]: () => resources.disposeAsync() };
}

async function openWindowWith(moved: MovedTabs): Promise<string> {
  const before = popouts().length;
  await act(async () => expect(await moveToNewWindow(moved)).toBe(true));
  await vi.waitFor(() => expect(popouts()).toHaveLength(before + 1));
  return popouts().at(-1)!.key;
}

it("drags a chat from the main window to another, to a third and back, with all it holds", async () => {
  await using app = await openTwoChats();
  const { one, two, three } = app;
  await act(() => openChatInNewTab(three));
  const other = await openWindowWith(chat(one));
  const third = await openWindowWith(chat(two));
  await act(() => expect(moveTo(chat(two), other)).toBe(true));
  await vi.waitFor(() => expect(popouts().map(({ key }) => key)).toEqual([other]));
  expect(third).not.toBe(other);
  const last = await openWindowWith(chat(one));
  await vi.waitFor(() => expect(textIn(other)).toContain(`Answer 39 for ${two.threadId}.`));

  const editor = await vi.waitFor(() => {
    const found = editorOf(MAIN);
    expect(found).not.toBeNull();
    return found;
  });
  await userEvent.click(editor);
  await userEvent.keyboard("first second");
  const column = editor.closest("[data-chat-column]")!;
  const timeline = [...column.querySelectorAll<HTMLElement>("*")].find(
    (element) => element.scrollHeight - element.clientHeight > 500,
  )!;
  await act(() => void (timeline.scrollTop = 400));
  await vi.waitFor(() => expect(timeline.scrollTop).toBe(400));

  const drag = (from: string, to: string) =>
    commands.dragBetweenWindows(pointAt(handleOf(three, from)), pointAt(paneIn(to)));
  const expectIn = async (windowId: string) => {
    await vi.waitFor(() => expect(windowOfMoved(chat(three))).toBe(windowId));
    await vi.waitFor(() => expect(editor.ownerDocument).toBe(viewOf(windowId).document));
    expect(editor.isConnected).toBe(true);
    expect(timeline.isConnected).toBe(true);
    expect(editor.textContent).toBe("first second");
    expect(Math.round(timeline.scrollTop)).toBe(400);
    expect(editorOf(windowId)).toBe(editor);
    expect(viewOf(windowId).document.activeElement).toBe(editor);
  };
  // `one` and `two` have windows of their own, and the main one keeps the place of its last chat.
  await drag(MAIN, other);
  await expectIn(other);
  await drag(other, last);
  await expectIn(last);
  await drag(last, MAIN);
  await expectIn(MAIN);

  const isMac = /Mac/.test(navigator.platform);
  const undo = () =>
    act(() => {
      editor.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "z",
          code: "KeyZ",
          metaKey: isMac,
          ctrlKey: !isMac,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  expect(readComposerDraftPrompt(three)).toBe("first second");
  await undo();
  expect(editor.textContent).toBe("");
});

const SURFACES: ReadonlyArray<RightPanelSurface> = [
  { id: "diff", kind: "diff" },
  { id: "files", kind: "files" },
  { id: "file:src/index.ts", kind: "file", relativePath: "src/index.ts" },
  { id: "subagents", kind: "subagents" },
  { id: "pull-requests", kind: "pull-requests" },
] as ReadonlyArray<RightPanelSurface>;

it("moves each tab of a chat to a window without the chat, where it stays mounted", async () => {
  await using app = await openTwoChats();
  const { one, two } = app;
  const panel = useRightPanelStore.getState();
  const other = await openWindowWith(chat(one));
  for (const surface of SURFACES) {
    await act(() => {
      useRightPanelStore.setState((state) => ({
        byThreadKey: {
          ...state.byThreadKey,
          [`${two.environmentId}:${two.threadId}`]: {
            isOpen: true,
            surfaces: [surface],
            activeSurfaceId: surface.id,
          },
        },
      }));
      panel.activateSurface(two, surface.id);
    });
    const tabs: MovedTabs = { kind: "tabs", threadRef: two, surfaces: [surface] };
    const contentOf = (windowId: string) =>
      vi.waitFor(() => {
        const pane = panesOf(two).find(({ surfaces }) => surfaces.length > 0)!;
        expect(pane.windowId).toBe(windowId);
        const place = viewOf(windowId).document.querySelector(
          `[data-tab-pane="${pane.paneId}"] [data-tabs-place] [data-workspace-content="tab"]`,
        );
        expect(place, `${surface.kind} in ${windowId}`).not.toBeNull();
        return place;
      });
    const content = await contentOf(MAIN);
    await act(() => expect(moveTo(tabs, other)).toBe(true));
    expect(await contentOf(other)).toBe(content);
    const third = await openWindowWith(tabs);
    expect(await contentOf(third)).toBe(content);
    await act(() => expect(moveTo(tabs, MAIN)).toBe(true));
    expect(await contentOf(MAIN)).toBe(content);
    await vi.waitFor(() => expect(popouts().map(({ key }) => key)).toEqual([other]));
  }
});

it("keeps a tab in its window when its chat opens another thread, and returns it when that closes", async () => {
  await using app = await openTwoChats();
  const { one, two } = app;
  await act(() => useRightPanelStore.getState().open(two, "files"));
  const files =
    useRightPanelStore.getState().byThreadKey[`${two.environmentId}:${two.threadId}`]!.surfaces[0]!;
  const other = await openWindowWith({ kind: "tabs", threadRef: two, surfaces: [files] });
  const content = await vi.waitFor(() => {
    const found = viewOf(other).document.querySelector('[data-workspace-content="tab"]');
    expect(found).not.toBeNull();
    return found!;
  });
  expect(isWholeWindow({ kind: "tabs", threadRef: two, surfaces: [files] })).toBe(true);
  await act(() => openChatInNewTab(one));
  await expect.element(page.getByText(`Answer 39 for ${one.threadId}.`)).toBeVisible();
  expect(content.isConnected).toBe(true);
  expect(content.ownerDocument).toBe(viewOf(other).document);

  await act(() => openChatInNewTab(two));
  await act(() => closeExtraWindow(popouts()[0]!));
  await vi.waitFor(() => expect(popouts()).toEqual([]));
  expect(content.ownerDocument).toBe(document);
  expect(panesOf(two).find(({ surfaces }) => surfaces.length > 0)).toMatchObject({
    windowId: MAIN,
    paneId: "panel",
  });
});

it("returns the chats of a closed window behind the one the user is in", async () => {
  await using app = await openTwoChats();
  const { one, two } = app;
  const other = await openWindowWith(chat(one));
  await act(() => closeExtraWindow(popouts()[0]!));
  await vi.waitFor(() => expect(popouts()).toEqual([]));
  expect(chatTab(one, MAIN)).not.toBeNull();
  await expect.element(page.getByText(`Answer 39 for ${two.threadId}.`)).toBeVisible();
  expect(useWorkspaceLayoutStore.getState().windows[other]).toBeUndefined();
});

it("moves a whole pane, and opens the windows again that were open", async () => {
  await using app = await openTwoChats();
  const { one, two } = app;
  const paneId = paneIn(MAIN).getAttribute("data-tabset-id")!;
  const pane: MovedTabs = { kind: "pane", windowId: MAIN, paneId };
  const other = await openWindowWith(pane);
  await vi.waitFor(() => expect(chatTab(one, other)).not.toBeNull());
  expect(chatTab(two, other)).not.toBeNull();
  await vi.waitFor(() => expect(textIn(other)).toContain(`Answer 39 for ${two.threadId}.`));
  // The main window keeps the place of its last chat.
  expect(canMoveTo({ kind: "pane", windowId: other, paneId: "chat" }, MAIN)).toBe(true);

  // As the app ends and starts again.
  await act(() => closeAllThreadPopouts());
  expect(popouts()).toEqual([]);
  await act(() => restoreExtraWindows(() => import("./components/threadPopoutChat")));
  await vi.waitFor(() => expect(popouts().map(({ key }) => key)).toEqual([other]));
  await vi.waitFor(() => expect(textIn(other)).toContain(`Answer 39 for ${two.threadId}.`));
  expect(chatTab(one, other)).not.toBeNull();
});

it("ends the drag of a tab that leaves its window, whose own strip never hears of the drop", async () => {
  await using app = await openTwoChats();
  const { one, two } = app;
  const panel = useRightPanelStore.getState();
  await act(() => panel.open(two, "files"));
  await act(() => panel.open(two, "pull-requests"));
  const other = await openWindowWith(chat(one));
  const tabs = () => [
    ...document.querySelectorAll<HTMLElement>("[data-active-tab]:not([data-chat-tab])"),
  ];
  await vi.waitFor(() => expect(tabs()).toHaveLength(2));
  await commands.dragBetweenWindows(pointAt(tabs()[0]!), pointAt(paneIn(other)));
  await vi.waitFor(() =>
    expect(panesOf(two).some(({ windowId }) => windowId === other)).toBe(true),
  );
  await vi.waitFor(() => expect(tabs()).toHaveLength(1));
  expect(document.documentElement.hasAttribute("data-workspace-tab-drag")).toBe(false);
  // The tab that stayed sorts again, which it does not while its strip takes the last drag for its own.
  const stayed = tabs()[0]!;
  await userEvent.click(stayed);
  expect(stayed.style.transform).toBe("");
  expect(stayed.className).not.toMatch(/(^| )z-10( |$)/);
  await commands.dragBetweenWindows(pointAt(tabs()[0]!), pointAt(paneIn(other)));
  await vi.waitFor(() => expect(tabs()).toHaveLength(0));
});

it("moves a tab when the drag ends before its drop arrives, as on Windows", async () => {
  await using app = await openTwoChats();
  const { one, two } = app;
  const other = await openWindowWith(chat(one));
  const view = viewOf(other) as Window & typeof globalThis;
  const source = handleOf(two, MAIN);
  const start = source.getBoundingClientRect();
  const target = paneIn(other);
  const rect = target.getBoundingClientRect();
  const dataTransfer = new DataTransfer();
  // One that no drag made ignores its setter.
  Object.defineProperty(dataTransfer, "dropEffect", { value: "none", writable: true });
  const at = (x: number, y: number) => ({
    clientX: x,
    clientY: y,
    dataTransfer,
    bubbles: true,
    cancelable: true,
  });
  const over = at(rect.left + rect.width / 2, rect.top + rect.height / 2);
  await act(() => void source.dispatchEvent(new DragEvent("dragstart", at(start.left + 5, 5))));
  await act(() => void target.dispatchEvent(new view.DragEvent("dragover", over)));
  await act(() => void source.dispatchEvent(new DragEvent("dragend", at(0, 0))));
  await vi.waitFor(() => expect(windowOfMoved(chat(two))).toBe(other));
  const { layouts } = useWorkspaceLayoutStore.getState();
  await act(() => void target.dispatchEvent(new view.DragEvent("drop", over)));
  expect(useWorkspaceLayoutStore.getState().layouts).toBe(layouts);
  expect(popouts().map(({ key }) => key)).toEqual([other]);
});
