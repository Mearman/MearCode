import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import {
  CLOSED_PANE,
  decodeWorkspaceLayout,
  type ShownPage,
  showMobilePage,
  showPageInLayout,
  WORKSPACE_PANES,
  type WorkspaceLayout,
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
