import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type * as Context from "effect/Context";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
// The route loads ChatView lazily, and its first transform is longer than a test's timeout.
import "~/components/ChatView";
import {
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
} from "../test/fakeEnvironment";
import { openApp } from "../test/openApp";
import { act } from "../test/render";
import { pagePoint } from "../test/workspaceTabs";
import { openChatInNewTab } from "./chatPanes";
import { toastManager } from "./components/ui/toast";
import { readComposerDraftPrompt } from "./composerDraftStore";
import { requestConfirmDialog } from "./confirmDialog";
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
import { linkedThreadSurface } from "./linkedThreadSurface";
import { type RightPanelSurface, useRightPanelStore } from "./rightPanelStore";
import { markWorkingWindow, useThreadPopoutStore } from "./threadPopoutStore";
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
const panelOf = ({ environmentId, threadId }: ScopedThreadRef) =>
  useRightPanelStore.getState().byThreadKey[`${environmentId}:${threadId}`]!;
const textIn = (windowId: string) => viewOf(windowId).document.body.textContent;

/** The app with two threads as tabs of one pane, the second one shown. */
async function openTwoChats(turns = 1) {
  await using stack = new AsyncDisposableStack();
  await page.viewport(1400, 900);
  const threads = ["one", "two", "three"].map((name) =>
    threadWithHistory(`windows-${name}`, turns),
  );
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
  await expect.element(page.getByText(`Answer ${turns - 1} for ${one.threadId}.`)).toBeVisible();
  await act(() => openChatInNewTab(one));
  await act(() => openChatInNewTab(two));
  await expect.element(page.getByText(`Answer ${turns - 1} for ${two.threadId}.`)).toBeVisible();
  const resources = stack.move();
  // Also after a timeout, which does not end the test that would dispose of them.
  onTestFinished(() => resources.disposeAsync());
  return { one, two, three, [Symbol.asyncDispose]: () => resources.disposeAsync() };
}

async function openWindowWith(moved: MovedTabs): Promise<string> {
  const before = popouts().length;
  await act(async () => expect(await moveToNewWindow(moved)).toBe(true));
  await vi.waitFor(() => expect(popouts()).toHaveLength(before + 1));
  return popouts().at(-1)!.key;
}

it("returns the chats of a closed window behind the one the user is in", async () => {
  await using app = await openTwoChats();
  const { one, two } = app;
  const other = await openWindowWith(chat(one));
  await act(() => closeExtraWindow(popouts()[0]!));
  await vi.waitFor(() => expect(popouts()).toEqual([]));
  expect(chatTab(one, MAIN)).not.toBeNull();
  await expect.element(page.getByText(`Answer 0 for ${two.threadId}.`)).toBeVisible();
  expect(useWorkspaceLayoutStore.getState().windows[other]).toBeUndefined();
});

it("closes a window with its last tab, and shows the chats a window has left", async () => {
  await using app = await openTwoChats();
  const { one, two } = app;
  const other = await openWindowWith(chat(one));
  const third = await openWindowWith(chat(two));
  expect(third).not.toBe(other);
  await act(() => expect(moveTo(chat(two), other)).toBe(true));
  await vi.waitFor(() => expect(popouts().map(({ key }) => key)).toEqual([other]));
  await act(() => expect(moveTo(chat(one), MAIN)).toBe(true));
  await vi.waitFor(() => expect(textIn(other)).toContain(`Answer 0 for ${two.threadId}.`));
});

/** A chat in the main window that is scrolled, and what says that it is the same one elsewhere. */
async function scrolledChat(threadRef: ScopedThreadRef) {
  const editor = await vi.waitFor(() => {
    const found = editorOf(MAIN);
    expect(found).not.toBeNull();
    return found;
  });
  const column = editor.closest("[data-chat-column]")!;
  const timeline = [...column.querySelectorAll<HTMLElement>("*")].find(
    (element) => element.scrollHeight - element.clientHeight > 500,
  )!;
  await act(() => {
    // Without a gesture of the user the chat goes on following its end.
    timeline.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 }));
    timeline.scrollTop = 400;
  });
  await vi.waitFor(() => expect(timeline.scrollTop).toBe(400));
  return {
    editor,
    drag: (from: string, to: string) =>
      commands.dragBetweenWindows(pointAt(handleOf(threadRef, from)), pointAt(paneIn(to))),
    expectIn: async (windowId: string) => {
      await vi.waitFor(() => expect(windowOfMoved(chat(threadRef))).toBe(windowId));
      await vi.waitFor(() => expect(editor.ownerDocument).toBe(viewOf(windowId).document));
      expect(editor.isConnected).toBe(true);
      expect(timeline.isConnected).toBe(true);
      expect(Math.round(timeline.scrollTop)).toBe(400);
      expect(editorOf(windowId)).toBe(editor);
    },
  };
}
/** Enough turns for a chat to scroll. */
const SCROLLING = 20;

it("drags a chat to another window and back, with its draft, history, keyboard and scroll position", async () => {
  await using app = await openTwoChats(SCROLLING);
  const { one, two } = app;
  const other = await openWindowWith(chat(one));
  const { editor, drag, expectIn } = await scrolledChat(two);
  await userEvent.click(editor);
  await userEvent.keyboard("draft");
  for (const [from, to] of [
    [MAIN, other],
    [other, MAIN],
  ] as const) {
    await drag(from, to);
    await expectIn(to);
    expect(editor.textContent).toBe("draft");
    expect(viewOf(to).document.activeElement).toBe(editor);
  }

  const isMac = /Mac/.test(navigator.platform);
  expect(readComposerDraftPrompt(two)).toBe("draft");
  await act(() => {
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
  expect(editor.textContent).toBe("");
});

it("drags a chat from one extra window to another", async () => {
  await using app = await openTwoChats(SCROLLING);
  const { one, two, three } = app;
  const { drag, expectIn } = await scrolledChat(two);
  // It keeps a chat, since a window closes with its last one and would take the drag's mouse with it.
  const other = await openWindowWith(chat(one));
  await act(() => expect(moveTo(chat(two), other)).toBe(true));
  await expectIn(other);
  await act(() => openChatInNewTab(three));
  const last = await openWindowWith(chat(three));
  await drag(other, last);
  await expectIn(last);
  expect(windowOfMoved(chat(one))).toBe(other);
});

it("keeps the caret in a chat's draft when it moves, and when a tab opens beside it", async () => {
  await using app = await openTwoChats();
  const { one, two } = app;
  await act(() => useRightPanelStore.getState().open(one, "files"));
  const files: MovedTabs = { kind: "tabs", threadRef: one, surfaces: panelOf(one).surfaces };
  const editor = editorOf(MAIN);
  await userEvent.click(editor);
  await userEvent.keyboard("draft{ArrowLeft}{ArrowLeft}");
  const other = await openWindowWith(chat(two));
  for (const [moved, to] of [
    [files, other],
    [files, MAIN],
    [chat(two), MAIN],
  ] as const) {
    await act(() => expect(moveTo(moved, to)).toBe(true));
    await vi.waitFor(() => expect(windowOfMoved(moved)).toBe(to));
  }
  await vi.waitFor(() => expect(document.activeElement).toBe(editor));
  await userEvent.keyboard("x");
  await vi.waitFor(() => expect(editor.textContent).toBe("draxft"));
});

it("opens the menus, questions and toasts of a moved chat in the window it is in", async () => {
  await using app = await openTwoChats();
  const { one, two } = app;
  const other = await openWindowWith(chat(one));
  const expectIn = async (windowId: string) => {
    await act(() => markWorkingWindow(viewOf(windowId)));
    const { body } = viewOf(windowId).document;
    const bodies = [document.body, viewOf(other).document.body];
    const expectOnlyHere = (text: string) =>
      vi.waitFor(() =>
        expect(bodies.filter(({ textContent }) => textContent.includes(text))).toEqual([body]),
      );

    const column = editorOf(windowId).closest("[data-chat-column]")!;
    const trigger = column.querySelector<HTMLButtonElement>('button[aria-label="GPT-5.4"]')!;
    await act(() => trigger.click());
    const menu = await vi.waitFor(() => {
      const found = body.querySelector(`[id="${trigger.getAttribute("aria-controls")}"]`);
      expect(found).not.toBeNull();
      return found!;
    });
    await act(() => trigger.click());
    await vi.waitFor(() => expect(menu.isConnected).toBe(false));

    const question = `Delete it in ${windowId}?`;
    const answer = requestConfirmDialog(question);
    await expectOnlyHere(question);
    const cancel = [...body.querySelectorAll("button")].find(
      ({ textContent }) => textContent === "Cancel",
    )!;
    await act(() => cancel.click());
    await expect(answer).resolves.toBe(false);

    const title = `Copied in ${windowId}`;
    const toast = toastManager.add({ type: "success", title });
    await expectOnlyHere(title);
    await act(() => toastManager.close(toast));
  };
  await act(() => expect(moveTo(chat(two), other)).toBe(true));
  await vi.waitFor(() => expect(textIn(other)).toContain(`Answer 0 for ${two.threadId}.`));
  await expectIn(other);
  await act(() => expect(moveTo(chat(two), MAIN)).toBe(true));
  await vi.waitFor(() => expect(textIn(MAIN)).toContain(`Answer 0 for ${two.threadId}.`));
  await expectIn(MAIN);
});

/** One tab of each kind, but a terminal, which draws in its own place and has tests of its own. */
const surfacesOf = (beside: ThreadId) =>
  ({
    preview: { id: "browser:new", kind: "preview", resourceId: null },
    device: { id: "device", kind: "device" },
    diff: { id: "diff", kind: "diff" },
    files: { id: "files", kind: "files" },
    file: {
      id: "file:src/index.ts",
      kind: "file",
      relativePath: "src/index.ts",
      revealLine: null,
      revealRequestId: 0,
    },
    "pull-request": {
      id: "pull-request:one",
      kind: "pull-request",
      projectId: PROJECT_ID,
      repository: "octo/repository",
      number: 1,
    },
    "pull-requests": { id: "pull-requests", kind: "pull-requests" },
    subagents: { id: "subagents", kind: "subagents" },
    issue: {
      id: "issue:one",
      kind: "issue",
      projectId: PROJECT_ID,
      tracker: "github",
      scope: "octo/repository",
      key: "1",
    },
    thread: { id: `thread:${beside}`, kind: "thread", threadId: beside },
    "linked-thread": linkedThreadSurface({
      viaEnvironmentId: ENVIRONMENT_ID,
      environmentId: EnvironmentId.make("linked"),
      threadId: beside,
      label: "Linked",
      title: null,
    }),
    "workflow-run": {
      id: "workflow-run:one",
      kind: "workflow-run",
      environmentId: ENVIRONMENT_ID,
      runId: "one",
      title: "Run",
    },
  }) satisfies Record<Exclude<RightPanelSurface["kind"], "terminal">, RightPanelSurface>;

it.each([
  ["preview", "device"],
  ["diff", "files"],
  ["file", "pull-request"],
  ["pull-requests", "subagents"],
  ["issue", "thread"],
  ["linked-thread", "workflow-run"],
] satisfies ReadonlyArray<ReadonlyArray<keyof ReturnType<typeof surfacesOf>>>)(
  "moves tabs of the kinds %s and %s to windows without the chat, where they stay mounted",
  async (...kinds) => {
    await using app = await openTwoChats();
    const { one, two, three } = app;
    const panel = useRightPanelStore.getState();
    await act(() => panel.open(one, "diff"));
    const other = await openWindowWith(chat(one));
    const ofOne = panelOf(one).surfaces;
    const third = await openWindowWith({ kind: "tabs", threadRef: one, surfaces: ofOne });
    for (const kind of kinds) {
      const surface = surfacesOf(three.threadId)[kind];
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
      await act(() => expect(moveTo(tabs, third)).toBe(true));
      expect(await contentOf(third)).toBe(content);
      await act(() => expect(moveTo(tabs, MAIN)).toBe(true));
      expect(await contentOf(MAIN)).toBe(content);
    }
  },
);

it("keeps a tab in its window when its chat opens another thread, and returns it when that closes", async () => {
  await using app = await openTwoChats();
  const { one, two } = app;
  await act(() => useRightPanelStore.getState().open(two, "files"));
  const files = panelOf(two).surfaces[0]!;
  const other = await openWindowWith({ kind: "tabs", threadRef: two, surfaces: [files] });
  const content = await vi.waitFor(() => {
    const found = viewOf(other).document.querySelector('[data-workspace-content="tab"]');
    expect(found).not.toBeNull();
    return found!;
  });
  expect(isWholeWindow({ kind: "tabs", threadRef: two, surfaces: [files] })).toBe(true);
  await act(() => openChatInNewTab(one));
  await expect.element(page.getByText(`Answer 0 for ${one.threadId}.`)).toBeVisible();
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

it("moves a whole pane, and opens the windows again that were open", async () => {
  await using app = await openTwoChats();
  const { one, two } = app;
  const paneId = paneIn(MAIN).getAttribute("data-tabset-id")!;
  const pane: MovedTabs = { kind: "pane", windowId: MAIN, paneId };
  const other = await openWindowWith(pane);
  await vi.waitFor(() => expect(chatTab(one, other)).not.toBeNull());
  expect(chatTab(two, other)).not.toBeNull();
  await vi.waitFor(() => expect(textIn(other)).toContain(`Answer 0 for ${two.threadId}.`));
  // The main window keeps the place of its last chat.
  expect(canMoveTo({ kind: "pane", windowId: other, paneId: "chat" }, MAIN)).toBe(true);

  // As the app ends and starts again.
  await act(() => closeAllThreadPopouts());
  expect(popouts()).toEqual([]);
  await act(() => restoreExtraWindows(() => import("./components/threadPopoutChat")));
  await vi.waitFor(() => expect(popouts().map(({ key }) => key)).toEqual([other]));
  await vi.waitFor(() => expect(textIn(other)).toContain(`Answer 0 for ${two.threadId}.`));
  expect(chatTab(one, other)).not.toBeNull();
});

it("drags a whole pane to a window with another pane, and back to the place the main one keeps", async () => {
  await using app = await openTwoChats();
  const { one, two, three } = app;
  await act(() => useRightPanelStore.getState().open(three, "files"));
  const files: MovedTabs = { kind: "tabs", threadRef: three, surfaces: panelOf(three).surfaces };
  // Not of a chat in the pane, which would take them along and the window with them.
  const other = await openWindowWith(files);
  const gripOf = (windowId: string) =>
    viewOf(windowId)
      .document.querySelector("[data-chat-tab]")!
      .closest("[data-tabset-id]")!
      .querySelector("[data-pane-grip]")!;
  const filesPane = () =>
    viewOf(other).document.querySelector("[data-workspace-window] [data-tabset-id^=tabs]")!;
  for (const [from, to, target] of [
    [MAIN, other, filesPane],
    [other, MAIN, () => paneIn(MAIN)],
  ] as const) {
    await commands.dragBetweenWindows(pointAt(gripOf(from)), pointAt(target()));
    await vi.waitFor(() => expect(windowOfMoved(chat(one))).toBe(to));
    expect(windowOfMoved(chat(two))).toBe(to);
    await vi.waitFor(() => expect(chatTab(two, to)).not.toBeNull());
  }
  expect(windowOfMoved(files)).toBe(other);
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

it("takes a tab of another thread in a window with no room beside its chat", async () => {
  await using app = await openTwoChats();
  const { one, two } = app;
  await act(() => useRightPanelStore.getState().open(two, "files"));
  const other = await openWindowWith(chat(one));
  const view = viewOf(other);
  await act(() => commands.resizeWindow(view.name, 450, 420));
  const files = panelOf(two).surfaces[0]!;
  const tabs: MovedTabs = { kind: "tabs", threadRef: two, surfaces: [files] };
  await act(() => expect(moveTo(tabs, other)).toBe(true));
  const button = (name: string) =>
    [...view.document.querySelectorAll<HTMLElement>(`button[aria-label="${name}"]`)].find((found) =>
      found.checkVisibility(),
    );
  const content = () =>
    view.document.querySelector<HTMLElement>('[data-tab-pane^="tabs"]')?.offsetWidth;
  await vi.waitFor(() => expect(content()).toBe(view.innerWidth));
  await act(() => button("Show all panes")!.click());
  await vi.waitFor(() => expect(content()).toBeLessThan(view.innerWidth));
  expect(textIn(other)).toContain(`Answer 0 for ${one.threadId}.`);
  await act(() => expect(moveTo(tabs, MAIN)).toBe(true));
  await vi.waitFor(() =>
    expect(panesOf(two).some(({ windowId }) => windowId === other)).toBe(false),
  );
});
