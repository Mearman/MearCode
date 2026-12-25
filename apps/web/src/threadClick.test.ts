import { describe, expect, it } from "vite-plus/test";

import { resolveThreadClick } from "./threadClick";

const none = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };

describe.each([
  ["macOS", true, { ...none, metaKey: true }],
  ["Windows and Linux", false, { ...none, ctrlKey: true }],
])("resolveThreadClick on %s", (_name, mac, mod) => {
  it.each([
    ["plain", none, false, "open"],
    ["mod", mod, false, "window"],
    ["mod while selecting", mod, true, "toggle"],
    ["alt", { ...none, altKey: true }, false, "toggle"],
    ["shift", { ...none, shiftKey: true }, false, "range"],
    ["shift while selecting", { ...none, shiftKey: true }, true, "range"],
  ] as const)("%s", (_case, event, selecting, action) => {
    expect(resolveThreadClick(event, mac, selecting)).toBe(action);
  });
});

describe("resolveThreadClick with Ctrl on macOS", () => {
  it("leaves the click to the context menu", () => {
    expect(resolveThreadClick({ ...none, ctrlKey: true }, true, false)).toBe("ignore");
  });
});
