import { describe, expect, it } from "vite-plus/test";

import {
  closeOtherPanelTabs,
  closePanelTab,
  movePanelTab,
  nextPanelTab,
  NO_PANEL_TABS,
  openPanelTab,
  reopenPanelTab,
  shownPanelTab,
} from "./panelTabs.ts";

const open = (...keys: ReadonlyArray<string>) => keys.reduce(openPanelTab, NO_PANEL_TABS);

describe("the open panels of a mobile window", () => {
  it("opens each panel once, and shows the one asked for", () => {
    const tabs = open("files", "git", "agents", "files");
    expect(tabs).toMatchObject({ open: ["files", "git", "agents"], active: "files" });
    expect(openPanelTab(tabs, "files")).toBe(tabs);
  });

  it("shows the next panel when the one on screen closes, and keeps another", () => {
    const tabs = openPanelTab(open("files", "git", "agents"), "git");
    expect(closePanelTab(tabs, "git").active).toBe("agents");
    expect(closePanelTab(tabs, "files").active).toBe("git");
    expect(closePanelTab(open("files"), "files")).toMatchObject({ open: [], active: undefined });
    expect(closeOtherPanelTabs(tabs, "agents")).toMatchObject({
      open: ["agents"],
      active: "agents",
    });
  });

  it("opens closed panels again where they were, the last one first", () => {
    const tabs = open("files", "git", "agents");
    const closed = closePanelTab(closePanelTab(tabs, "files"), "git");
    const once = reopenPanelTab(closed);
    expect(once).toMatchObject({ open: ["git", "agents"], active: "git" });
    expect(reopenPanelTab(once)).toMatchObject({ open: ["files", "git", "agents"], closed: [] });
    // A thread without a folder has no files to show, and the panel stays closed for one that has.
    const withoutFolder = reopenPanelTab(closePanelTab(tabs, "files"), (key) => key !== "files");
    expect(withoutFolder.closed).toEqual([{ key: "files", index: 0 }]);
    expect(withoutFolder.open).toEqual(["git", "agents"]);
  });

  it("shows a thread another open panel than one it has not", () => {
    const tabs = openPanelTab(open("files", "git", "agents"), "files");
    const isNotFiles = (key: string) => key !== "files";
    expect(shownPanelTab(tabs, isNotFiles)).toBe("git");
    expect(shownPanelTab(closePanelTab(tabs, "git"), isNotFiles)).toBe("agents");
    expect(shownPanelTab(open("files"), isNotFiles)).toBeUndefined();
  });

  it("moves a panel in the order, and goes through them around the ends", () => {
    const tabs = open("files", "git", "agents");
    expect(movePanelTab(tabs, "agents", -1).open).toEqual(["files", "agents", "git"]);
    expect(movePanelTab(tabs, "agents", 1)).toBe(tabs);
    expect(nextPanelTab(tabs, 1)).toBe("files");
    expect(nextPanelTab(tabs, -1, (key) => key !== "git")).toBe("files");
    expect(nextPanelTab(open("files"), 1)).toBeUndefined();
  });
});
