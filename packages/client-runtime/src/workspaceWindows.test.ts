import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  chatPaneOf,
  CLOSED_PANE,
  maximizeChatPane,
  maximizedPane,
  resolveWindowFocus,
  showPageInLayout,
  type ShownPage,
  splitChatPane,
  type WorkspaceLayout,
  type WorkspaceNode,
  type WorkspaceSurface,
  type WorkspaceThread,
  workspaceTabId,
  workspaceTabsets,
} from "./workspaceLayout.ts";
import { collapseTabPanes, paneTakesTabsOf, splitTabs, stepTabs } from "./workspaceTabs.ts";
import {
  EMPTY_WINDOW_LAYOUT,
  giveChat,
  giveRestOfGroup,
  giveTabs,
  guestTabIds,
  guestThreads,
  isEmptyWindow,
  paneGroup,
  returnChats,
  takeChat,
  takeTabs,
} from "./workspaceWindows.ts";

const thread = (name: string): WorkspaceThread => ({
  environmentId: EnvironmentId.make("env"),
  threadId: ThreadId.make(name),
});
const SURFACES: Record<string, WorkspaceSurface> = {
  diff: { kind: "diff" },
  files: { kind: "files" },
  one: { kind: "terminal", terminalId: "one" },
};
const surfaces = (names: string) => (names === "" ? [] : names.split(" ").map((n) => SURFACES[n]!));
const tabId = (name: string, owner = "a") =>
  workspaceTabId({ ...thread(owner), surface: SURFACES[name]! });
const page = (name: string, inPanel: string): ShownPage => ({
  thread: thread(name),
  panel: { surfaces: surfaces(inPanel), selected: surfaces(inPanel).at(-1), open: inPanel !== "" },
  terminal: CLOSED_PANE,
});
const NO_CHAT: ShownPage = { thread: undefined, panel: CLOSED_PANE, terminal: CLOSED_PANE };

/** `a|a.diff > a.files`: the panes of the chats, then what the panel has. `*` is the shown tab. */
const draw = (layout: WorkspaceLayout): string => {
  const nameOf = (id: string) => {
    const [kind, , owner, rest] = id.split(":");
    return kind === "chat" ? owner! : `${owner}.${rest ?? kind}`;
  };
  const tabs = (node: Extract<WorkspaceNode, { type: "tabset" }>) =>
    node.tabs
      .map(({ id }) => `${nameOf(id)}${id === node.selectedId && node.tabs.length > 1 ? "*" : ""}`)
      .join("+");
  const visit = (node: WorkspaceNode): string =>
    node.type === "tabset"
      ? node.id === "panel" || node.id === "terminal"
        ? ""
        : tabs(node) || "-"
      : node.children
          .map(visit)
          .filter((drawn) => drawn !== "")
          .join(node.orientation === "horizontal" ? "|" : "/");
  const panel = workspaceTabsets(layout).find(({ id }) => id === "panel");
  const inPanel = panel && "x" in panel ? "" : panel ? tabs(panel) : "";
  return `${visit(layout.root)}${inPanel === "" ? "" : ` > ${inPanel}`}`;
};

const A = showPageInLayout(undefined, page("a", "diff files"));
const B = showPageInLayout(undefined, page("b", ""));
const taken = (layout: WorkspaceLayout, ...names: string[]) =>
  takeTabs(
    layout,
    names.map((name) => tabId(name)),
  )!;

describe("tabs without their chat", () => {
  it("go to a window of their own, and stay there when it is drawn", () => {
    const { layout, tabs } = taken(A, "diff");
    expect(draw(layout)).toBe("a > a.files");
    const other = giveTabs(EMPTY_WINDOW_LAYOUT, tabs)!;
    expect(draw(other)).toBe("a.diff");
    expect(guestThreads(other)).toEqual([thread("a")]);
    expect(guestTabIds(other, thread("a"))).toEqual([tabId("diff")]);
    expect(resolveWindowFocus(other, undefined)).toBeUndefined();
    const draws = (layout: WorkspaceLayout) =>
      showPageInLayout(layout, NO_CHAT, undefined, [], [page("a", "diff")]);
    expect(draw(draws(other))).toBe("a.diff");
    expect(draws(draws(other))).toEqual(draws(other));
  });

  it("close with their thread's tab, and the window is empty then", () => {
    const other = giveTabs(EMPTY_WINDOW_LAYOUT, taken(A, "diff").tabs)!;
    const closed = showPageInLayout(other, NO_CHAT, undefined, [], [page("a", "")]);
    expect(isEmptyWindow(closed)).toBe(true);
    expect(isEmptyWindow(other)).toBe(false);
  });

  it("go beside another chat, and out of its panel", () => {
    const { tabs } = taken(A, "diff", "files");
    expect(giveTabs(B, tabs, { paneId: "panel" })).toBeUndefined();
    expect(giveTabs(B, tabs, { paneId: "chat" })).toBeUndefined();
    expect(draw(giveTabs(B, tabs, { paneId: "chat", edge: "left" })!)).toBe("a.diff*+a.files|b");
    const beside = giveTabs(B, tabs)!;
    expect(draw(beside)).toBe("b|a.diff*+a.files");
    const drawn = showPageInLayout(
      beside,
      page("b", "diff"),
      "chat",
      [],
      [page("a", "files diff")],
    );
    expect(draw(drawn)).toBe("b|a.diff*+a.files > b.diff");
    // The panel would not show them in a small window.
    expect(draw(collapseTabPanes(drawn))).toBe("b|a.diff*+a.files > b.diff");
  });

  it("go back to where their chat is, beside its other tabs", () => {
    const { layout, tabs } = taken(A, "diff");
    expect(draw(giveTabs(layout, tabs)!)).toBe("a > a.files+a.diff*");
    expect(draw(giveTabs(layout, tabs, { paneId: "panel", index: 0 })!)).toBe(
      "a > a.diff*+a.files",
    );
    expect(draw(giveTabs(layout, tabs, { paneId: "chat", edge: "bottom" })!)).toBe(
      "a/a.diff > a.files",
    );
    expect(giveTabs(A, tabs)).toBeUndefined();
  });

  it("move among the panes of a window without their chat", () => {
    const other = giveTabs(EMPTY_WINDOW_LAYOUT, taken(A, "diff", "files").tabs)!;
    const pane = workspaceTabsets(other).find(({ tabs }) => tabs.length > 0)!.id;
    const split = splitTabs(other, [tabId("files")], pane, "right")!;
    expect(draw(split)).toBe("a.diff|a.files");
    expect(draw(stepTabs(other, [tabId("files")], "right")!)).toBe("a.diff|a.files");
    expect(paneTakesTabsOf(other, "panel", thread("a"))).toBe(false);
    const files = workspaceTabsets(split).find(({ tabs }) => tabs[0]?.id === tabId("files"))!.id;
    const maximized = maximizeChatPane(split, files);
    const drawn = showPageInLayout(maximized, NO_CHAT, undefined, [], [page("a", "diff files")]);
    expect(maximizedPane(drawn)).toBe(files);
  });

  it("leave room for a chat that opens in their window", () => {
    const other = giveTabs(EMPTY_WINDOW_LAYOUT, taken(A, "diff").tabs)!;
    const opened = showPageInLayout(other, page("b", ""), undefined, [], [page("a", "diff")]);
    expect(draw(opened)).toBe("b|a.diff");
    expect(draw(giveChat(other, thread("b"))!)).toBe("b|a.diff");
    // Its own chat makes them its own tabs again.
    const own = giveChat(other, thread("a"))!;
    expect(guestThreads(own)).toEqual([]);
    expect(draw(showPageInLayout(own, page("a", "diff"), "chat"))).toBe("a|a.diff");
  });
});

describe("chats", () => {
  const split = splitChatPane(A, "chat", "right", thread("b"))!.layout;

  it("leave a window with their tabs, also the last one", () => {
    expect(draw(takeChat(split, thread("b"))!.layout)).toBe("a > a.diff+a.files*");
    const { layout, nextPaneId } = takeChat(A, thread("a"))!;
    expect(isEmptyWindow(layout)).toBe(true);
    expect(nextPaneId).toBeUndefined();
    expect(draw(giveChat(layout, thread("b"))!)).toBe("b");
    expect(takeChat(A, thread("b"))).toBeUndefined();
  });

  it("leave the tabs of other threads behind", () => {
    const guests = giveTabs(B, taken(A, "diff").tabs)!;
    const { layout } = takeChat(guests, thread("b"))!;
    expect(draw(layout)).toBe("a.diff");
  });

  it("open at a place of the other window", () => {
    expect(draw(giveChat(B, thread("a"))!)).toBe("b+a*");
    expect(draw(giveChat(B, thread("a"), { paneId: "chat", index: 0 })!)).toBe("a*+b");
    expect(draw(giveChat(B, thread("a"), { paneId: "chat", edge: "top" })!)).toBe("a/b");
    expect(giveChat(B, thread("b"))).toBeUndefined();
  });

  it("move as one group with the chat that their pane showed", () => {
    const pane = giveChat(giveChat(A, thread("b"))!, thread("c"))!;
    const group = paneGroup(showPageInLayout(pane, page("b", "")), "chat")!;
    if (group.kind !== "chats") throw new Error("not a group of chats");
    expect(group.chats).toEqual([thread("a"), thread("b"), thread("c")]);
    const first = giveChat(EMPTY_WINDOW_LAYOUT, group.shown)!;
    const paneId = chatPaneOf(first, group.shown)!.id;
    expect(draw(giveRestOfGroup(first, group, paneId))).toBe("a+b*+c");
  });

  it("come back behind the chat that the user is in", () => {
    expect(draw(returnChats(B, [thread("a"), thread("c")]))).toBe("b*+c+a");
    expect(draw(returnChats(EMPTY_WINDOW_LAYOUT, [thread("a"), thread("c")]))).toBe("a*+c");
  });
});

it("moves the tabs that one chat has in the panel as a group", () => {
  expect(paneGroup(A, "panel", thread("a"))).toEqual({
    kind: "tabs",
    thread: thread("a"),
    tabIds: [tabId("diff"), tabId("files")],
    selectedId: tabId("files"),
  });
  expect(paneGroup(A, "panel", thread("b"))).toBeUndefined();
});
