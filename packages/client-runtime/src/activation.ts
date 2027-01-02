/**
 * What a click, tap or key press on a clickable item asks for, and how a destination answers it. This is the one place that reads modifiers to decide where something opens.
 *
 * "Mod" is Cmd on Apple platforms and Ctrl elsewhere. Mod opens a background tab and mod with Shift opens a split beside the current pane.
 */

export type ActivationPlatform = "mac" | "other";

/** Where something opens: in place, a background tab, a split beside, or a window of its own. */
export type OpenIntent = "open" | "background" | "beside" | "window";

export type ActivationIntent = OpenIntent | "toggle-selection" | "extend-selection" | "ignore";

export interface ActivationModifiers {
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

export interface ActivationInput extends ActivationModifiers {
  readonly source: "press" | "key";
  /** For a press: 0 primary, 1 middle, 2 secondary. Absent means primary. */
  readonly button?: number | undefined;
  /** For a key press: the DOM `key` value. */
  readonly key?: string | undefined;
}

export interface ActivationContext {
  readonly platform: ActivationPlatform;
  /** A row that can be part of a multiple selection. */
  readonly selectable?: boolean | undefined;
  readonly hasSelection?: boolean | undefined;
  /** Mod+click selects even with nothing selected yet, as in a file tree. */
  readonly modSelects?: boolean | undefined;
  /** Shift+click asks for a window of its own, as on thread links. */
  readonly shiftOpensWindow?: boolean | undefined;
}

export const isModPressed = (
  modifiers: Pick<ActivationModifiers, "metaKey" | "ctrlKey">,
  platform: ActivationPlatform,
): boolean => (platform === "mac" ? modifiers.metaKey : modifiers.ctrlKey);

/** Whether any modifier is held, for callers that leave a modified event to the platform. */
export const isModifiedActivation = (
  modifiers: Pick<ActivationModifiers, "metaKey" | "ctrlKey"> & {
    readonly shiftKey?: boolean | undefined;
    readonly altKey?: boolean | undefined;
  },
): boolean =>
  modifiers.metaKey ||
  modifiers.ctrlKey ||
  modifiers.shiftKey === true ||
  modifiers.altKey === true;

export function resolveActivation(
  input: ActivationInput,
  context: ActivationContext,
): ActivationIntent {
  const mod = isModPressed(input, context.platform);
  const press = input.source === "press";
  const button = press ? (input.button ?? 0) : 0;
  // Ctrl with a press on macOS is the context menu, and Ctrl is never mod there.
  if (context.platform === "mac" && input.ctrlKey && !input.metaKey) return "ignore";
  if (press) {
    if (button === 1) return mod && input.shiftKey ? "beside" : "background";
    if (button !== 0) return "ignore";
  } else if (input.key === " ") {
    // Space activates as a plain click does and has no modified meaning.
    return isModifiedActivation(input) ? "ignore" : "open";
  } else if (input.key !== "Enter") {
    return "ignore";
  }
  if (context.selectable && input.altKey) return "toggle-selection";
  if (mod) {
    if (context.selectable && press && context.modSelects) {
      return input.shiftKey ? "extend-selection" : "toggle-selection";
    }
    if (input.shiftKey) return "beside";
    return context.selectable && press && context.hasSelection ? "toggle-selection" : "background";
  }
  if (input.shiftKey) {
    if (context.selectable) return "extend-selection";
    if (context.shiftOpensWindow) return "window";
  }
  return "open";
}

/** The open an intent asks for, or undefined where it selects or does nothing. */
export const openIntentOf = (intent: ActivationIntent): OpenIntent | undefined =>
  intent === "open" || intent === "background" || intent === "beside" || intent === "window"
    ? intent
    : undefined;

/** The modifiers a native client reports as held during a touch, as bits. */
export const PRESS_MODIFIER_BITS = { meta: 1, ctrl: 2, shift: 4, alt: 8 } as const;

/**
 * Where a tap or pointer click on a native client asks to open. Android takes Meta as well as Ctrl
 * for mod, as its keyboards and composer do.
 */
export function resolvePressIntent(bits: number, os: "ios" | "android"): OpenIntent {
  const held = (bit: number) => (bits & bit) !== 0;
  const meta = held(PRESS_MODIFIER_BITS.meta);
  const intent = resolveActivation(
    {
      source: "press",
      metaKey: meta,
      ctrlKey: held(PRESS_MODIFIER_BITS.ctrl) || (os === "android" && meta),
      shiftKey: held(PRESS_MODIFIER_BITS.shift),
      altKey: held(PRESS_MODIFIER_BITS.alt),
    },
    { platform: os === "ios" ? "mac" : "other" },
  );
  return openIntentOf(intent) ?? "open";
}

/** Opens something where asked. The intent is required, so no caller opens without saying where. */
export type Destination = (intent: OpenIntent) => void;

/**
 * Declares how one destination opens. What a client cannot do falls back: a split to a new tab, and a tab or a window to opening in place.
 */
export function defineDestination(openers: {
  readonly open: () => void;
  readonly background?: (() => void) | undefined;
  readonly beside?: (() => void) | undefined;
  readonly window?: (() => void) | undefined;
}): Destination {
  return (intent) => {
    switch (intent) {
      case "open":
        return openers.open();
      case "background":
        return (openers.background ?? openers.open)();
      case "beside":
        return (openers.beside ?? openers.background ?? openers.open)();
      case "window":
        return (openers.window ?? openers.open)();
    }
  };
}
