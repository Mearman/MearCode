import type { WORKSPACE_PANES } from "@t3tools/client-runtime/workspace-layout";

export type WorkspacePaneId = (typeof WORKSPACE_PANES)[keyof typeof WORKSPACE_PANES];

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
  /** Puts a pane's content in `host` until the returned function takes it out. */
  readonly placePane: (paneId: WorkspacePaneId, host: HTMLElement) => () => void;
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

/**
 * Moves an element without removing it first where the browser can, which keeps its scroll
 * positions, its focus and the pages of its frames.
 */
function moveInto(parent: HTMLElement, element: HTMLElement) {
  if (element.parentNode === parent) return;
  if (movesKeepState(parent) && parent.isConnected && element.isConnected) {
    parent.moveBefore(element, null);
  } else {
    parent.append(element);
  }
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
    chat: create("chat"),
    panel: create("panel"),
    terminal: create("terminal"),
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
      moveInto(host, panes[paneId]);
      return () => {
        // The Workspace mounts a pane again when it nests it in another split.
        if (panes[paneId].parentNode === host) moveInto(parking, panes[paneId]);
      };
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
