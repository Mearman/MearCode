import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { showPageInLayout } from "@t3tools/client-runtime/workspace-layout";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";

import { type RightPanelSurface, useRightPanelStore } from "./rightPanelStore";
import { useTerminalUiStateStore } from "./terminalUiStateStore";
import {
  enterPane,
  followRoom,
  moveTabs,
  panesOf,
  reopenInPlace,
  saveChatsRoom,
} from "./threadTabs";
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
  useTerminalUiStateStore.setState({
    terminalUiStateByThreadKey: {},
    serverObservationsByThreadKey: {},
  });
  useWorkspaceLayoutStore.setState({ layouts: {}, threads: {}, windows: {}, focus: {} });
  enterPane(ref, undefined);
  saveChatsRoom(mainWorkspaceWindowId(), {
    width: 1000,
    height: 800,
    panelWidth: 0,
    drawerHeight: 0,
  });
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

it("shows a terminal that was asked for, but not one that the server already had", () => {
  panel().open(ref, "diff");
  moveTabs(ref, [DIFF], { to: "pane", paneId: "terminal" });
  drawer().reconcileTerminalIds(ref, ["running"], "first");
  expect(shape()).toEqual(["terminal: *diff terminal:group-running"]);
  drawer().newTerminal(ref, "new");
  expect(shape()).toEqual(["terminal: diff terminal:group-running *terminal:group-new"]);
});

it("splits a pane only where every pane stays usable, with the room that an emptied panel leaves", () => {
  const room = (width: number) =>
    saveChatsRoom(mainWorkspaceWindowId(), {
      width,
      height: 600,
      panelWidth: 300,
      drawerHeight: 0,
    });
  panel().open(ref, "files");
  panel().open(ref, "diff");
  room(400);
  expect(moveTabs(ref, [DIFF], { to: "edge", paneId: "chat", edge: "right" })).toBe(false);
  expect(shape()).toEqual(["panel: files *diff"]);
  expect(moveTabs(ref, [DIFF], { to: "edge", paneId: "chat", edge: "bottom" })).toBe(true);
  panel().closeSurfaces(ref, ["files"]);
  moveTabs(ref, [DIFF], { to: "pane", paneId: "panel" });
  expect(moveTabs(ref, [DIFF], { to: "edge", paneId: "chat", edge: "right" })).toBe(true);
});

it("shows the tabs of its panes in the panel while the window has no room, and puts them back", () => {
  const follow = (hasRoom: boolean) =>
    followRoom(mainWorkspaceWindowId(), ref, { hasRoom, opensPanel: true });
  const isOpen = () => panel().byThreadKey["machine:tabs"]?.isOpen;
  panel().open(ref, "diff");
  moveTabs(ref, [DIFF], { to: "edge", paneId: "chat", edge: "right" });
  expect(isOpen()).toBe(false);
  follow(false);
  expect([shape(), isOpen()]).toEqual([["panel: *diff"], true]);
  expect(moveTabs(ref, [DIFF], { to: "edge", paneId: "chat", edge: "right" })).toBe(false);
  panel().close(ref);
  follow(false);
  expect(isOpen()).toBe(false);
  panel().show(ref);
  follow(true);
  expect([shape(), isOpen()]).toEqual([["tabs:2: *diff"], false]);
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
