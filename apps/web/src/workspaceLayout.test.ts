import { decodeWorkspaceLayout } from "@t3tools/client-runtime/workspace-layout";
import * as Option from "effect/Option";
import { normalizeWorkspaceModel } from "react-resizable-panels";
import { expect, it } from "vite-plus/test";

const tab = (id: string) => ({ id, data: { environmentId: "environment", threadId: id } });
const pane = (id: string, tabs: ReadonlyArray<string>, extra: object = {}) => ({
  type: "tabset",
  id,
  tabs: tabs.map(tab),
  ...extra,
});
const split = (orientation: string, children: ReadonlyArray<object>, extra: object = {}) => ({
  type: "split",
  id: `${orientation} split`,
  orientation,
  children,
  ...extra,
});

// Mobile draws the layout decodeWorkspaceLayout returns, and web gives it to the Workspace, which
// repairs it again. A difference would show one saved layout in two arrangements.
it.each([
  ["an empty window", pane("only", [])],
  ["a selection that is gone", pane("only", ["a", "b"], { selectedId: "gone" })],
  ["repeated recent tabs", pane("only", ["a", "b"], { recentTabIds: ["b", "gone", "b", "a"] })],
  ["a collapsed only pane", pane("only", ["a"], { collapsible: true, collapsed: true })],
  ["a split with nothing in it", split("horizontal", [pane("left", []), pane("right", [])])],
  [
    "an empty pane that stays",
    split("horizontal", [
      pane("left", ["a"], { size: 30 }),
      pane("right", [], { size: 30, keepWhenEmpty: true }),
    ]),
  ],
  [
    "a split inside one of its own kind",
    split("horizontal", [
      pane("left", ["a"], { size: 50 }),
      split(
        "vertical",
        [
          pane("closed", []),
          split("horizontal", [pane("b", ["b"], { size: 25 }), pane("c", ["c"], { size: 75 })]),
        ],
        { size: 50 },
      ),
    ]),
  ],
  [
    "sizes in another unit",
    split("vertical", [pane("top", ["a"], { size: "200px" }), pane("bottom", ["b"], { size: 10 })]),
  ],
  [
    "panes that are all collapsed",
    split("vertical", [
      pane("top", ["a"], { size: 20, collapsible: true, collapsed: true }),
      pane("bottom", ["b"], { size: 20, collapsible: true, collapsed: true }),
    ]),
  ],
  [
    "a collapsed pane that cannot collapse",
    split("vertical", [
      pane("top", ["a"], { size: 20, collapsed: true }),
      pane("bottom", ["b"], { size: 20 }),
    ]),
  ],
])("repairs %s as the web Workspace does", (_name, root) => {
  for (const maximizedTabsetId of ["left", "bottom", "gone"]) {
    const floating = [
      pane("note", ["n"], { x: -5, y: 5, width: 300, height: 200, collapsed: true }),
      pane("empty", [], { x: 0, y: 0, width: 300, height: 200 }),
    ];
    const saved = { version: 1, root, floating, maximizedTabsetId };
    const layout = Option.getOrThrow(decodeWorkspaceLayout(saved));
    expect(layout).toEqual(normalizeWorkspaceModel(saved));
  }
});
