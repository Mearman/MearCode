import { describe, expect, it } from "vite-plus/test";

import {
  resizeBrowserViewportFromRail,
  resolveHiddenBrowserViewportSize,
  resolveResponsiveBrowserViewportSize,
} from "./browserViewportLayout";

describe("resolveBrowserViewportLayout", () => {
  it("keeps the grabbed rail under the pointer across centered layout boundaries", () => {
    const available = { width: 1120, height: 818 };
    expect(
      resizeBrowserViewportFromRail(
        { width: 1120, height: 818 },
        { x: -100, y: -50 },
        available,
        1,
        "southeast",
      ),
    ).toEqual({ width: 920, height: 718 });
    expect(
      resizeBrowserViewportFromRail(
        { width: 800, height: 600 },
        { x: 300, y: 0 },
        { width: 1200, height: 800 },
        1,
        "east",
      ),
    ).toEqual({ width: 1300, height: 600 });
    expect(
      resizeBrowserViewportFromRail(
        { width: 560, height: 409 },
        { x: -100, y: 0 },
        available,
        2,
        "east",
      ),
    ).toEqual({ width: 460, height: 409 });
  });

  it("draws a hidden page at its own size, up to the largest one a page can have", () => {
    const hiddenSize = (zoomFactor: number) =>
      resolveHiddenBrowserViewportSize({
        setting: { _tag: "freeform", width: 3440, height: 1440 },
        zoomFactor,
        content: null,
        lastRect: null,
      });
    expect(hiddenSize(1)).toEqual({ width: 3440, height: 1440 });
    expect(hiddenSize(3)).toEqual({ width: 3840, height: 3840 });
  });

  it.each([
    ["dimension", { width: 1920, height: 1080 }, { width: 3840, height: 2086 }],
    ["area", { width: 1280, height: 800 }, { width: 3727, height: 2225 }],
  ])("keeps the panel's shape at the %s limit when zoomed out", (_limit, container, expected) => {
    expect(resolveResponsiveBrowserViewportSize(container, 0.25)).toEqual(expected);
  });
});
