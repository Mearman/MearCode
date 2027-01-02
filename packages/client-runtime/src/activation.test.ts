import { describe, expect, it, vi } from "vite-plus/test";

import {
  type ActivationContext,
  type ActivationInput,
  type ActivationIntent,
  defineDestination,
  openIntentOf,
  resolveActivation,
  PRESS_MODIFIER_BITS,
  resolvePressIntent,
} from "./activation.ts";

const FLAGS = [false, true];

const modifierSets = FLAGS.flatMap((metaKey) =>
  FLAGS.flatMap((ctrlKey) =>
    FLAGS.flatMap((shiftKey) => FLAGS.map((altKey) => ({ metaKey, ctrlKey, shiftKey, altKey }))),
  ),
);

const gestures: ReadonlyArray<Pick<ActivationInput, "source" | "button" | "key">> = [
  { source: "press", button: 0 },
  { source: "press", button: 1 },
  { source: "press", button: 2 },
  { source: "key", key: "Enter" },
  { source: "key", key: " " },
  { source: "key", key: "a" },
];

const contexts: ReadonlyArray<ActivationContext> = (["mac", "other"] as const).flatMap(
  (platform) => [
    { platform },
    { platform, shiftOpensWindow: true },
    { platform, selectable: true },
    { platform, selectable: true, hasSelection: true },
    { platform, selectable: true, modSelects: true },
  ],
);

/** The convention, written as an ordered rule list independently of the resolver's branches. */
function expected(input: ActivationInput, context: ActivationContext): ActivationIntent {
  const mac = context.platform === "mac";
  const mod = mac ? input.metaKey : input.ctrlKey;
  const any = input.metaKey || input.ctrlKey || input.shiftKey || input.altKey;
  const press = input.source === "press";
  if (mac && input.ctrlKey && !input.metaKey) return "ignore";
  if (press && input.button === 2) return "ignore";
  if (press && input.button === 1) return mod && input.shiftKey ? "beside" : "background";
  if (input.key === " ") return any ? "ignore" : "open";
  if (input.key === "a") return "ignore";
  if (context.selectable && input.altKey) return "toggle-selection";
  if (mod && context.modSelects && press) {
    return input.shiftKey ? "extend-selection" : "toggle-selection";
  }
  if (mod && input.shiftKey) return "beside";
  if (mod) return press && context.hasSelection ? "toggle-selection" : "background";
  if (input.shiftKey && context.selectable) return "extend-selection";
  if (input.shiftKey && context.shiftOpensWindow) return "window";
  return "open";
}

describe("resolveActivation", () => {
  it("follows the convention for every gesture, modifier, platform and selection state", () => {
    const cases = contexts.flatMap((context) =>
      gestures.flatMap((gesture) =>
        modifierSets.map((modifiers) => ({ input: { ...gesture, ...modifiers }, context })),
      ),
    );
    expect(
      cases.map(({ input, context }) => [input, context, resolveActivation(input, context)]),
    ).toEqual(cases.map(({ input, context }) => [input, context, expected(input, context)]));
  });
});

describe("defineDestination", () => {
  it("falls back from a split to a tab and from a tab to opening in place", () => {
    const open = vi.fn();
    const background = vi.fn();
    defineDestination({ open, background })("beside");
    expect(background).toHaveBeenCalledOnce();
    defineDestination({ open })("background");
    defineDestination({ open })("window");
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("names no open for a selection or an ignored press", () => {
    expect(openIntentOf("toggle-selection")).toBeUndefined();
    expect(openIntentOf("ignore")).toBeUndefined();
    expect(openIntentOf("beside")).toBe("beside");
  });
});

describe("resolvePressIntent", () => {
  const { meta, ctrl, shift, alt } = PRESS_MODIFIER_BITS;
  it("takes Cmd on iOS and Ctrl or Meta on Android as mod", () => {
    expect(resolvePressIntent(0, "ios")).toBe("open");
    expect(resolvePressIntent(meta, "ios")).toBe("background");
    expect(resolvePressIntent(meta | shift, "ios")).toBe("beside");
    // Ctrl is the context menu on Apple platforms, never mod.
    expect(resolvePressIntent(ctrl, "ios")).toBe("open");
    expect(resolvePressIntent(shift | alt, "ios")).toBe("open");
    expect(resolvePressIntent(ctrl, "android")).toBe("background");
    expect(resolvePressIntent(meta | shift, "android")).toBe("beside");
  });
});
