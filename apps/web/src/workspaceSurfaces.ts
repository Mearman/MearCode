import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isHomePaneId,
  shownTabId,
  type ShownPage,
  threadTabs,
  WORKSPACE_PANES,
  type WorkspaceLayout,
  type WorkspaceSurface,
  workspaceTabId,
  workspaceTabsets,
  type WorkspaceThread,
} from "@t3tools/client-runtime/workspace-layout";
import { EnvironmentId, ProjectId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { use, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { ShownLayoutContext } from "./components/workspace/workspaceWindowContext";
import {
  type RightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "./rightPanelStore";
import {
  drawerTerminalSurfaces,
  selectThreadTerminalUiState,
  useTerminalUiStateStore,
} from "./terminalUiStateStore";
import { readArrangement } from "./workspaceLayoutStore";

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

/** The id of a panel tab in the window's layout. */
export const panelTabId = (
  { environmentId, threadId }: ScopedThreadRef,
  surface: RightPanelSurface,
): string => workspaceTabId({ environmentId, threadId, surface: workspaceSurface(surface) });

type PanelState = ReturnType<typeof selectThreadRightPanelState>;
type DrawerState = ReturnType<typeof selectThreadTerminalUiState>;

function shownPage(thread: WorkspaceThread, panel: PanelState, drawer: DrawerState): ShownPage {
  const active = panel.surfaces.find(({ id }) => id === panel.activeSurfaceId);
  const terminals = drawerTerminalSurfaces(drawer);
  const activeTerminal = terminals.find(({ terminalIds }) =>
    terminalIds.includes(drawer.activeTerminalId),
  );
  return {
    thread: { environmentId: thread.environmentId, threadId: thread.threadId },
    panel: {
      surfaces: panel.surfaces.map(workspaceSurface),
      selected: active && workspaceSurface(active),
      open: panel.isOpen,
      maximized: panel.maximized === true,
    },
    terminal: {
      surfaces: terminals.map(workspaceSurface),
      selected: activeTerminal && workspaceSurface(activeTerminal),
      open: drawer.terminalOpen,
    },
    arrangement: () => readArrangement(thread),
  };
}

const refOf = ({ environmentId, threadId }: WorkspaceThread): ScopedThreadRef =>
  scopeThreadRef(environmentId, threadId);

const readPanel = (thread: WorkspaceThread) =>
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refOf(thread));
const readDrawer = (thread: WorkspaceThread) =>
  selectThreadTerminalUiState(
    useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
    refOf(thread),
  );

/** What a thread has open beside and below its chat, as the window's layout takes it. */
export const readShownPage = (thread: WorkspaceThread): ShownPage =>
  shownPage(thread, readPanel(thread), readDrawer(thread));

/** As `readShownPage`, for the chats a window draws. */
export function useShownPages(threads: ReadonlyArray<WorkspaceThread>): ReadonlyArray<ShownPage> {
  const panels = useRightPanelStore(
    useShallow((state) =>
      threads.map((thread) => selectThreadRightPanelState(state.byThreadKey, refOf(thread))),
    ),
  );
  const drawers = useTerminalUiStateStore(
    useShallow((state) =>
      threads.map((thread) =>
        selectThreadTerminalUiState(state.terminalUiStateByThreadKey, refOf(thread)),
      ),
    ),
  );
  return threads.map((thread, index) => shownPage(thread, panels[index]!, drawers[index]!));
}

/** A pane with tabs of one chat. */
export interface PaneTabs {
  readonly paneId: string;
  readonly surfaces: ReadonlyArray<RightPanelSurface>;
  /** Null while the pane shows the chat itself, or nothing. */
  readonly selected: RightPanelSurface | null;
}

/** The panes that have tabs of a chat, always with the panel and the drawer, by the window's layout. */
export function paneTabs(
  layout: WorkspaceLayout | undefined,
  threadRef: ScopedThreadRef,
  panel: PanelState,
  drawer: DrawerState,
): ReadonlyArray<PaneTabs> {
  const terminals = drawerTerminalSurfaces(drawer);
  const open = new Map(
    [...panel.surfaces, ...terminals].map((surface) => [panelTabId(threadRef, surface), surface]),
  );
  const unplaced = new Map(open);
  const placed = workspaceTabsetsOf(layout).map((tabset) => {
    const surfaces = threadTabs(tabset, threadRef).flatMap(({ id }) => {
      const surface = open.get(id);
      unplaced.delete(id);
      return surface === undefined ? [] : [surface];
    });
    const shown = shownTabId(tabset, threadRef);
    const selected = shown === undefined ? null : (open.get(shown) ?? null);
    return { paneId: tabset.id, surfaces, selected };
  });
  const home = (
    paneId: string,
    own: ReadonlyArray<RightPanelSurface>,
    active: RightPanelSurface | undefined,
  ): PaneTabs => {
    const pane = placed.find((candidate) => candidate.paneId === paneId);
    const added = own.filter((surface) => unplaced.has(panelTabId(threadRef, surface)));
    const surfaces = [...(pane?.surfaces ?? []), ...added];
    return {
      paneId,
      // The same list while nothing was moved, so that nothing draws again for it.
      surfaces:
        surfaces.length === own.length && surfaces.every((surface, at) => surface === own[at])
          ? own
          : surfaces,
      selected:
        active !== undefined && added.includes(active)
          ? active
          : (pane?.selected ?? surfaces[0] ?? null),
    };
  };
  return [
    home(
      WORKSPACE_PANES.panel,
      panel.surfaces,
      panel.surfaces.find(({ id }) => id === panel.activeSurfaceId),
    ),
    home(
      WORKSPACE_PANES.terminal,
      terminals,
      terminals.find(({ terminalIds }) => terminalIds.includes(drawer.activeTerminalId)),
    ),
    ...placed.filter(({ paneId, surfaces }) => !isHomePaneId(paneId) && surfaces.length > 0),
  ];
}

const workspaceTabsetsOf = (layout: WorkspaceLayout | undefined) =>
  layout === undefined ? [] : workspaceTabsets(layout);

/** As `paneTabs`, for a window by its id. */
export const readPaneTabs = (
  layout: WorkspaceLayout | undefined,
  threadRef: ScopedThreadRef,
): ReadonlyArray<PaneTabs> =>
  paneTabs(layout, threadRef, readPanel(threadRef), readDrawer(threadRef));

/**
 * As `paneTabs`, for what the window draws. `panel` is the panel's state as it is drawn, which
 * outlives the thread's own while the panel animates closed.
 */
export function usePaneTabs(
  threadRef: ScopedThreadRef,
  panel: PanelState | null = null,
): ReadonlyArray<PaneTabs> {
  const layout = use(ShownLayoutContext);
  const own = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, threadRef),
  );
  const drawer = useTerminalUiStateStore((state) =>
    selectThreadTerminalUiState(state.terminalUiStateByThreadKey, threadRef),
  );
  return paneTabs(layout, threadRef, panel ?? own, drawer);
}

/** Whether the terminals of a tab are the drawer's own, wherever the tab is. */
export const isDrawerTerminal = (threadRef: ScopedThreadRef, surface: RightPanelSurface): boolean =>
  surface.kind === "terminal" && !readPanel(threadRef).surfaces.some(({ id }) => id === surface.id);

/** What one pane draws. `key` stays with the content, not with the tab. */
export interface PaneContent extends PaneTabs {
  readonly key: number;
}

/**
 * The panes of a chat that draw, with React keys. The next tab selected in a pane, also by opening
 * another thread, takes over the content of the last one, so a browser stays connected and a list
 * stays where it is. The content of a tab that moves goes with it, and the pane it left starts anew.
 */
export function usePaneContents(
  threadRef: ScopedThreadRef,
  panes: ReadonlyArray<PaneTabs>,
): ReadonlyArray<PaneContent> {
  const [shown, setShown] = useState<{
    readonly contents: ReadonlyArray<PaneContent & { readonly tabId: string | null }>;
    readonly lastKey: number;
  }>({ contents: [], lastKey: 0 });
  const tabIds = panes.map(({ selected }) =>
    selected === null ? null : panelTabId(threadRef, selected),
  );
  const isSame =
    shown.contents.length === panes.length &&
    shown.contents.every(
      (content, index) =>
        content.tabId === tabIds[index] &&
        content.paneId === panes[index]?.paneId &&
        content.selected === panes[index]?.selected &&
        content.surfaces === panes[index]?.surfaces,
    );
  if (isSame) return shown.contents;
  const used = new Set<number>();
  const keyOf = (find: (last: (typeof shown.contents)[number]) => boolean) => {
    const key = shown.contents.find((last) => !used.has(last.key) && find(last))?.key;
    if (key !== undefined) used.add(key);
    return key;
  };
  const own = tabIds.map((tabId) =>
    tabId === null ? undefined : keyOf((last) => last.tabId === tabId),
  );
  const kept = panes.map(
    ({ paneId }, index) => own[index] ?? keyOf((last) => last.paneId === paneId),
  );
  const contents = panes.map((pane, index) => {
    const added = kept.slice(0, index + 1).filter((key) => key === undefined).length;
    return { ...pane, tabId: tabIds[index] ?? null, key: kept[index] ?? shown.lastKey + added };
  });
  setShown({
    contents,
    lastKey: shown.lastKey + kept.filter((key) => key === undefined).length,
  });
  return contents;
}
