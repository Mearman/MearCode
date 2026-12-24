import { describe, expect, it } from "@effect/vitest";

import {
  claimSettledThreads,
  nextThreadHeadingState,
  threadHeadingState,
  type ThreadHeadingState,
} from "./threadGroups.ts";

const press = (state: ThreadHeadingState, canExpand: boolean) =>
  nextThreadHeadingState(state, canExpand);

describe("thread heading states", () => {
  it("cycles through all three when there is something settled to show", () => {
    expect(press("collapsed", true)).toBe("unsettled");
    expect(press("unsettled", true)).toBe("expanded");
    expect(press("expanded", true)).toBe("collapsed");
  });

  it("skips expanded when a press would show nothing new", () => {
    expect(press("unsettled", false)).toBe("collapsed");
  });

  it("steps up and down without wrapping", () => {
    expect(nextThreadHeadingState("expanded", true, "up")).toBe("expanded");
    expect(nextThreadHeadingState("unsettled", false, "up")).toBe("unsettled");
    expect(nextThreadHeadingState("expanded", true, "down")).toBe("unsettled");
    expect(nextThreadHeadingState("unsettled", true, "down")).toBe("collapsed");
  });

  it("lets collapsed win over a saved expansion", () => {
    expect(threadHeadingState(true, true)).toBe("collapsed");
    expect(threadHeadingState(false, false)).toBe("unsettled");
  });
});

describe("claimSettledThreads", () => {
  it("lists each thread once, under the first heading that takes it", () => {
    const threads = [
      { group: "g", project: "p" },
      { group: null, project: "p" },
      { group: null, project: "q" },
    ];
    const { claimed, rest } = claimSettledThreads(threads, [
      (thread) => (thread.group === "g" ? "group" : undefined),
      (thread) => (thread.project === "p" ? "folder" : undefined),
    ]);
    expect(claimed.get("group")).toEqual([threads[0]]);
    expect(claimed.get("folder")).toEqual([threads[1]]);
    expect(rest).toEqual([threads[2]]);
  });
});
