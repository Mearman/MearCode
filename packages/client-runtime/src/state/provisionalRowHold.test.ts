import { describe, expect, it } from "vite-plus/test";

import {
  PROVISIONAL_ROW_READ_MS,
  provisionalRowShift,
  stepProvisionalAnchor,
  visibleProvisionalSpace,
} from "./provisionalRowHold.ts";

describe("provisionalRowShift", () => {
  const shift = (belowNow: number, contentLength: number) =>
    provisionalRowShift({ belowBefore: 20, belowNow, contentLength, viewportLength: 600 });

  it("moves the message back by whatever is new below it, a footer alone included", () => {
    expect(shift(64, 5000)).toEqual({ shift: 44, space: 0 });
    expect(shift(23, 5000)).toEqual({ shift: 0, space: 0 });
    expect(shift(0, 5000)).toEqual({ shift: 0, space: 0 });
  });

  it("adds only the height that is missing above the message", () => {
    // A long thread, fully loaded, scrolls back without any.
    expect(shift(320, 900).space).toBe(0);
    expect(shift(320, 700).space).toBe(200);
    // What the list padded a short thread with is missing as well.
    expect(shift(120, 400).space).toBe(300);
  });
});

describe("stepProvisionalAnchor", () => {
  const provisional = { type: "assistant-message", key: "reply" } as const;
  const shown = stepProvisionalAnchor({
    anchor: null,
    provisional,
    loadedKeys: [],
    hasMoreHistory: false,
    lastUserMessageKey: null,
    cardOpen: false,
    now: 1000,
  });
  const load = (
    loadedKeys: ReadonlyArray<string>,
    options: { after?: number; hasMoreHistory?: boolean; cardOpen?: boolean } = {},
  ) =>
    stepProvisionalAnchor({
      anchor: shown.anchor,
      provisional: null,
      loadedKeys,
      hasMoreHistory: options.hasMoreHistory ?? false,
      lastUserMessageKey: "prompt",
      cardOpen: options.cardOpen ?? false,
      now: 1000 + (options.after ?? PROVISIONAL_ROW_READ_MS),
    });

  it("anchors the provisional row at the list's end, above blank space", () => {
    expect(shown).toMatchObject({ anchor: { key: "reply", alignment: 1 }, space: "full" });
  });

  it.each(["lifecycle:thread", "merge-back:thread", "pending-guest:1", "tool-group"])(
    "keeps the message anchored when the loaded list ends with %s",
    (key) => {
      expect(load(["prompt", "reply", key])).toMatchObject({
        anchor: { key: "reply", loadedWith: "prompt" },
        space: "full",
      });
    },
  );

  it("lets the list rest at its end when nothing follows the message or it was not read", () => {
    expect(load(["prompt", "reply"])).toEqual({ anchor: null, space: "full" });
    expect(load(["prompt", "reply", "tool-group"], { after: 100 })).toEqual({
      anchor: null,
      space: "none",
    });
    expect(load(["prompt", "tool-group"])).toEqual({ anchor: null, space: "none" });
  });

  it("lets the list rest at its end while a card waits on the person", () => {
    expect(load(["prompt", "reply", "secret"], { cardOpen: true })).toEqual({
      anchor: null,
      space: "full",
    });
  });

  it("adds no space when more history is on the server", () => {
    expect(load(["prompt", "reply", "tool-group"], { hasMoreHistory: true }).space).toBe("none");
  });

  it("gives the view to a message sent later", () => {
    const { anchor } = load(["prompt", "reply", "tool-group"]);
    const step = (lastUserMessageKey: string) =>
      stepProvisionalAnchor({
        anchor,
        provisional: null,
        loadedKeys: ["prompt", "reply", "tool-group", lastUserMessageKey],
        hasMoreHistory: false,
        lastUserMessageKey,
        cardOpen: false,
        now: 5000,
      });
    expect(step("prompt")).toEqual({ anchor, space: "keep" });
    expect(step("sent")).toEqual({ anchor: null, space: "keep" });
  });
});

it("keeps only the blank space that shows", () => {
  expect(visibleProvisionalSpace(900, -60)).toBe(900);
  expect(visibleProvisionalSpace(900, 640)).toBe(260);
  expect(visibleProvisionalSpace(900, 4000)).toBe(0);
});
