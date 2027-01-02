import { followResizeObservers } from "~/lib/followingResizeObserver";
import { isHTMLElementOfAnyWindow } from "~/lib/ownerWindow";

/** Names the element with the tabs of a pane, which styles look for. */
const TAB_PANE_CONTENT = "tab-pane";

/** The panes a window has one of. Its chats have elements of their own. */
export type WorkspacePaneId = "panel" | "terminal";

/**
 * The elements a window's content is drawn into. React draws each part once, into an element this
 * owns, and the window's Workspace says where that element goes. So a split, a move or a change of
 * thread never mounts the content again. Chats and tabs can go to the elements of another window.
 */
export interface WorkspaceElements {
  /** Where the window's title bar controls draw, ahead of the panes in reading order. */
  readonly titlebar: HTMLElement;
  /** Holds an element that has no place while the Workspace moves it. */
  readonly parking: HTMLElement;
  readonly pane: (paneId: WorkspacePaneId) => HTMLElement;
  /** Puts the content of any pane, by its id in the layout, in `host` until the returned function takes it out. */
  readonly placePane: (paneId: string, host: HTMLElement) => () => void;
  /** An element for one chat's content, which goes wherever the chat's pane is. */
  readonly createChat: () => HTMLElement;
  /** An element for the tabs of a pane that has no chat. */
  readonly createTabPane: () => HTMLElement;
  /** Says which pane an element of these two is in. */
  readonly showPane: (paneId: string, element: HTMLElement) => () => void;
  /**
   * Marks the chat the user is in, for area focus, and takes one out of reach that the panel covers
   * or that is behind one of its tabs.
   */
  readonly markChat: (
    element: HTMLElement,
    state: { readonly focused: boolean; readonly covered: boolean; readonly behindTab: boolean },
  ) => void;
  /** An element for the content of tabs, which goes wherever the tabs' place is. */
  readonly createTab: () => HTMLElement;
  /** Says at which place an element draws: a pane of any window, or a drawer out of sight. */
  readonly showTab: (place: string, element: HTMLElement) => () => void;
  /** Where the tabs of a place draw, until the returned function takes them out. */
  readonly placeTabs: (place: string, host: HTMLElement) => () => void;
  /** Takes an element out of the page. Tabs in it are kept for the place they go to next. */
  readonly discard: (element: HTMLElement) => void;
  /** Hears that content may have moved without changing size, which no ResizeObserver reports. */
  readonly onMoved: (listener: () => void) => () => void;
  readonly moved: () => void;
}

// TypeScript's DOM types do not have it yet.
type StateKeepingParent = HTMLElement & {
  readonly moveBefore: (node: Node, child: Node | null) => void;
};
const movesKeepState = (parent: HTMLElement): parent is StateKeepingParent =>
  "moveBefore" in parent;

/** What an element loses while it has no box, as in `parking`, or out of the page. */
interface KeptState {
  readonly leftDocument: boolean;
  /** The page's selection, which an element loses with every move. */
  readonly selection: Pick<
    Selection,
    "anchorNode" | "anchorOffset" | "focusNode" | "focusOffset"
  > | null;
  readonly range: readonly [start: number, end: number] | null;
  readonly scrolled: ReadonlyArray<{
    readonly node: Element;
    readonly top: number;
    readonly left: number;
    /** A conversation at its end stays there at whatever size it comes back in. */
    readonly atEnd: boolean;
  }>;
  readonly focused: Element | null;
}
const keptStates = new WeakMap<HTMLElement, KeptState>();

/** Every element below one, also in the shadow roots of editors and diffs. */
function* elementsIn(root: Element | ShadowRoot): Generator<Element> {
  for (const node of root.querySelectorAll("*")) {
    yield node;
    if (node.shadowRoot) yield* elementsIn(node.shadowRoot);
  }
}

const isTextField = (node: Element | null): node is HTMLInputElement | HTMLTextAreaElement =>
  node !== null && /^(?:input|textarea)$/i.test(node.tagName);

function keepState(element: HTMLElement, leavesDocument: boolean) {
  const scrolled = Array.from(elementsIn(element)).flatMap((node) => {
    const { scrollTop: top, scrollLeft: left } = node;
    if (top === 0 && left === 0) return [];
    return [{ node, top, left, atEnd: top > 0 && node.scrollHeight - node.clientHeight - top < 2 }];
  });
  const { activeElement } = element.ownerDocument;
  const focused = element.contains(activeElement) ? activeElement : null;
  const selection = element.ownerDocument.getSelection();
  keptStates.set(element, {
    leftDocument: leavesDocument,
    scrolled,
    focused,
    selection:
      selection?.anchorNode && element.contains(selection.anchorNode)
        ? {
            anchorNode: selection.anchorNode,
            anchorOffset: selection.anchorOffset,
            focusNode: selection.focusNode,
            focusOffset: selection.focusOffset,
          }
        : null,
    // Null for a field without a caret, such as a checkbox.
    range:
      leavesDocument && isTextField(focused) && focused.selectionStart !== null
        ? [focused.selectionStart, focused.selectionEnd ?? focused.selectionStart]
        : null,
  });
}

function restoreState(element: HTMLElement) {
  const kept = keptStates.get(element);
  if (kept === undefined) return;
  keptStates.delete(element);
  for (const { node, top, left, atEnd } of kept.scrolled) {
    node.scrollTop = atEnd ? node.scrollHeight : top;
    node.scrollLeft = left;
  }
  const { focused, leftDocument, selection, range } = kept;
  if (
    focused !== null &&
    focused !== element.ownerDocument.activeElement &&
    isHTMLElementOfAnyWindow(focused)
  ) {
    focused.focus({ preventScroll: true });
  }
  if (range !== null && isTextField(focused)) focused.setSelectionRange(...range);
  const { activeElement, body } = element.ownerDocument;
  const focusIsElsewhere =
    activeElement !== null && activeElement !== body && !element.contains(activeElement);
  // The user may have gone on to another field of the page while the element had no place in it.
  if (focusIsElsewhere && !leftDocument) return;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection ?? {};
  if (anchorNode && focusNode && element.contains(anchorNode) && element.contains(focusNode)) {
    element.ownerDocument
      .getSelection()
      ?.setBaseAndExtent(anchorNode, anchorOffset ?? 0, focusNode, focusOffset ?? 0);
  }
}

/**
 * Moves an element without removing it first where the browser can, which keeps its focus and the
 * pages of its frames. Its scroll positions are put back, and elsewhere its focus too. Between two
 * windows no browser can, so frames load again there.
 */
function moveInto(parent: HTMLElement, element: HTMLElement, before: Node | null = null) {
  if (element.parentNode === parent) return;
  const leavesDocument = element.ownerDocument !== parent.ownerDocument;
  if (element.isConnected && !element.parentElement?.hidden) keepState(element, leavesDocument);
  if (!leavesDocument && movesKeepState(parent) && parent.isConnected && element.isConnected) {
    parent.moveBefore(element, before);
  } else {
    parent.insertBefore(element, before);
  }
  if (leavesDocument) followResizeObservers(withElementsIn(element));
  if (parent.isConnected && !parent.hidden) restoreState(element);
}

function* withElementsIn(element: HTMLElement): Generator<Element> {
  yield element;
  yield* elementsIn(element);
}

// The tabs of every window, since a tab can go from one to another.
/** The place of each element that draws tabs. */
const tabs = new Map<HTMLElement, string>();
const tabHosts = new Map<string, HTMLElement>();
/** Where an element without a place waits, in the document it is in. */
const parkings = new WeakMap<Document, HTMLElement>();
const listeners = new Set<() => void>();
const moved = () => {
  for (const listener of listeners) listener();
};
const parkingFor = (element: HTMLElement, otherwise: HTMLElement): HTMLElement =>
  parkings.get(element.ownerDocument) ?? otherwise;

/** `document` is the one of the window that shows them. */
export function createWorkspaceElements(document: Document): WorkspaceElements {
  const create = (name: string) => {
    const element = document.createElement("div");
    // The content is laid out as if it were in the pane itself.
    element.style.display = "contents";
    element.dataset.workspaceContent = name;
    return element;
  };
  const parking = document.createElement("div");
  parking.hidden = true;
  parkings.set(document, parking);
  const panes: Record<WorkspacePaneId, HTMLElement> = {
    panel: create("panel"),
    terminal: create("terminal"),
  };
  /** A chat's pane has its tabs, if there are any beside the chat, and then the chat. */
  const paneContents = new Map<HTMLElement, string>(
    Object.entries(panes).map(([paneId, element]) => [element, paneId]),
  );
  const paneHosts = new Map<string, HTMLElement>();
  const arrangePane = (paneId: string) => {
    const host = paneHosts.get(paneId) ?? parking;
    for (const [element, shownIn] of paneContents) {
      if (shownIn !== paneId) continue;
      const isTabs = element.dataset["workspaceContent"] === TAB_PANE_CONTENT;
      moveInto(host, element, isTabs && host !== parking ? host.firstChild : null);
    }
  };

  const arrangeTabs = () => {
    for (const [element, place] of tabs) {
      moveInto(tabHosts.get(place) ?? parkingFor(element, parking), element);
    }
    moved();
  };

  return {
    titlebar: create("titlebar"),
    parking,
    pane: (paneId) => panes[paneId],
    placePane: (paneId, host) => {
      paneHosts.set(paneId, host);
      arrangePane(paneId);
      return () => {
        // The Workspace mounts a pane again when it nests it in another split.
        if (paneHosts.get(paneId) !== host) return;
        paneHosts.delete(paneId);
        arrangePane(paneId);
      };
    },
    createChat: () => create("chat"),
    createTabPane: () => create(TAB_PANE_CONTENT),
    showPane: (paneId, element) => {
      paneContents.set(element, paneId);
      arrangePane(paneId);
      moved();
      return () => {
        if (paneContents.get(element) === paneId) paneContents.delete(element);
      };
    },
    markChat: (element, { focused, covered, behindTab }) => {
      element.dataset["chatPane"] = focused ? "focused" : "unfocused";
      element.toggleAttribute("data-behind-tab", behindTab);
      element.inert = covered || behindTab;
    },
    createTab: () => create("tab"),
    showTab: (place, element) => {
      tabs.set(element, place);
      arrangeTabs();
      return () => void tabs.delete(element);
    },
    placeTabs: (place, host) => {
      tabHosts.set(place, host);
      arrangeTabs();
      return () => {
        if (tabHosts.get(place) !== host) return;
        tabHosts.delete(place);
        arrangeTabs();
      };
    },
    discard: (element) => {
      for (const tab of tabs.keys()) {
        if (tab !== element && element.contains(tab)) moveInto(parkingFor(tab, parking), tab);
      }
      element.remove();
    },
    onMoved: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    moved,
  };
}
