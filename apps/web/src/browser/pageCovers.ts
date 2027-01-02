import { observeResize } from "../lib/observeResize";

// Where a native view shows, it hides whatever this page draws. So a browser page steps aside while
// something of its window is over it. Everything that floats mounts outside the app's own tree, in
// the body of its window or the pop-out's popup container, which is what this watches. What is no
// popup of `components/ui` uses `WindowOverlay` for that.

const TAB_DRAG = "data-workspace-tab-drag";
/** What the app's own tree is drawn into, in the main window and in a pop-out. */
const APP_ROOT = "#root, [data-app-root]";
/** What holds a pop-out's floating parts, as the body holds the main window's. */
const POPUP_ROOT = "[data-popup-root]";
// These only comment on what the pointer is on, so the pointer over the page means the page.
const PASSING_SELECTOR =
  '[data-slot^="tooltip"], [data-slot^="toast"], [data-slot^="preview-card"]';

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

interface Cover {
  readonly box: Box;
  /** The stacking order the cover takes part in its window with. */
  readonly order: number;
  readonly passing: boolean;
}

interface WindowCovers {
  readonly listeners: Set<() => void>;
  readonly stop: () => void;
}

const TRANSPARENT = /^(?:transparent|rgba\(.*, 0\)|.* \/ 0\))$/u;

/** Whether an element draws something of its own, rather than only holding others. */
function paints(style: CSSStyleDeclaration): boolean {
  return (
    !TRANSPARENT.test(style.backgroundColor) ||
    style.backgroundImage !== "none" ||
    style.boxShadow !== "none" ||
    style.backdropFilter !== "none" ||
    (style.borderTopStyle !== "none" && Number.parseFloat(style.borderTopWidth) > 0)
  );
}

/** The outermost painted boxes under an element. What is inside one is in its box. */
function collectCovers(
  element: Element,
  parent: { readonly order: number | null; readonly passing: boolean },
  covers: Cover[],
): void {
  const view = element.ownerDocument.defaultView;
  if (!view || element.matches("script, style, link, template")) return;
  const style = view.getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden") return;
  // A popup fades in from nothing, and has to be seen doing so.
  const appearing = element.matches("[data-open], [data-starting-style]");
  if (Number.parseFloat(style.opacity) === 0 && !appearing) return;
  const passing = parent.passing || element.matches(PASSING_SELECTOR);
  const own = Number.parseInt(style.zIndex);
  const order = parent.order ?? (Number.isNaN(own) ? null : own);
  const box = element.getBoundingClientRect();
  if (box.width > 0 && box.height > 0 && (paints(style) || element.matches("img, canvas, svg"))) {
    covers.push({ box, order: order ?? 0, passing: passing || style.pointerEvents === "none" });
    return;
  }
  for (const child of element.children) collectCovers(child, { order, passing }, covers);
}

const floatParents = (doc: Document): readonly Element[] => [
  doc.body,
  ...doc.body.querySelectorAll(`:scope > ${POPUP_ROOT}`),
];

const floats = (doc: Document): Element[] =>
  floatParents(doc)
    .flatMap((parent) => [...parent.children])
    .filter((child) => !child.matches(`${APP_ROOT}, ${POPUP_ROOT}`));

const windows = new Map<Window, WindowCovers>();

function watchWindow(view: Window): WindowCovers {
  const listeners = new Set<() => void>();
  const doc = view.document;
  let frame: number | null = null;
  const notify = () => {
    frame ??= view.requestAnimationFrame(() => {
      frame = null;
      for (const listener of listeners) listener();
    });
  };
  let watched: readonly Element[] = [];
  let stopResize = () => {};
  const contents = new MutationObserver(notify);
  const observeFloats = () => {
    const next = floats(doc);
    if (next.length === watched.length && next.every((element, i) => element === watched[i]))
      return;
    watched = next;
    contents.disconnect();
    for (const element of next) {
      contents.observe(element, {
        attributes: true,
        attributeFilter: ["class", "style", "hidden", "data-open", "data-closed"],
        childList: true,
        subtree: true,
      });
    }
    stopResize();
    stopResize = observeResize(next, notify);
    notify();
  };
  const mounts = new MutationObserver(observeFloats);
  for (const parent of floatParents(doc)) mounts.observe(parent, { childList: true });
  // A drag's marker is on the document the drag started in, whichever window it is over.
  const drags = new MutationObserver(notify);
  drags.observe(document.documentElement, { attributes: true, attributeFilter: [TAB_DRAG] });
  // A popup that slides or fades moves without a mutation.
  const settled = (event: Event) => {
    if (watched.some((element) => event.target instanceof Node && element.contains(event.target))) {
      notify();
    }
  };
  doc.addEventListener("transitionend", settled, true);
  doc.addEventListener("animationend", settled, true);
  observeFloats();
  return {
    listeners,
    stop: () => {
      if (frame !== null) view.cancelAnimationFrame(frame);
      contents.disconnect();
      mounts.disconnect();
      drags.disconnect();
      stopResize();
      doc.removeEventListener("transitionend", settled, true);
      doc.removeEventListener("animationend", settled, true);
    },
  };
}

/** Runs `listener` when something floats, moves or goes away in a window. */
export function watchPageCovers(view: Window, listener: () => void): () => void {
  let covers = windows.get(view);
  if (!covers) {
    covers = watchWindow(view);
    windows.set(view, covers);
  }
  const { listeners, stop } = covers;
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    stop();
    windows.delete(view);
  };
}

export type PageCover = "none" | "passing" | "covered";

/**
 * What is over a slot. `passing` is a cover the pointer goes through, which the page can lie over
 * again once the pointer is on it.
 */
export function readPageCover(slot: Element, zIndex: number): PageCover {
  const doc = slot.ownerDocument;
  if (document.documentElement.hasAttribute(TAB_DRAG)) return "covered";
  const box = slot.getBoundingClientRect();
  const covers: Cover[] = [];
  for (const element of floats(doc)) {
    // A page in a sheet is above that sheet.
    if (!element.contains(slot)) collectCovers(element, { order: null, passing: false }, covers);
  }
  const over = covers.filter(
    ({ box: cover, order }) =>
      // Chromium's top layer and an unordered float are above everything ordered.
      (order === 0 || order >= zIndex) &&
      cover.left < box.right &&
      cover.right > box.left &&
      cover.top < box.bottom &&
      cover.bottom > box.top,
  );
  if (over.length === 0) return "none";
  return over.every(({ passing }) => passing) ? "passing" : "covered";
}
