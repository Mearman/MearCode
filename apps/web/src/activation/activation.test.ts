import { describe, expect, it, vi } from "vite-plus/test";

import { activationHandlers, asksForSplit } from "./activation";

const press = (tagName: string, modifiers: { shiftKey?: boolean; button?: number } = {}) => ({
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...modifiers,
  currentTarget: Object.assign(new EventTarget(), { tagName }),
  preventDefault: vi.fn(),
  stopPropagation: vi.fn(),
});
/** The platform modifier of whichever machine runs the test. */
const mod = /mac/i.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true };

describe("activationHandlers", () => {
  it("opens a button's destination in place, and leaves a link's plain click to the link", () => {
    const destination = vi.fn();
    activationHandlers(destination).onClick(press("BUTTON"));
    expect(destination).toHaveBeenCalledExactlyOnceWith("open");

    destination.mockClear();
    activationHandlers(destination).onClick(press("A"));
    expect(destination).not.toHaveBeenCalled();
  });

  it.each([
    ["the platform modifier", mod, "background"],
    ["the modifier with Shift", { ...mod, shiftKey: true }, "beside"],
  ] as const)("asks for it with %s, over the link's own click", (_, modifiers, intent) => {
    const destination = vi.fn();
    const event = { ...press("A"), ...modifiers };
    activationHandlers(destination).onClick(event);

    expect(destination).toHaveBeenCalledExactlyOnceWith(intent);
    expect(event.preventDefault).toHaveBeenCalled();
  });

  it("takes the middle button as a background tab, and no other auxiliary one", () => {
    const destination = vi.fn();
    activationHandlers(destination).onAuxClick(press("BUTTON", { button: 2 }));
    expect(destination).not.toHaveBeenCalled();

    activationHandlers(destination).onAuxClick(press("BUTTON", { button: 1 }));
    expect(destination).toHaveBeenCalledExactlyOnceWith("background");
  });

  it("asks for a split only with both modifiers", () => {
    expect(asksForSplit({ metaKey: false, ctrlKey: false, ...mod, shiftKey: true })).toBe(true);
    expect(asksForSplit({ metaKey: false, ctrlKey: false, ...mod })).toBe(false);
    expect(asksForSplit({ metaKey: false, ctrlKey: false, shiftKey: true })).toBe(false);
  });
});
