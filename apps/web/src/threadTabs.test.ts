import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { showPageInLayout } from "@t3tools/client-runtime/workspace-layout";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";

import { type RightPanelSurface, useRightPanelStore } from "./rightPanelStore";
import { useTerminalUiStateStore } from "./terminalUiStateStore";
import { enterPane, moveTabs, panesOf, reopenInPlace } from "./threadTabs";
import {
  mainWorkspaceWindowId,
  saveWindowLayout,
  useWorkspaceLayoutStore,
} from "./workspaceLayoutStore";
import { readShownPage } from "./workspaceSurfaces";

const ref = scopeThreadRef(EnvironmentId.make("machine"), ThreadId.make("tabs"));
const DIFF: RightPanelSurface = { id: "diff", kind: "diff" };
const panel = () => useRightPanelStore.getState();
const drawer = () => useTerminalUiStateStore.getState();

beforeAll(() => vi.stubGlobal("window", new EventTarget()));
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  useRightPanelStore.setState({ byThreadKey: {} });
  useTerminalUiStateStore.setState({ terminalUiStateByThreadKey: {} });
  useWorkspaceLayoutStore.setState({ layouts: {}, threads: {}, windows: {}, focus: {} });
  enterPane(ref, undefined);
  saveWindowLayout(mainWorkspaceWindowId(), showPageInLayout(undefined, readShownPage(ref)));
});

/** Each pane with tabs, `*` at the one it shows. */
const shape = () =>
  panesOf(ref).flatMap(({ paneId, surfaces, selected }) =>
    surfaces.length === 0
      ? []
      : [`${paneId}: ${surfaces.map(({ id }) => (id === selected?.id ? `*${id}` : id)).join(" ")}`],
  );

it("opens a closed tab where it was, with its pane", () => {
  panel().open(ref, "files");
  panel().open(ref, "diff");
  drawer().newTerminal(ref, "one");
  moveTabs(ref, [DIFF], { to: "edge", paneId: "chat", edge: "right" });
  const before = shape();
  expect(before).toEqual(["panel: *files", "terminal: *terminal:group-one", "tabs:2: *diff"]);
  enterPane(ref, undefined);
  panel().closeSurfaces(ref, ["diff"]);
  expect(shape()).toEqual(["panel: *files", "terminal: *terminal:group-one"]);
  reopenInPlace(ref, () => panel().open(ref, "diff"));
  expect(shape()).toEqual(before);
});

it("opens what the user asks for beside the tab they are in, and what comes by itself in the panel", () => {
  panel().open(ref, "diff");
  moveTabs(ref, [DIFF], { to: "edge", paneId: "chat", edge: "bottom" });
  expect(panel().byThreadKey["machine:tabs"]?.isOpen).toBe(false);
  panel().openFile(ref, "src/a.ts", undefined, "kept");
  expect(shape()).toEqual(["tabs:2: diff *file:src/a.ts"]);
  expect(panel().byThreadKey["machine:tabs"]?.isOpen).toBe(false);

  const revision = panel().getUserActionRevision(ref);
  panel().openProactive(ref, { kind: "subagents", key: "child" }, revision);
  expect(shape()).toEqual(["panel: *subagents", "tabs:2: diff *file:src/a.ts"]);
  enterPane(ref, undefined);
  panel().open(ref, "files");
  expect(shape()).toEqual(["panel: subagents *files", "tabs:2: diff *file:src/a.ts"]);
});

it("leaves the other panes as they are when a tab closes, and goes on in the same pane", () => {
  for (const kind of ["files", "diff", "subagents", "pull-requests"] as const)
    panel().open(ref, kind);
  moveTabs(ref, [DIFF, { id: "subagents", kind: "subagents" }], {
    to: "edge",
    paneId: "chat",
    edge: "right",
  });
  panel().activateSurface(ref, "diff");
  panel().closeSurfaces(ref, ["diff"]);
  expect(shape()).toEqual(["panel: files *pull-requests", "tabs:2: *subagents"]);
  expect(panel().byThreadKey["machine:tabs"]?.activeSurfaceId).toBe("subagents");
  panel().closeSurfaces(ref, ["subagents"]);
  expect(shape()).toEqual(["panel: files *pull-requests"]);
  expect(panel().byThreadKey["machine:tabs"]?.activeSurfaceId).toBe("pull-requests");
});

it("keeps a split apart from a later terminal that takes the name of its first one", () => {
  drawer().newTerminal(ref, "term-1");
  drawer().splitTerminal(ref, "term-2");
  drawer().closeTerminal(ref, "term-1");
  panel().openTerminal(ref, "term-1");
  const terminals = () =>
    panesOf(ref).flatMap(({ paneId, surfaces }) =>
      surfaces.map((tab) => [paneId, tab.kind === "terminal" ? tab.terminalIds : tab.id]),
    );
  expect(terminals()).toEqual([
    ["panel", ["term-1"]],
    ["terminal", ["term-2"]],
  ]);

  panel().splitTerminal(ref, "terminal:term-1", "term-3");
  panel().closeTerminal(ref, "terminal:term-1", "term-1");
  drawer().newTerminal(ref, "term-1");
  expect(terminals()).toEqual([
    ["panel", ["term-3"]],
    ["terminal", ["term-2"]],
    ["terminal", ["term-1"]],
  ]);
  drawer().closeTerminal(ref, "term-1");
  panel().openTerminal(ref, "term-1");
  expect(terminals()).toEqual([
    ["panel", ["term-3"]],
    ["panel", ["term-1"]],
    ["terminal", ["term-2"]],
  ]);
});
