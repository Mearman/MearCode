import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import {
  decodeWorkspaceLayout,
  type WorkspaceSurface,
  workspaceTabId,
  workspaceTabList,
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
