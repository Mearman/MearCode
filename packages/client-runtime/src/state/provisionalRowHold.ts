/** How long a provisional row is on screen before it counts as read and has to keep its place. */
export const PROVISIONAL_ROW_READ_MS = 400;

/** Less than a third of a line, such as a tool row a little taller than the footer it replaces. */
export const UNNOTICED_MOVE = 4;

/**
 * How far a list resting at its end moved a message up when its thread loaded, and the blank
 * space it takes above the first row to move it back down. Both are 0 when nobody would notice.
 * Everything is measured, so it counts whatever the client renders below the message, as rows or
 * as the list's footer.
 */
export function provisionalRowShift(input: {
  /** From the message's end to the end of the content, with its provisional row and now. */
  readonly belowBefore: number;
  readonly belowNow: number;
  /** All content now, without that blank space or what the list pads short content with. */
  readonly contentLength: number;
  /** The height that shows content, between the bars and the composer. */
  readonly viewportLength: number;
}): { readonly shift: number; readonly space: number } {
  const shift = input.belowNow - input.belowBefore;
  if (shift <= UNNOTICED_MOVE) return { shift: 0, space: 0 };
  return {
    shift,
    space: Math.max(0, Math.ceil(shift - (input.contentLength - input.viewportLength))),
  };
}

/** The row of a provisional message, for a list that keeps a named row aligned. */
export interface ProvisionalAnchor<Type extends string> {
  readonly type: Type;
  readonly key: string;
  /** The list's end, above the composer, where the message shows before anything follows it. */
  readonly alignment: 1;
  readonly shownAt: number;
  /** Once loaded: the last user message then. A later one takes the view. */
  readonly loadedWith: string | null | undefined;
}

// Even one-line tool rows fill a tall viewport by this many.
const ROWS_THAT_FILL_A_VIEWPORT = 40;

/**
 * The next anchor, and the blank space above the first row: a viewport of it, none, or what is
 * left of it. A message read as a provisional row stays anchored once its thread loads if anything
 * is listed after it, unless a card waits on the person: that moves from above the composer to
 * below the message, where holding the message would leave it out of view.
 */
export function stepProvisionalAnchor<Type extends string>(input: {
  readonly anchor: ProvisionalAnchor<Type> | null;
  /** The provisional row while it shows. */
  readonly provisional: { readonly type: Type; readonly key: string } | null;
  /** Every row the list shows, in order, also those that are no messages. Empty until loaded. */
  readonly loadedKeys: ReadonlyArray<string>;
  readonly hasMoreHistory: boolean;
  readonly lastUserMessageKey: string | null;
  readonly cardOpen: boolean;
  readonly now: number;
}): { readonly anchor: ProvisionalAnchor<Type> | null; readonly space: "full" | "none" | "keep" } {
  const { anchor, provisional, loadedKeys, lastUserMessageKey, now } = input;
  if (provisional !== null) {
    return {
      anchor:
        anchor?.key === provisional.key
          ? anchor
          : { ...provisional, alignment: 1, shownAt: now, loadedWith: undefined },
      space: "full",
    };
  }
  if (anchor === null || loadedKeys.length === 0) return { anchor, space: "keep" };
  if (anchor.loadedWith !== undefined) {
    const holds = !input.cardOpen && anchor.loadedWith === lastUserMessageKey;
    return { anchor: holds ? anchor : null, space: "keep" };
  }
  const index = loadedKeys.indexOf(anchor.key);
  if (index < 0 || now - anchor.shownAt < PROVISIONAL_ROW_READ_MS) {
    return { anchor: null, space: "none" };
  }
  return {
    anchor:
      index < loadedKeys.length - 1 && !input.cardOpen
        ? { ...anchor, loadedWith: lastUserMessageKey }
        : null,
    space: !input.hasMoreHistory && index < ROWS_THAT_FILL_A_VIEWPORT ? "full" : "none",
  };
}

/** What is left of the blank space once the part scrolled out of view above is dropped. */
export const visibleProvisionalSpace = (space: number, scrolledPast: number): number =>
  Math.max(0, Math.ceil(space - Math.max(0, scrolledPast)));
