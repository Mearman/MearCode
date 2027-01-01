import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import {
  type ChatFocus,
  chatPaneAt,
  chatPanes,
  chatPanesFit,
  CLOSED_PANE,
  closeChatPane,
  cornerChatPanes,
  decodeWorkspaceLayout,
  keepChatPane,
  maximizeChatPane,
  maximizedPane,
  moveDivider,
  nextChatPane,
  type PaneEdge,
  resolveChatFocus,
  type ShownPage,
  showMobilePage,
  shownTabId,
  showPageInLayout,
  splitChatPane,
  stepChatPane,
  WORKSPACE_PANES,
  type WorkspaceLayout,
  type WorkspaceNode,
  type WorkspaceSurface,
  workspaceTabId,
  workspaceTabList,
  workspaceTabsets,
} from "./workspaceLayout.ts";

const thread = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};
const tab = (id: string, surface?: unknown) => ({ id, data: { ...thread, surface } });
const pane = (id: string, tabs: ReadonlyArray<unknown>, extra: object = {}) => ({
  type: "tabset",
  id,
  tabs,
  ...extra,
});
const decode = (root: unknown, extra: object = {}) =>
  Option.getOrThrow(decodeWorkspaceLayout({ version: 1, root, ...extra }));

describe("decodeWorkspaceLayout", () => {
  it("drops tabs this build cannot read, and closes the panes they leave empty", () => {
    const layout = decode({
      type: "split",
      id: "split",
      orientation: "horizontal",
      children: [
        pane("left", [tab("chat"), tab("later", { kind: "from-a-later-build" })], {
          size: 60,
          selectedId: "later",
        }),
        pane("middle", [{ id: "no data" }, "not a tab"], { size: 20 }),
        pane("right", [tab("diff", { kind: "diff" })], { size: 20 }),
      ],
    });
    expect(layout.root).toMatchObject({
      type: "split",
      children: [
        { id: "left", tabs: [{ id: "chat" }], selectedId: "chat", size: 75 },
        { id: "right", tabs: [{ id: "diff" }], size: 25 },
      ],
    });
  });

  it("keeps an empty window when no tab can be read", () => {
    expect(decode(pane("only", [{ id: "no data" }])).root).toMatchObject({ id: "only", tabs: [] });
  });

  it("refuses what is not a version 1 layout", () => {
    for (const value of [null, {}, { version: 2, root: pane("only", []) }, { version: 1 }]) {
      expect(Option.isNone(decodeWorkspaceLayout(value))).toBe(true);
    }
  });

  it("reads its own saved output back unchanged", () => {
    const layout = decode({
      type: "split",
      id: "split",
      orientation: "vertical",
      children: [pane("top", [tab("chat")]), pane("bottom", [tab("files", { kind: "files" })])],
    });
    const saved: unknown = JSON.parse(JSON.stringify(layout));
    expect(Option.getOrThrow(decodeWorkspaceLayout(saved))).toEqual(layout);
  });
});

describe("workspaceTabId", () => {
  const idOf = (surface?: WorkspaceSurface) => workspaceTabId({ ...thread, surface });

  it("gives a thread one tab, whether it is opened alone or beside another", () => {
    const other = ThreadId.make("other");
    expect(idOf({ kind: "thread", threadId: other })).toBe(
      workspaceTabId({ environmentId: thread.environmentId, threadId: other }),
    );
  });

  it("gives an issue one tab, whether or not it names the thread's own environment", () => {
    const issue = {
      kind: "issue",
      projectId: ProjectId.make("project"),
      tracker: "github",
      scope: "Owner/Repo",
      key: "1",
    } as const;
    expect(idOf({ ...issue, environmentId: thread.environmentId, scope: "owner/repo" })).toBe(
      idOf(issue),
    );
    expect(idOf({ ...issue, environmentId: EnvironmentId.make("elsewhere") })).not.toBe(
      idOf(issue),
    );
  });

  it("does not confuse names that contain its separator", () => {
    expect(idOf({ kind: "terminal", terminalId: "a:b" })).not.toBe(
      workspaceTabId({
        environmentId: thread.environmentId,
        threadId: ThreadId.make("thread:a"),
        surface: { kind: "terminal", terminalId: "b" },
      }),
    );
  });
});

describe("workspaceTabList", () => {
  const layout = decode(
    {
      type: "split",
      id: "outer",
      orientation: "horizontal",
      children: [
        pane("left", [tab("a"), tab("b")], { selectedId: "b" }),
        {
          type: "split",
          id: "inner",
          orientation: "vertical",
          children: [pane("top", [tab("c")]), pane("bottom", [tab("d")])],
        },
      ],
    },
    {
      maximizedTabsetId: "top",
      floating: [pane("note", [tab("e")], { x: 0, y: 0, width: 320, height: 240 })],
    },
  );

  it("lists every pane's tabs in reading order, floating ones last", () => {
    expect(workspaceTabList(layout).tabs.map(({ id }) => id)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("shows the focused tab, else the maximized pane's, else the first pane's", () => {
    expect(workspaceTabList(layout, "d").selectedId).toBe("d");
    expect(workspaceTabList(layout, "closed").selectedId).toBe("c");
    expect(workspaceTabList({ ...layout, maximizedTabsetId: undefined }).selectedId).toBe("b");
  });
});

describe("showPageInLayout", () => {
  const diff = { kind: "diff" } as const;
  const terminal = { kind: "terminal", terminalId: "one" } as const;
  const shown = (extra: Partial<ShownPage> = {}): ShownPage => ({
    thread,
    panel: { surfaces: [diff, terminal], selected: terminal, open: true },
    terminal: CLOSED_PANE,
    ...extra,
  });
  const reload = (layout: WorkspaceLayout) =>
    Option.getOrThrow(decodeWorkspaceLayout(JSON.parse(JSON.stringify(layout))));
  const panes = (layout: WorkspaceLayout) =>
    Object.fromEntries(
      workspaceTabsets(layout).map(({ id, tabs, selectedId, collapsed }) => [
        id,
        {
          kinds: tabs.map(({ data }) => data.surface?.kind ?? "chat"),
          selected: tabs.find((open) => open.id === selectedId)?.data.surface?.kind,
          ...(collapsed ? { collapsed } : {}),
        },
      ]),
    );
  /** The terminal tab in a pane of its own right of the panel, as the web Workspace leaves it. */
  const withTerminalMoved = (layout: WorkspaceLayout): WorkspaceLayout => {
    if (layout.root.type !== "split") throw new Error("The window has no panes");
    const panel = workspaceTabsets(layout).find(({ id }) => id === WORKSPACE_PANES.panel)!;
    const moved = panel.tabs.filter(({ data }) => data.surface?.kind === "terminal");
    return {
      ...layout,
      root: {
        ...layout.root,
        children: [
          ...layout.root.children.map((child) =>
            child.type === "tabset"
              ? { ...child, tabs: child.tabs.filter((open) => !moved.includes(open)) }
              : child,
          ),
          { type: "tabset", id: "split-off", tabs: moved, selectedId: moved[0]?.id },
        ],
      },
    };
  };

  it("puts the chat above the drawer, beside the panel", () => {
    const layout = showPageInLayout(undefined, shown());
    expect(layout.root).toMatchObject({
      orientation: "horizontal",
      children: [
        { orientation: "vertical", children: [{ id: "chat" }, { id: "terminal" }] },
        { id: "panel" },
      ],
    });
    expect(panes(layout)).toEqual({
      chat: { kinds: ["chat"], selected: undefined },
      terminal: { kinds: [], selected: undefined, collapsed: true },
      panel: { kinds: ["diff", "terminal"], selected: "terminal" },
    });
  });

  it("returns the same layout when nothing changed, also after a reload", () => {
    const layout = showPageInLayout(undefined, shown());
    expect(showPageInLayout(layout, shown())).toBe(layout);
    const saved = reload(layout);
    expect(showPageInLayout(saved, shown())).toBe(saved);
  });

  it("keeps the panes in place while they open, close and empty", () => {
    const ids = (layout: WorkspaceLayout) => workspaceTabsets(layout).map(({ id }) => id);
    const open = showPageInLayout(undefined, shown());
    const closed = showPageInLayout(open, shown({ panel: { ...shown().panel, open: false } }));
    expect(panes(closed)["panel"]).toEqual({
      kinds: ["diff", "terminal"],
      selected: "terminal",
      collapsed: true,
    });
    const empty = showPageInLayout(closed, shown({ panel: CLOSED_PANE }));
    expect(ids(closed)).toEqual(ids(open));
    expect(ids(empty)).toEqual(ids(open));
  });

  it("maximizes the panel only while it is open", () => {
    const maximized = { ...shown().panel, maximized: true };
    const layout = showPageInLayout(undefined, shown({ panel: maximized }));
    expect(layout.maximizedTabsetId).toBe("panel");
    expect(
      showPageInLayout(layout, shown({ panel: { ...maximized, open: false } })).maximizedTabsetId,
    ).toBeUndefined();
  });

  it("keeps a moved tab where it is, across a reload, until it closes", () => {
    const moved = reload(withTerminalMoved(showPageInLayout(undefined, shown())));
    const layout = showPageInLayout(moved, shown({ panel: { ...shown().panel, selected: diff } }));
    expect(panes(layout)).toMatchObject({
      panel: { kinds: ["diff"], selected: "diff" },
      "split-off": { kinds: ["terminal"], selected: "terminal" },
    });
    // The moved tab is the selected one of its pane, whatever the panel has selected.
    expect(panes(showPageInLayout(layout, shown()))).toMatchObject({
      panel: { selected: "diff" },
    });
    const closed = showPageInLayout(
      layout,
      shown({ panel: { surfaces: [diff], selected: diff, open: true } }),
    );
    expect(Object.keys(panes(closed))).toEqual(["chat", "terminal", "panel"]);
  });

  it("leaves no tab of the last thread behind", () => {
    const moved = withTerminalMoved(showPageInLayout(undefined, shown()));
    const other = ThreadId.make("other");
    const layout = showPageInLayout(moved, {
      ...shown({ thread: { ...thread, threadId: other } }),
      panel: { surfaces: [diff], selected: diff, open: true },
    });
    const tabs = workspaceTabsets(layout).flatMap((tabset) => tabset.tabs);
    expect(tabs.map(({ data }) => data.threadId)).toEqual([other, other]);
  });

  it("never lists one tab twice, which a Workspace refuses", () => {
    const layout = showPageInLayout(
      undefined,
      shown({
        panel: {
          surfaces: [diff, diff, { kind: "thread", threadId: thread.threadId }, terminal],
          selected: diff,
          open: true,
        },
        terminal: { surfaces: [terminal], selected: terminal, open: true },
      }),
    );
    expect(panes(layout)).toMatchObject({
      chat: { kinds: ["chat"] },
      panel: { kinds: ["diff", "terminal"] },
      terminal: { kinds: [] },
    });
  });

  it("starts again from a saved layout that lost a pane", () => {
    const layout = showPageInLayout(decode(pane("only", [tab("chat")])), shown());
    expect(Object.keys(panes(layout))).toEqual(["chat", "terminal", "panel"]);
  });
});

describe("chats in split panes", () => {
  const chat = (name: string) => ({ ...thread, threadId: ThreadId.make(name) });
  const page = (name: string, extra: Partial<ShownPage> = {}): ShownPage => ({
    thread: chat(name),
    panel: CLOSED_PANE,
    terminal: CLOSED_PANE,
    ...extra,
  });
  const nameOf = (tabs: ReadonlyArray<{ readonly data: { readonly threadId: string } }>) =>
    tabs[0]?.data.threadId ?? "empty";
  /** The chats as the user sees them: `a|b` beside each other, `a/b` stacked. */
  const shape = (layout: WorkspaceLayout): string => {
    const draw = (node: WorkspaceNode): string | undefined => {
      if (node.type === "tabset") return node.id.startsWith("chat") ? nameOf(node.tabs) : undefined;
      const children = node.children.flatMap((child) => draw(child) ?? []);
      return children.length < 2
        ? children[0]
        : `(${children.join(node.orientation === "horizontal" ? "|" : "/")})`;
    };
    return draw(layout.root)!;
  };
  const paneOf = (layout: WorkspaceLayout, name: string) =>
    chatPanes(layout).find(({ tab: shown }) => shown?.data.threadId === name)!.id;
  const split = (layout: WorkspaceLayout, target: string, edge: PaneEdge, name: string) =>
    splitChatPane(layout, paneOf(layout, target), edge, chat(name))!.layout;
  const alone = showPageInLayout(undefined, page("a"));
  const reload = (layout: WorkspaceLayout) =>
    Option.getOrThrow(decodeWorkspaceLayout(JSON.parse(JSON.stringify(layout))));
  const sizes = (layout: WorkspaceLayout) =>
    Object.fromEntries(workspaceTabsets(layout).map(({ tabs, ...rest }) => [nameOf(tabs), rest]));

  it("opens a chat at each edge of another", () => {
    expect(
      (["left", "right", "top", "bottom"] as const).map((edge) =>
        shape(split(alone, "a", edge, "b")),
      ),
    ).toEqual(["(b|a)", "(a|b)", "(b/a)", "(a/b)"]);
    const two = split(alone, "a", "right", "b");
    expect(shape(split(two, "b", "bottom", "c"))).toBe("(a|(b/c))");
    expect(shape(split(two, "a", "right", "c"))).toBe("(a|c|b)");
    expect(shape(split(split(alone, "a", "bottom", "b"), "a", "right", "c"))).toBe("((a|c)/b)");
  });

  it("gives chats side by side the same room until the user resizes one", () => {
    const two = split(alone, "a", "right", "b");
    const three = split(two, "b", "right", "c");
    const third = { size: expect.closeTo(100 / 3) };
    expect(sizes(three)).toMatchObject({ a: third, b: third, c: third });
    const resized = moveDivider(two, "split:2", 0, 0.7);
    expect(sizes(split(resized, "b", "right", "c"))).toMatchObject({
      a: { size: 70 },
      b: { size: expect.closeTo(15) },
      c: { size: expect.closeTo(15) },
    });
  });

  it("keeps the drawer under every chat and the panel beside them", () => {
    for (const edge of ["right", "bottom"] as const) {
      const ids = workspaceTabsets(split(alone, "a", edge, "b")).map(({ id }) => id);
      expect(ids).toEqual(["chat", "chat:2", "terminal", "panel"]);
    }
  });

  it("moves a chat that is open already instead of showing it twice", () => {
    const three = split(split(alone, "a", "right", "b"), "b", "right", "c");
    expect(shape(split(three, "a", "left", "c"))).toBe("(c|a|b)");
    expect(shape(split(three, "a", "bottom", "c"))).toBe("((a/c)|b)");
    // Where it is already, and on itself.
    expect(splitChatPane(three, paneOf(three, "b"), "right", chat("c"))).toBeUndefined();
    expect(splitChatPane(three, paneOf(three, "c"), "top", chat("c"))).toBeUndefined();
  });

  it("opens a thread in the focused pane, and keeps the other chats, also after a reload", () => {
    const two = split(alone, "a", "right", "b");
    const second = paneOf(two, "b");
    const opened = showPageInLayout(reload(two), page("c"), second);
    expect(shape(opened)).toBe("(a|c)");
    expect(paneOf(opened, "c")).toBe(second);
    expect(showPageInLayout(opened, page("c"), second)).toBe(opened);
    expect(shape(showPageInLayout(two, page("c")))).toBe("(c|b)");
    // One that is open is not opened again in the focused pane.
    expect(showPageInLayout(two, page("a"), second)).toBe(two);
  });

  it("shows the focused chat's panel and drawer", () => {
    const diff: ShownPage["panel"] = {
      surfaces: [{ kind: "diff" }],
      selected: { kind: "diff" },
      open: true,
    };
    const two = split(showPageInLayout(undefined, page("a", { panel: diff })), "a", "right", "b");
    const panelOf = (layout: WorkspaceLayout) =>
      workspaceTabsets(layout).find(({ id }) => id === WORKSPACE_PANES.panel)!;
    expect(panelOf(two)).toMatchObject({ tabs: [{ data: chat("a") }] });
    // The other chat's tabs wait behind it, for when the user goes back there.
    const other = panelOf(showPageInLayout(two, page("b")))!;
    expect(other.collapsed).toBe(true);
    expect(shownTabId(other, chat("b"))).toBeUndefined();
    expect(shownTabId(other, chat("a"))).toBe(other.tabs[0]?.id);
  });

  it("closes a pane, and the chat beside it takes its room", () => {
    const three = split(split(alone, "a", "right", "b"), "b", "bottom", "c");
    const closed = closeChatPane(three, paneOf(three, "a"))!;
    expect(shape(closed.layout)).toBe("(b/c)");
    expect(closed.nextPaneId).toBe(paneOf(three, "b"));
    const last = closeChatPane(closed.layout, paneOf(closed.layout, "c"))!;
    expect(shape(last.layout)).toBe("b");
    expect(closeChatPane(last.layout, last.nextPaneId)).toBeUndefined();
    // The first pane is gone, and the window works as before.
    const reopened = showPageInLayout(reload(last.layout), page("d"));
    expect(shape(split(reopened, "d", "right", "a"))).toBe("(d|a)");
    expect(shape(keepChatPane(three, paneOf(three, "c")))).toBe("c");
  });

  it("drops a pane whose chat a later build saved, also the first one", () => {
    const two = split(alone, "a", "right", "b");
    const saved = JSON.parse(JSON.stringify(two).replace('"threadId":"a"', '"threadId":7'));
    const layout = Option.getOrThrow(decodeWorkspaceLayout(saved));
    expect(shape(showPageInLayout(layout, page("b")))).toBe("b");
  });

  it("steps a pane past its neighbour, then along the whole edge, then no further", () => {
    const two = split(alone, "a", "right", "b");
    const step = (layout: WorkspaceLayout, name: string, edge: PaneEdge) => {
      const next = stepChatPane(layout, paneOf(layout, name), edge);
      return next && shape(next);
    };
    expect(step(two, "a", "right")).toBe("(b|a)");
    expect(step(two, "a", "left")).toBeUndefined();
    expect(step(two, "b", "bottom")).toBe("(a/b)");
    const nested = split(split(two, "b", "bottom", "c"), "a", "bottom", "d");
    expect(shape(nested)).toBe("((a/d)|(b/c))");
    expect(step(nested, "a", "top")).toBe("(a/(d|(b/c)))");
    expect(step(alone, "a", "right")).toBeUndefined();
  });

  it("finds the chat on each side, and the next one around the ends", () => {
    const layout = split(split(alone, "a", "right", "b"), "b", "bottom", "c");
    const at = (name: string, edge: PaneEdge) => chatPaneAt(layout, paneOf(layout, name), edge);
    expect(at("a", "right")).toBe(paneOf(layout, "b"));
    expect(at("c", "left")).toBe(paneOf(layout, "a"));
    expect(at("c", "top")).toBe(paneOf(layout, "b"));
    expect(at("a", "bottom")).toBeUndefined();
    expect(nextChatPane(layout, paneOf(layout, "c"), 1)?.id).toBe(paneOf(layout, "a"));
    expect(nextChatPane(layout, paneOf(layout, "a"), -1)?.id).toBe(paneOf(layout, "c"));
  });

  it("gives one chat all the room until it is split, and hands it to the chat the user goes to", () => {
    const two = split(alone, "a", "right", "b");
    const maximized = maximizeChatPane(two, paneOf(two, "a"));
    expect(maximizedPane(maximized)).toBe(paneOf(two, "a"));
    expect(maximizedPane(showPageInLayout(maximized, page("b")))).toBe(paneOf(two, "b"));
    expect(maximizedPane(split(maximized, "a", "right", "c"))).toBeUndefined();
    expect(maximizeChatPane(maximized, undefined)).toEqual(two);
    expect(maximizedPane(maximizeChatPane(alone, "chat"))).toBeUndefined();
  });

  it("resizes the chats that share a split, stacked ones without the drawer", () => {
    const two = split(alone, "a", "bottom", "b");
    const resized = moveDivider(two, "chat-column", 0, 0.6);
    expect(sizes(resized)).toMatchObject({ a: { size: 60 }, b: { size: 40 } });
    expect(chatPanesFit(resized, { width: 400, height: 650 })).toBe(true);
    expect(chatPanesFit(resized, { width: 400, height: 640 })).toBe(false);
  });

  it("names the chats in the upper corners", () => {
    const layout = split(split(alone, "a", "bottom", "b"), "a", "right", "c");
    expect(cornerChatPanes(layout)).toEqual({
      left: paneOf(layout, "a"),
      right: paneOf(layout, "c"),
    });
  });

  it("has room for one chat in a window of any size", () => {
    const narrow = { width: 320, height: 200 };
    expect(chatPanesFit(alone, narrow)).toBe(true);
    const two = split(alone, "a", "right", "b");
    expect(chatPanesFit(two, { width: 599, height: 800 })).toBe(false);
    expect(chatPanesFit(two, { width: 600, height: 800 })).toBe(true);
  });

  it("follows the window's link, except while the link still names the chat the user left", () => {
    const two = split(alone, "a", "right", "b");
    const [first, second] = [paneOf(two, "a"), paneOf(two, "b")];
    const resolve = (focus: ChatFocus | undefined, linked: string) => {
      const { paneId, thread: shown } = resolveChatFocus(two, focus, chat(linked));
      return [paneId, shown.threadId];
    };
    expect(resolve(undefined, "b")).toEqual([second, "b"]);
    expect(resolve({ paneId: first }, "b")).toEqual([second, "b"]);
    expect(resolve({ paneId: second, leaving: workspaceTabId(chat("a")) }, "a")).toEqual([
      second,
      "b",
    ]);
    // A link opened in the meantime wins, in the pane the user went to.
    expect(resolve({ paneId: second, leaving: workspaceTabId(chat("a")) }, "c")).toEqual([
      second,
      "c",
    ]);
    expect(resolveChatFocus(undefined, undefined, chat("a")).paneId).toBe("chat");
  });
});

describe("showMobilePage", () => {
  const panel = { surface: { kind: "files" }, openBeside: true, openOver: false } as const;

  it("draws an open panel beside the page where it has room, else over it when asked to", () => {
    const placeOf = (openBeside: boolean, openOver: boolean, panelHasRoom: boolean) =>
      showMobilePage({ thread, panel: { ...panel, openBeside, openOver }, panelHasRoom })
        .panelPlace;
    expect(placeOf(true, false, true)).toBe("column");
    expect(placeOf(false, true, true)).toBeUndefined();
    expect(placeOf(true, false, false)).toBeUndefined();
    expect(placeOf(false, true, false)).toBe("sheet");
    expect(
      showMobilePage({ thread, panel: undefined, panelHasRoom: true }).panelPlace,
    ).toBeUndefined();
  });

  it("has the thread and its panel's content as the tabs a phone switches between", () => {
    const { layout } = showMobilePage({ thread, panel, panelHasRoom: false });
    expect(workspaceTabList(layout).tabs.map(({ data }) => data.surface?.kind)).toEqual([
      undefined,
      "files",
    ]);
  });

  it("draws the panel of a page that is not a thread's, which has no tabs", () => {
    const shown = showMobilePage({ thread: undefined, panel, panelHasRoom: true });
    expect(shown.panelPlace).toBe("column");
    expect(workspaceTabList(shown.layout)).toEqual({ tabs: [], selectedId: undefined });
  });
});
