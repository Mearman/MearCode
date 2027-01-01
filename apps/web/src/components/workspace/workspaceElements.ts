import { isHTMLElementOfAnyWindow } from "~/lib/ownerWindow";

/** The panes a window has one of. Its chats have elements of their own. */
export type WorkspacePaneId = "panel" | "terminal";

/**
 * The elements a window's content is drawn into. React draws each part once, into an element this
 * owns, and the window's Workspace says where that element goes. So a split, a move or a change of
 * thread never mounts the content again.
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
  /** Says which pane a chat's element is in. */
  readonly showChat: (paneId: string, element: HTMLElement) => () => void;
  /** Marks the chat the user is in, for area focus, and takes a covered one out of reach. */
  readonly markChat: (
    element: HTMLElement,
    state: { readonly focused: boolean; readonly covered: boolean },
  ) => void;
  /** An element for one tab's content, which goes wherever the tab's place is. */
  readonly createTab: () => HTMLElement;
  /** Says which tab an element draws. It stays where it is when it draws another one. */
  readonly showTab: (tabId: string, element: HTMLElement) => () => void;
  /** Where the panel draws the tabs that are in the panel's own pane. */
  readonly placePanelTabs: (host: HTMLElement) => () => void;
  /** Where a tab that left the panel's pane draws. */
  readonly placeTab: (tabId: string, host: HTMLElement) => () => void;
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

function keepState(element: HTMLElement) {
  const scrolled = Array.from(element.querySelectorAll("*")).flatMap((node) => {
    const { scrollTop: top, scrollLeft: left } = node;
    if (top === 0 && left === 0) return [];
    return [{ node, top, left, atEnd: top > 0 && node.scrollHeight - node.clientHeight - top < 2 }];
  });
  const { activeElement } = element.ownerDocument;
  keptStates.set(element, {
    scrolled,
    focused: element.contains(activeElement) ? activeElement : null,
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
  const { focused } = kept;
  if (
    focused !== null &&
    focused !== element.ownerDocument.activeElement &&
    isHTMLElementOfAnyWindow(focused)
  ) {
    focused.focus({ preventScroll: true });
  }
}

/**
 * Moves an element without removing it first where the browser can, which keeps its focus and the
 * pages of its frames. Its scroll positions are put back, and elsewhere its focus too.
 */
function moveInto(parent: HTMLElement, element: HTMLElement) {
  if (element.parentNode === parent) return;
  if (element.isConnected && !element.parentElement?.hidden) keepState(element);
  if (movesKeepState(parent) && parent.isConnected && element.isConnected) {
    parent.moveBefore(element, null);
  } else {
    parent.append(element);
  }
  if (parent.isConnected && !parent.hidden) restoreState(element);
}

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
  const panes: Record<WorkspacePaneId, HTMLElement> = {
    panel: create("panel"),
    terminal: create("terminal"),
  };
  const paneContents = new Map<string, HTMLElement>(Object.entries(panes));
  const paneHosts = new Map<string, HTMLElement>();
  const arrangePane = (paneId: string) => {
    const content = paneContents.get(paneId);
    if (content !== undefined) moveInto(paneHosts.get(paneId) ?? parking, content);
  };

  const tabs = new Map<string, HTMLElement>();
  const tabPlaces = new Map<string, HTMLElement>();
  let panelTabs: HTMLElement | null = null;
  const listeners = new Set<() => void>();
  const moved = () => {
    for (const listener of listeners) listener();
  };
  const arrangeTabs = () => {
    for (const [tabId, element] of tabs) {
      moveInto(tabPlaces.get(tabId) ?? panelTabs ?? parking, element);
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
    showChat: (paneId, element) => {
      paneContents.set(paneId, element);
      arrangePane(paneId);
      moved();
      return () => {
        if (paneContents.get(paneId) === element) paneContents.delete(paneId);
      };
    },
    markChat: (element, { focused, covered }) => {
      element.dataset["chatPane"] = focused ? "focused" : "unfocused";
      element.inert = covered;
    },
    createTab: () => create("tab"),
    showTab: (tabId, element) => {
      tabs.set(tabId, element);
      arrangeTabs();
      return () => void tabs.delete(tabId);
    },
    placePanelTabs: (host) => {
      panelTabs = host;
      arrangeTabs();
      return () => {
        panelTabs = null;
        arrangeTabs();
      };
    },
    placeTab: (tabId, host) => {
      tabPlaces.set(tabId, host);
      arrangeTabs();
      return () => {
        tabPlaces.delete(tabId);
        arrangeTabs();
      };
    },
    onMoved: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    moved,
  };
}
