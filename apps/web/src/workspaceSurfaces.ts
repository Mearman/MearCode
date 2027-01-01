import {
  isChatPaneId,
  type ShownPage,
  WORKSPACE_PANES,
  type WorkspaceSurface,
  workspaceTabId,
  workspaceTabsets,
} from "@t3tools/client-runtime/workspace-layout";
import { EnvironmentId, ProjectId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useState } from "react";
import { useShallow } from "zustand/react/shallow";

import {
  type RightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "./rightPanelStore";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "./terminalUiStateStore";
import { useWorkspaceLayoutStore } from "./workspaceLayoutStore";

/** What a panel tab shows, without the panel's own requests to it such as a line to reveal. */
function workspaceSurface(surface: RightPanelSurface): WorkspaceSurface {
  switch (surface.kind) {
    case "diff":
    case "pull-requests":
    case "subagents":
      return { kind: surface.kind };
    case "files": {
      const { kind, folderTrail } = surface;
      return { kind, ...(folderTrail === undefined ? {} : { folderTrail }) };
    }
    case "file": {
      const { kind, relativePath, attachment, tabMode, folderTrail } = surface;
      return {
        kind,
        relativePath,
        ...(attachment === undefined ? {} : { attachment }),
        ...(tabMode === undefined ? {} : { tabMode }),
        ...(folderTrail === undefined ? {} : { folderTrail }),
      };
    }
    case "preview":
      return surface.resourceId === null
        ? { kind: surface.kind }
        : { kind: surface.kind, tabId: surface.resourceId };
    case "device":
      return surface.target === undefined
        ? { kind: surface.kind }
        : { kind: surface.kind, target: surface.target };
    case "terminal":
      return { kind: surface.kind, terminalId: surface.resourceId };
    case "pull-request": {
      const { kind, environmentId, projectId, host, repository, number, url, detailTab } = surface;
      return {
        kind,
        projectId: ProjectId.make(projectId),
        repository,
        number,
        ...(environmentId === undefined
          ? {}
          : { environmentId: EnvironmentId.make(environmentId) }),
        ...(host === undefined ? {} : { host }),
        ...(url === undefined ? {} : { url }),
        ...(detailTab === undefined ? {} : { detailTab }),
      };
    }
    case "issue": {
      const { kind, environmentId, projectId, tracker, host, scope, key, url } = surface;
      return {
        kind,
        projectId: ProjectId.make(projectId),
        tracker,
        scope,
        key,
        ...(environmentId === undefined
          ? {}
          : { environmentId: EnvironmentId.make(environmentId) }),
        ...(host === undefined ? {} : { host }),
        ...(url === undefined ? {} : { url }),
      };
    }
    case "thread":
      return { kind: surface.kind, threadId: surface.threadId };
    case "linked-thread": {
      const { kind, viaEnvironmentId, environmentId, threadId, label, title } = surface;
      return { kind, viaEnvironmentId, environmentId, threadId, label, title };
    }
    case "workflow-run": {
      const { kind, environmentId, runId, title } = surface;
      return {
        kind,
        environmentId: EnvironmentId.make(environmentId),
        runId: RunId.make(runId),
        title,
      };
    }
  }
}

const terminalSurface = (terminalId: string): WorkspaceSurface => ({
  kind: "terminal",
  terminalId,
});

/** The id of a panel tab in the window's layout. */
export const panelTabId = (
  { environmentId, threadId }: ScopedThreadRef,
  surface: RightPanelSurface,
): string => workspaceTabId({ environmentId, threadId, surface: workspaceSurface(surface) });

/** What a thread has open beside and below its chat, as the window's layout takes it. */
export function useShownPage(threadRef: ScopedThreadRef): ShownPage {
  const panel = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, threadRef),
  );
  const drawer = useTerminalUiStateStore((state) =>
    selectThreadTerminalUiState(state.terminalUiStateByThreadKey, threadRef),
  );
  const selected = panel.surfaces.find(({ id }) => id === panel.activeSurfaceId);
  return {
    thread: { environmentId: threadRef.environmentId, threadId: threadRef.threadId },
    panel: {
      surfaces: panel.surfaces.map(workspaceSurface),
      selected: selected && workspaceSurface(selected),
      open: panel.isOpen,
      maximized: panel.maximized === true,
    },
    terminal: {
      surfaces: drawer.terminalIds.map(terminalSurface),
      selected:
        drawer.activeTerminalId === "" ? undefined : terminalSurface(drawer.activeTerminalId),
      open: drawer.terminalOpen,
    },
  };
}

/** A tab's content on screen. `key` stays with the content, not with the tab. */
interface ShownTab {
  readonly key: number;
  readonly tabId: string;
  readonly surface: RightPanelSurface;
}

interface ShownTabs {
  readonly tabs: ReadonlyArray<ShownTab>;
  readonly lastKey: number;
}

/**
 * The tabs that draw, with React keys. The next tab selected in the panel, also by opening another
 * thread, takes over the content of the last one, so a browser stays connected and a list stays
 * where it is. Content that left for a pane of its own keeps its key, and the panel starts anew.
 */
export function useShownTabs(
  threadRef: ScopedThreadRef,
  selected: RightPanelSurface | null,
  moved: ReadonlyArray<RightPanelSurface>,
): ReadonlyArray<ShownTab> {
  const [shown, setShown] = useState<ShownTabs>({ tabs: [], lastKey: 0 });
  const surfaces = [...(selected === null ? [] : [selected]), ...moved];
  const tabIds = surfaces.map((surface) => panelTabId(threadRef, surface));
  const isSame =
    shown.tabs.length === surfaces.length &&
    shown.tabs.every(
      ({ tabId, surface }, index) => tabId === tabIds[index] && surface === surfaces[index],
    );
  if (isSame) return shown.tabs;
  let { lastKey } = shown;
  const left = shown.tabs.filter(({ tabId }) => !tabIds.includes(tabId));
  const tabs = surfaces.map((surface, index) => {
    const tabId = tabIds[index]!;
    const own = shown.tabs.find((tab) => tab.tabId === tabId);
    const takenOver = surface === selected ? left[0] : undefined;
    return { key: (own ?? takenOver)?.key ?? ++lastKey, tabId, surface };
  });
  setShown({ tabs, lastKey });
  return tabs;
}

interface PlacedPanelTabs {
  /** The tabs in the panel's own pane. */
  readonly surfaces: ReadonlyArray<RightPanelSurface>;
  readonly selected: RightPanelSurface | null;
  /** The tabs shown in panes of their own. */
  readonly moved: ReadonlyArray<RightPanelSurface>;
}

const NOTHING_MOVED: ReadonlyArray<RightPanelSurface> = [];
const isHomePane = (id: string): boolean =>
  isChatPaneId(id) || id === WORKSPACE_PANES.panel || id === WORKSPACE_PANES.terminal;

/** Splits a thread's panel tabs into those the panel shows and those its window moved elsewhere. */
export function usePlacedPanelTabs(
  windowId: string | undefined,
  threadRef: ScopedThreadRef,
  surfaces: ReadonlyArray<RightPanelSurface>,
  selected: RightPanelSurface | null,
): PlacedPanelTabs {
  // Empty while every tab is in its own pane, so other changes to the layout render nothing here.
  const [panel, ...away] = useWorkspaceLayoutStore(
    useShallow((state) => {
      const layout = windowId === undefined ? undefined : state.layouts[windowId];
      if (layout === undefined) return [];
      const tabsets = workspaceTabsets(layout);
      const others = tabsets.filter(({ id }) => !isHomePane(id));
      const home = tabsets.find(({ id }) => id === WORKSPACE_PANES.panel);
      return home === undefined || others.length === 0 ? [] : [home, ...others];
    }),
  );
  if (panel === undefined) return { surfaces, selected, moved: NOTHING_MOVED };
  const awayIds = away.flatMap(({ tabs }) => tabs.map(({ id }) => id));
  const shownIds = away.map(({ selectedId }) => selectedId);
  const inPanel = surfaces.filter((surface) => !awayIds.includes(panelTabId(threadRef, surface)));
  return {
    surfaces: inPanel,
    selected:
      selected !== null && inPanel.includes(selected)
        ? selected
        : (inPanel.find((surface) => panelTabId(threadRef, surface) === panel.selectedId) ?? null),
    moved: surfaces.filter((surface) => shownIds.includes(panelTabId(threadRef, surface))),
  };
}
