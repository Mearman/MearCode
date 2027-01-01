import { type ReactNode, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  type TabNode,
  Workspace,
  type WorkspaceImperativeHandle,
  type WorkspaceModel,
  type WorkspaceNode,
} from "react-resizable-panels";

interface PlacedTab {
  readonly id: string;
  readonly windowId: string;
  readonly visible: boolean;
}

const styles = {
  tabset: { display: "flex", flexDirection: "column", height: "100%" },
  tabPanels: { flex: 1, minHeight: 0 },
  tabContent: { height: "100%" },
} as const;

/**
 * Workspaces that share tabs. Each tab's content is drawn once, into an element this owns, and the
 * Workspace that holds the tab shows that element. So React keeps the content mounted wherever the
 * tab goes, which a Workspace alone does only for moves within itself.
 */
export function createWorkspaceTabs(windows: Readonly<Record<string, ReadonlyArray<string>>>) {
  const tab = (id: string): TabNode => ({ id, title: id, data: undefined });
  let models: Readonly<Record<string, WorkspaceModel>> = Object.fromEntries(
    Object.entries(windows).map(([windowId, ids]) => [
      windowId,
      {
        version: 1,
        root: {
          type: "tabset",
          id: `${windowId}-tabs`,
          tabs: ids.map(tab),
          selectedId: ids[0],
          keepWhenEmpty: true,
        },
      },
    ]),
  );
  const handles = new Map<string, WorkspaceImperativeHandle>();
  const listeners = new Set<() => void>();
  const elements = new Map<string, HTMLElement>();

  const placedTabs = (layouts: typeof models): ReadonlyArray<PlacedTab> =>
    Object.entries(layouts).flatMap(([windowId, { root }]) => {
      const visit = (node: WorkspaceNode): ReadonlyArray<PlacedTab> =>
        node.type === "split"
          ? node.children.flatMap(visit)
          : node.tabs.map(({ id }) => ({ id, windowId, visible: node.selectedId === id }));
      return visit(root);
    });

  const elementOf = (tabId: string): HTMLElement => {
    const known = elements.get(tabId);
    if (known) return known;
    const element = document.createElement("div");
    element.style.height = "100%";
    elements.set(tabId, element);
    return element;
  };

  function Slot({ tabId }: { readonly tabId: string }) {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
      const slot = ref.current;
      if (slot === null) return;
      const element = elementOf(tabId);
      slot.append(element);
      return () => {
        // The Workspace the tab went to may have taken the element already.
        if (element.parentNode === slot) element.remove();
      };
    }, [tabId]);
    return <div ref={ref} style={{ height: "100%" }} />;
  }
  const renderSlot = (node: TabNode) => <Slot tabId={node.id} />;

  function WindowWorkspace({ id }: { readonly id: string }) {
    return (
      <Workspace
        id={id}
        dragGroup="mearcode"
        defaultModel={models[id]!}
        renderTabContent={renderSlot}
        onModelChanged={(model) => {
          models = { ...models, [id]: model };
          for (const listener of listeners) listener();
        }}
        workspaceRef={(handle) => {
          if (handle) handles.set(id, handle);
          else handles.delete(id);
        }}
        style={{ width: 400, height: 300 }}
        styles={styles}
      />
    );
  }

  /** Draws every tab. Render it once, outside the Workspaces. */
  function Tabs({ children }: { readonly children: (tab: PlacedTab) => ReactNode }) {
    const layouts = useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => models,
    );
    // A stable order, so a move is not also a reorder of these portals.
    return placedTabs(layouts)
      .toSorted((left, right) => left.id.localeCompare(right.id))
      .map((placed) => createPortal(children(placed), elementOf(placed.id), placed.id));
  }

  return {
    WindowWorkspace,
    Tabs,
    elementOf,
    handle: (windowId: string) => handles.get(windowId)!,
    model: (windowId: string) => models[windowId]!,
    tabIds: (windowId: string) =>
      placedTabs(models)
        .filter((placed) => placed.windowId === windowId)
        .map(({ id }) => id),
  };
}

/** The middle of an element, in the coordinates of the browser page that shows it. */
export function pagePoint(element: Element): { readonly x: number; readonly y: number } {
  const { left, top, width, height } = element.getBoundingClientRect();
  // Vitest shows a test in an iframe; a window the test opened has none.
  const frame = element.ownerDocument.defaultView?.frameElement?.getBoundingClientRect();
  return { x: (frame?.left ?? 0) + left + width / 2, y: (frame?.top ?? 0) + top + height / 2 };
}
