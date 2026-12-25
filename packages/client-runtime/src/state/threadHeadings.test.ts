import { describe, expect, it } from "@effect/vitest";

import {
  headingShelfKey,
  headingBlock,
  resolveThreadHeadingShelves,
  stepThreadHeading,
  type HeadingShelf,
  type ThreadHeadingView,
} from "./threadGroups.ts";

const view = (collapsed: boolean, ...open: HeadingShelf[]): ThreadHeadingView => ({
  collapsed,
  open: new Set(open),
});

const step = (
  from: ThreadHeadingView,
  present: HeadingShelf[],
  direction?: "up" | "down",
): string => {
  const next = stepThreadHeading(from, present, direction);
  return next.collapsed ? "collapsed" : present.filter((shelf) => next.open.has(shelf)).join("+");
};

const all: HeadingShelf[] = ["working", "snoozed", "settled"];

describe("stepThreadHeading", () => {
  it("steps collapsed, shelves closed, working, everything", () => {
    expect(step(view(true, ...all), all)).toBe("");
    expect(step(view(false), all)).toBe("working");
    expect(step(view(false, "working"), all)).toBe("working+snoozed+settled");
    expect(step(view(false, ...all), all)).toBe("collapsed");
  });

  it("skips steps that would look the same", () => {
    expect(step(view(false), ["settled"])).toBe("settled");
    expect(step(view(false, "working"), ["working"])).toBe("collapsed");
    expect(step(view(false), [])).toBe("collapsed");
  });

  it("goes to the first step showing all of a hand-opened mix and more", () => {
    expect(step(view(false, "snoozed"), all)).toBe("working+snoozed+settled");
    expect(step(view(false, "working", "settled"), all)).toBe("working+snoozed+settled");
  });

  it("steps up and down without wrapping", () => {
    expect(step(view(false, ...all), all, "up")).toBe("working+snoozed+settled");
    expect(step(view(false, ...all), all, "down")).toBe("working");
    expect(step(view(false, "snoozed"), all, "down")).toBe("");
    expect(step(view(false), all, "down")).toBe("collapsed");
    expect(step(view(true), all, "down")).toBe("collapsed");
  });
});

type Thread = {
  environmentId: string;
  id: string;
  projectId: string;
  group?: { id: string } | null;
  busy?: boolean;
};
const thread = (id: string, extra: Partial<Thread> = {}): Thread => ({
  environmentId: "e",
  id,
  projectId: "p",
  ...extra,
});

describe("resolveThreadHeadingShelves", () => {
  const idle = thread("idle", { group: { id: "g" } });
  const busy = thread("busy", { group: { id: "g" }, busy: true });
  const snoozed = thread("snoozed", { group: { id: "g" } });
  const settled = thread("settled");
  const resolve = (overrides: {
    collapsed?: boolean;
    open?: HeadingShelf[];
    setting?: boolean;
    selected?: string;
  }) =>
    resolveThreadHeadingShelves({
      headings: [
        {
          key: "group",
          groupId: "g",
          collapsed: overrides.collapsed ?? false,
          projects: new Set(["e:p"]),
        },
        { key: "folder", collapsed: false, projects: new Set(["e:p"]) },
      ],
      active: [idle, busy],
      isWorking: overrides.setting === false ? null : (t) => t.busy === true,
      snoozed: [snoozed],
      settled: [settled],
      openShelfKeys: new Set(
        (overrides.open ?? []).map((shelf) => headingShelfKey("group", shelf)),
      ),
      unloadedByProject: new Map(),
      unloadedByGroup: new Map(),
      selectedThreadKey: overrides.selected ?? null,
    });

  it("keeps working and snoozed threads on closed shelves", () => {
    const { content, snoozed: rest } = resolve({});
    const group = content.get("group")!;
    expect(group.present).toEqual(["working", "snoozed"]);
    expect(group.shelves.map((shelf) => [shelf.count, shelf.rows.length])).toEqual([
      [1, 0],
      [1, 0],
    ]);
    expect([...group.shelved]).toEqual([busy, snoozed]);
    expect(rest).toEqual([]);
  });

  it("lists each thread once, under the first heading that takes it", () => {
    const { content, settled: rest } = resolve({ open: ["working"] });
    expect(content.get("group")!.shelves[0]!.rows).toEqual([busy]);
    expect(content.get("folder")!.present).toEqual(["settled"]);
    expect(rest).toEqual([]);
  });

  // Issue 256: the open thread must not sit under a closed label.
  it("lists the open thread from a closed shelf with the main rows", () => {
    const rows = (selected: string, open: HeadingShelf[] = []) => {
      const content = resolve({ selected, open }).content.get("group")!;
      const main = [idle, busy].filter((t) => !content.shelved.has(t));
      const block = headingBlock("group", main, content, 0);
      return {
        rows: block.rows.map((row) => row.thread.id),
        labels: block.extraRows.map((placement) => placement.index),
      };
    };
    expect(rows("e:busy")).toEqual({ rows: ["idle", "busy"], labels: [2, 2] });
    expect(rows("e:snoozed")).toEqual({ rows: ["idle", "snoozed"], labels: [2, 2] });
    expect(rows("e:snoozed", ["snoozed"])).toEqual({ rows: ["idle", "snoozed"], labels: [1, 1] });
  });

  it("leaves working threads in the main rows when the setting is off", () => {
    const { content } = resolve({ setting: false });
    expect(content.get("group")!.present).toEqual(["snoozed"]);
    expect(content.get("group")!.shelved.has(busy)).toBe(false);
  });

  it("claims nothing while collapsed, leaving the threads to later claimers", () => {
    const { content } = resolve({ collapsed: true });
    expect(content.get("group")!.shelves).toEqual([]);
    expect(content.get("group")!.present).toEqual(["working", "snoozed"]);
    expect(content.get("folder")!.present).toContain("snoozed");
  });

  // Issue 250: a project's long history is not the group's.
  it("offers older settled threads only to a heading that has some", () => {
    const olderCounts = (groupOlder: number) => {
      const { content } = resolveThreadHeadingShelves({
        headings: [
          { key: "group", groupId: "g", collapsed: false, projects: new Set(["e:p"]) },
          { key: "folder", collapsed: false, projects: new Set(["e:p"]) },
        ],
        active: [idle],
        isWorking: null,
        snoozed: [],
        settled: [thread("own", { group: { id: "g" } })],
        openShelfKeys: new Set([
          headingShelfKey("group", "settled"),
          headingShelfKey("folder", "settled"),
        ]),
        unloadedByProject: new Map([["e:p", 40]]),
        unloadedByGroup: new Map(groupOlder === 0 ? [] : [["g", new Map([["e:p", groupOlder]])]]),
        selectedThreadKey: null,
      });
      return [content.get("group")!.olderCount, content.get("folder")!.olderCount];
    };

    expect(olderCounts(0)).toEqual([0, 40]);
    expect(olderCounts(3)).toEqual([3, 37]);
  });
});

describe("heading state", () => {
  const stateOf = (collapsed: boolean, ...open: HeadingShelf[]) => {
    const thread = { environmentId: "e", id: "t", projectId: "p" };
    const { content } = resolveThreadHeadingShelves({
      headings: [{ key: "h", collapsed, projects: new Set(["e:p"]) }],
      active: [{ ...thread, id: "busy" }],
      isWorking: () => true,
      snoozed: [],
      settled: [{ ...thread, id: "done" }],
      openShelfKeys: new Set(open.map((shelf) => headingShelfKey("h", shelf))),
      unloadedByProject: new Map(),
      unloadedByGroup: new Map(),
      selectedThreadKey: null,
    });
    return content.get("h")?.state;
  };

  it("tells the four steps apart", () => {
    expect(stateOf(true)).toBe("collapsed");
    expect(stateOf(false)).toBe("unsettled");
    expect(stateOf(false, "working")).toBe("working");
    expect(stateOf(false, ...all)).toBe("expanded");
  });
});
