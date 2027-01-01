import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import {
  chatPaneOf,
  closeChatPane,
  decodeWorkspaceLayout,
  maximizeChatPane,
  maximizedPane,
  type PaneEdge,
  showPageInLayout,
  type ShownPage,
  splitChatPane,
  stepChatPane,
  threadArrangement,
  WORKSPACE_PANES,
  type WorkspaceLayout,
  type WorkspaceNode,
  type WorkspaceSurface,
  workspaceTabId,
  workspaceTabsets,
} from "./workspaceLayout.ts";
import {
  collapseTabPanes,
  paneOfTab,
  placeTabAt,
  placeTabs,
  selectTab,
  splitTabs,
  stepTabInPane,
  stepTabs,
  tabPanes,
  tabPlace,
} from "./workspaceTabs.ts";

const { panel, terminal, chat: chatPane } = WORKSPACE_PANES;
const thread = (name: string) => ({
  environmentId: EnvironmentId.make("env"),
  threadId: ThreadId.make(name),
});
const SURFACES: Record<string, WorkspaceSurface> = {
  diff: { kind: "diff" },
  files: { kind: "files" },
  agents: { kind: "subagents" },
  one: { kind: "terminal", terminalId: "one" },
  two: { kind: "terminal", terminalId: "two" },
};
const surfaces = (names: string) => (names === "" ? [] : names.split(" ").map((n) => SURFACES[n]!));
const tab = (name: string, owner = "a") =>
  workspaceTabId({ ...thread(owner), surface: SURFACES[name]! });
/** A thread with these tabs open. The last of each place is the one used last, as opening makes it. */
const page = (name: string, inPanel: string, inDrawer = "", extra: Partial<ShownPage> = {}) => ({
  thread: thread(name),
  panel: { surfaces: surfaces(inPanel), selected: surfaces(inPanel).at(-1), open: inPanel !== "" },
  terminal: {
    surfaces: surfaces(inDrawer),
    selected: surfaces(inDrawer).at(-1),
    open: inDrawer !== "",
  },
  ...extra,
});
const A = page("a", "diff files agents", "one two");

/** `a+diff|(files/b)`: panes beside each other, and stacked ones, `+` between tabs, `*` the shown one. */
const draw = (layout: WorkspaceLayout): string => {
  const nameOf = (id: string) => {
    const [kind, , owner, terminalId] = id.split(":");
    const name =
      kind === "chat" ? owner! : (terminalId ?? (kind === "subagents" ? "agents" : kind));
    return owner === "a" || kind === "chat" ? name : `${owner}.${name}`;
  };
  const visit = (node: WorkspaceNode): string =>
    node.type === "tabset"
      ? node.tabs
          .map(
            ({ id }) => `${nameOf(id)}${id === node.selectedId && node.tabs.length > 1 ? "*" : ""}`,
          )
          .join("+") || "-"
      : `(${node.children.map(visit).join(node.orientation === "horizontal" ? "|" : "/")})`;
  return visit(layout.root);
};
const reload = (layout: WorkspaceLayout) =>
  Option.getOrThrow(decodeWorkspaceLayout(JSON.parse(JSON.stringify(layout))));
const start = showPageInLayout(undefined, A);
const pane = (layout: WorkspaceLayout, name: string, owner = "a") =>
  paneOfTab(layout, tab(name, owner))!;

describe("moving tabs", () => {
  it("starts with the panel's tabs beside the chat and the drawer's below it", () => {
    expect(draw(start)).toBe("((a/one+two*)|diff+files+agents*)");
  });

  it("splits a tab off at any edge of the chat, and it stays there as the thread's tabs change", () => {
    const at = (edge: PaneEdge) => draw(splitTabs(start, [tab("diff")], chatPane, edge)!);
    expect(at("left")).toBe("(((diff|a)/one+two*)|files+agents*)");
    expect(at("right")).toBe("(((a|diff)/one+two*)|files+agents*)");
    expect(at("top")).toBe("((diff/a/one+two*)|files+agents*)");
    expect(at("bottom")).toBe("((a/diff/one+two*)|files+agents*)");
    const moved = reload(splitTabs(start, [tab("diff")], chatPane, "right")!);
    expect(showPageInLayout(moved, A)).toBe(moved);
    expect(draw(showPageInLayout(moved, page("a", "files", "one")))).toBe("((a/one)|files)");
  });

  it("puts any tab in any pane of its chat, and a pane closes with its last tab", () => {
    const beside = splitTabs(start, [tab("one")], chatPane, "right")!;
    const joined = placeTabs(beside, [tab("files")], pane(beside, "one"), 0)!;
    expect(draw(joined)).toBe("(((a|files*+one)/two)|diff+agents*)");
    const inDrawer = placeTabs(joined, [tab("files"), tab("one")], terminal)!;
    expect(draw(inDrawer)).toBe("((a/two+files*+one)|diff+agents*)");
    const withChat = placeTabs(inDrawer, [tab("diff")], chatPane)!;
    expect(draw(withChat)).toBe("((a+diff*/two+files*+one)|agents)");
    expect(draw(showPageInLayout(withChat, A))).toBe(draw(withChat));
    expect(draw(selectTab(withChat, workspaceTabId(thread("a")))!)).toBe(
      "((a*+diff/two+files*+one)|agents)",
    );
  });

  it("says when nothing would change, and refuses another chat's panes", () => {
    const both = splitChatPane(start, chatPane, "right", thread("b"))!.layout;
    const shown = showPageInLayout(both, A, chatPane, [page("b", "")]);
    expect(placeTabs(shown, [tab("diff")], "chat:2")).toBeUndefined();
    expect(placeTabs(shown, [tab("diff")], panel)).toBeUndefined();
    const moved = splitTabs(shown, [tab("diff")], "chat:2", "right")!;
    expect(draw(moved)).toBe("(((a|b|diff)/one+two*)|files+agents*)");
    expect(splitTabs(moved, [tab("diff")], "chat:2", "right")).toBeUndefined();
    expect(splitTabs(moved, [tab("diff")], pane(moved, "diff"), "top")).toBeUndefined();
  });

  it("steps a tab through the panes with the arrows, from the panel to the far side and back", () => {
    let layout = start;
    const seen = (["left", "left", "left", "right", "right", "bottom", "top"] as const).map(
      (edge) => {
        layout = stepTabs(layout, [tab("diff")], edge) ?? layout;
        return draw(layout);
      },
    );
    expect(seen).toEqual([
      "(((a|diff)/one+two*)|files+agents*)",
      "(((diff|a)/one+two*)|files+agents*)",
      "(((diff|a)/one+two*)|files+agents*)",
      "(((a|diff)/one+two*)|files+agents*)",
      "((a/one+two*)|files+agents+diff*)",
      "((a/one+two*)|files+agents+diff*)",
      "((a/one+two*)|files+agents+diff*)",
    ]);
    const up = stepTabs(start, [tab("two")], "top")!;
    expect(draw(up)).toBe("((a/two/one)|diff+files+agents*)");
    expect(draw(stepTabs(up, [tab("two")], "bottom")!)).toBe("((a/one+two*)|diff+files+agents*)");
  });

  it("reorders tabs within a pane, and keeps showing the same one", () => {
    const moved = stepTabInPane(start, tab("diff"), 1)!;
    expect(draw(moved)).toBe("((a/one+two*)|files+diff+agents*)");
    expect(stepTabInPane(start, tab("diff"), -1)).toBeUndefined();
    expect(stepTabInPane(start, tab("agents"), 1)).toBeUndefined();
  });

  it("keeps every tab, once, and a whole window through any run of moves", () => {
    const both = splitChatPane(start, chatPane, "right", thread("b"))!.layout;
    const pages = [A, page("b", "diff files", "one")] as const;
    let layout = showPageInLayout(both, pages[0], chatPane, [pages[1]]);
    const idsOf = (of: WorkspaceLayout) =>
      workspaceTabsets(of)
        .flatMap(({ tabs }) => tabs.map(({ id }) => id))
        .toSorted();
    const ids = idsOf(layout);
    const movable = ids.filter((id) => !id.startsWith("chat"));
    const edges = ["left", "right", "top", "bottom"] as const;
    // A fixed walk, so that a failure repeats.
    let seed = 7;
    const pick = <Item>(items: ReadonlyArray<Item>): Item => {
      seed = (seed * 48271) % 2147483647;
      return items[seed % items.length]!;
    };
    for (let move = 0; move < 600; move++) {
      const id = pick(movable);
      const target = pick(workspaceTabsets(layout)).id;
      const next = pick([
        () => splitTabs(layout, [id], target, pick(edges)),
        () => placeTabs(layout, [id], target, pick([undefined, 0, 1])),
        () => stepTabs(layout, [id], pick(edges)),
        () => stepChatPane(layout, chatPaneOf(layout, thread(pick(["a", "b"])))!.id, pick(edges)),
      ])();
      if (next === undefined) continue;
      expect(idsOf(next)).toEqual(ids);
      const [focused, other] = pick([pages, [pages[1], pages[0]] as const]);
      layout = showPageInLayout(next, focused, undefined, [other]);
      expect(draw(showPageInLayout(reload(layout), focused, undefined, [other]))).toBe(
        draw(layout),
      );
      expect(idsOf(layout)).toEqual(ids);
      const owners = tabPanes(layout).map(
        ({ tabs }) => new Set(tabs.map(({ data }) => data.threadId)).size,
      );
      expect(owners.every((count) => count === 1)).toBe(true);
    }
  });
});

describe("what a pane shows", () => {
  it("follows the tab used last, except in a pane where the user mixed tabs of both places", () => {
    const moved = splitTabs(start, [tab("diff")], chatPane, "right")!;
    const used = (name: string, layout = moved, opens = A) =>
      draw(
        showPageInLayout(layout, {
          ...opens,
          panel: { ...opens.panel, selected: SURFACES[name]! },
        }),
      );
    expect(used("files")).toBe("(((a|diff)/one+two*)|files*+agents)");
    expect(used("diff")).toBe("(((a|diff)/one+two*)|files+agents*)");
    const mixed = placeTabs(moved, [tab("diff")], terminal)!;
    expect(draw(mixed)).toBe("((a/one+two+diff*)|files+agents*)");
    expect(used("diff", selectTab(mixed, tab("one"))!)).toBe("((a/one*+two+diff)|files+agents*)");
  });

  it("gives a closed tab's place to the one after it, and a previewed file's to the next file", () => {
    const file = (relativePath: string) =>
      ({ kind: "file", relativePath, tabMode: "preview" }) as const;
    const withFile = (path: string): ShownPage => ({
      ...page("a", "diff"),
      panel: { surfaces: [SURFACES["diff"]!, file(path)], selected: file(path), open: true },
    });
    const first = showPageInLayout(undefined, withFile("a.ts"));
    const fileId = (path: string) => workspaceTabId({ ...thread("a"), surface: file(path) });
    const moved = splitTabs(first, [fileId("a.ts")], chatPane, "right")!;
    const next = showPageInLayout(moved, withFile("b.ts"));
    expect(paneOfTab(next, fileId("b.ts"))).toBe(paneOfTab(moved, fileId("a.ts")));
  });

  it("opens new tabs in the panel and the drawer, and one put between others beside them", () => {
    const moved = splitTabs(
      showPageInLayout(undefined, page("a", "diff files", "one")),
      [tab("diff")],
      chatPane,
      "right",
    )!;
    expect(draw(showPageInLayout(moved, page("a", "diff files agents", "one two")))).toBe(
      "(((a|diff)/one+two*)|files+agents*)",
    );
    expect(draw(showPageInLayout(moved, page("a", "diff agents files", "one")))).toBe(
      "(((a|diff*+agents)/one)|files)",
    );
  });
});

describe("a chat's tabs as it comes and goes", () => {
  const moved = placeTabs(
    splitTabs(start, [tab("diff")], chatPane, "bottom")!,
    [tab("agents")],
    terminal,
  )!;

  it("remembers only tabs that are not where they open by themselves", () => {
    expect(threadArrangement(start, A)).toBeUndefined();
    expect(draw(threadArrangement(moved, A)!)).toBe("((a/diff/one+two+agents*)|files)");
  });

  it("takes its tabs along when another thread opens, and brings them back as they were", () => {
    const arrangement = threadArrangement(moved, A)!;
    const other = showPageInLayout(moved, page("b", "files"));
    expect(draw(other)).toBe("((b/-)|b.files)");
    expect(draw(showPageInLayout(other, { ...A, arrangement: () => reload(arrangement) }))).toBe(
      draw(moved),
    );
  });

  it("arranges them around its own pane when other chats are on screen", () => {
    const arrangement = threadArrangement(moved, A)!;
    const two = splitChatPane(
      showPageInLayout(undefined, page("c", "")),
      chatPane,
      "right",
      thread("b"),
    )!;
    const opened = showPageInLayout(
      two.layout,
      { ...A, arrangement: () => arrangement },
      two.paneId,
    );
    expect(draw(opened)).toBe("(((c|(a/diff))/one+two+agents*)|files)");
    expect(draw(closeChatPane(opened, two.paneId)!.layout)).toBe("((c/-)|-)");
  });

  it("keeps the other chat's tabs while the user is in one of two", () => {
    const two = splitChatPane(moved, chatPane, "right", thread("b"))!.layout;
    const B = page("b", "diff", "one");
    const inB = showPageInLayout(two, B, undefined, [A]);
    expect(draw(inB)).toBe("(((a|b)/diff/one+two+agents+b.one*)|files+b.diff*)");
    expect(draw(showPageInLayout(inB, A, undefined, [B]))).toBe(
      draw(showPageInLayout(two, A, undefined, [B])),
    );
  });

  it("puts a closed tab back in its pane, or the pane back beside its neighbour", () => {
    const place = tabPlace(moved, tab("diff"))!;
    const closed = showPageInLayout(moved, page("a", "files agents", "one two"));
    expect(draw(closed)).toBe("((a/one+two+agents*)|files)");
    const again = showPageInLayout(closed, A);
    expect(draw(placeTabAt(again, tab("diff"), place)!)).toBe(draw(moved));
    const inDrawer = tabPlace(moved, tab("one"))!;
    const moving = placeTabs(moved, [tab("one")], panel)!;
    expect(draw(placeTabAt(moving, tab("one"), inDrawer)!)).toBe(
      "((a/diff/one*+two+agents)|files)",
    );
  });
});

describe("room for panes of tabs", () => {
  const moved = splitTabs(start, [tab("diff")], chatPane, "right")!;

  it("shows their tabs in the panel where there is none", () => {
    expect(draw(collapseTabPanes(moved))).toBe("((a/one+two*)|files+agents*+diff)");
    expect(collapseTabPanes(start)).toBe(start);
    const inChatPane = placeTabs(moved, [tab("files")], chatPane)!;
    expect(draw(collapseTabPanes(inChatPane))).toBe("((a/one+two*)|agents*+files+diff)");
  });

  it("gives one of them all the room, until the user goes to another chat", () => {
    const diffPane = pane(moved, "diff");
    const maximized = maximizeChatPane(moved, diffPane);
    expect(maximizedPane(showPageInLayout(maximized, A))).toBe(diffPane);
    const two = splitChatPane(moved, chatPane, "left", thread("b"))!;
    const inB = showPageInLayout(maximizeChatPane(two.layout, diffPane), page("b", ""), undefined, [
      A,
    ]);
    expect(maximizedPane(inB)).toBe(two.paneId);
  });
});
