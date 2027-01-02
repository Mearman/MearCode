import {
  type ActivationContext,
  type ActivationIntent,
  type ActivationModifiers,
  type ActivationPlatform,
  type Destination,
  openIntentOf,
  resolveActivation,
} from "@t3tools/client-runtime/activation";

import { isMacPlatform } from "../lib/utils";

const activationPlatform = (): ActivationPlatform =>
  isMacPlatform(navigator.platform) ? "mac" : "other";

type Options = Omit<ActivationContext, "platform">;

interface ActivationEvent extends ActivationModifiers {
  /** Present on pointer events only, as `key` is on keyboard ones. */
  readonly button?: number | undefined;
  readonly key?: string | undefined;
}

/** What a click, auxiliary click or key press asks for on this device. */
export function activationIntentOf(
  event: ActivationEvent,
  options: Options = {},
): ActivationIntent {
  return resolveActivation(
    {
      source: event.key === undefined ? "press" : "key",
      button: event.button,
      key: event.key,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
    },
    { ...options, platform: activationPlatform() },
  );
}

/** Whether a link click asks for a split, which takes a link that would leave the app into it. */
export const asksForSplit = (event: {
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey?: boolean | undefined;
  readonly altKey?: boolean | undefined;
  readonly button?: number | undefined;
}): boolean =>
  activationIntentOf({
    metaKey: event.metaKey,
    ctrlKey: event.ctrlKey,
    shiftKey: event.shiftKey ?? false,
    altKey: event.altKey ?? false,
    button: event.button,
  }) === "beside";

interface HandledEvent extends ActivationEvent {
  readonly currentTarget: EventTarget;
  readonly preventDefault: () => void;
  readonly stopPropagation: () => void;
}

const isLink = (target: EventTarget): boolean => (target as Element).tagName === "A";

/**
 * The handlers of a clickable item that opens `destination`. A link keeps its own plain click, and
 * whatever the resolver reads as a plain one (Shift or Alt alone) stays the browser's.
 */
export function activationHandlers(destination: Destination, options: Options = {}) {
  const openModified = (event: HandledEvent): void => {
    const intent = openIntentOf(activationIntentOf(event, options));
    if (intent === undefined || intent === "open") return;
    // Stops the click a button makes of Enter, and the window's chords on the same keys.
    event.preventDefault();
    event.stopPropagation();
    destination(intent);
  };
  return {
    onClick: (event: HandledEvent) => {
      const intent = openIntentOf(activationIntentOf(event, options));
      if (intent === undefined) return;
      if (intent === "open") {
        if (!isLink(event.currentTarget)) destination("open");
        return;
      }
      event.preventDefault();
      destination(intent);
    },
    // Middle button: keeps the browser's autoscroll from starting under the click.
    onMouseDown: (event: { readonly button: number; readonly preventDefault: () => void }) => {
      if (event.button === 1) event.preventDefault();
    },
    onAuxClick: (event: HandledEvent) => {
      if (event.button === 1) openModified(event);
    },
    onKeyDown: (event: HandledEvent) => {
      if (event.key === "Enter") openModified(event);
    },
  };
}
