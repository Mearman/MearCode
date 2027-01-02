import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { WORKSPACE_PANES } from "@t3tools/client-runtime/workspace-layout";
import { projectScriptCwd, projectScriptRuntimeEnv } from "@t3tools/shared/projectScripts";
import { resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabelsCopy";
import { useMessages } from "gt-react";
import { memo, type ReactNode, Suspense, useEffect } from "react";
import { useComposerDraftStore } from "../composerDraftStore";
import { lazyPanel } from "../lib/lazyPanel";
import type { TerminalContextSelection } from "../lib/terminalContext";
import { cn } from "~/lib/utils";
import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";
import { useProject, useThreadWorkspace } from "../state/entities";
import { useKnownTerminalSessions, useTerminalDrawerSessions } from "../state/terminalSessions";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { usePaneTabs } from "../workspaceSurfaces";
import { type TerminalTab, useTerminalTabActions } from "./terminal/useTerminalTabActions";
import { tabsPlace, WorkspaceTab } from "./workspace/WorkspaceWindow";
import { resolveTerminalWorktreePath } from "./ChatView.logic";

const ThreadTerminalDrawer = lazyPanel(() => import("./ThreadTerminalDrawer"));
const TerminalTabContent = lazyPanel(async () => ({
  default: (await import("./ThreadTerminalDrawer")).TerminalTabContent,
}));
export const preloadThreadTerminalDrawer = () =>
  Promise.all([ThreadTerminalDrawer.preload(), TerminalTabContent.preload()]);

/** Where a drawer or panel opens new terminals when a script run overrides the thread's own. */
export type PersistentTerminalLaunchContext = {
  readonly cwd: string;
  readonly worktreePath: string | null;
};

interface TerminalLaunchLocationWithEnv {
  readonly cwd: string;
  readonly worktreePath: string | null;
  readonly runtimeEnv: Record<string, string>;
}

interface PersistentThreadTerminalDrawerProps {
  threadRef: ScopedThreadRef;
  active: boolean;
  composerHeight: number;
  /** The drawer's tabs and where they draw. A drawer that is out of sight has no tabs to press. */
  children: ReactNode;
}

/** The drawer of one thread, which keeps its height. */
export const PersistentThreadTerminalDrawer = memo(function PersistentThreadTerminalDrawer({
  threadRef,
  active,
  composerHeight,
  children,
}: PersistentThreadTerminalDrawerProps) {
  const terminalUiState = useTerminalUiStateStore((state) =>
    selectThreadTerminalUiState(state.terminalUiStateByThreadKey, threadRef),
  );
  const visible = active && terminalUiState.terminalOpen;
  const storeSetTerminalHeight = useTerminalUiStateStore((state) => state.setTerminalHeight);

  const hasProject = useThreadProject(threadRef) !== null;
  if (!hasProject || (!terminalUiState.terminalOpen && !active)) return null;

  return (
    <ThreadTerminalDrawer.Ready>
      <div
        inert={!visible}
        className={cn(
          "grid shrink-0 overflow-clip",
          active ? (visible ? "grid-rows-[1fr]" : "grid-rows-[0fr]") : "hidden",
          active &&
            "[[data-panel-animations=true]_&]:transition-[grid-template-rows] [[data-panel-animations=true]_&]:duration-(--panel-animation-duration) [[data-panel-animations=true]_&]:ease-out",
          active && visible && "[[data-panel-animations=true]_&]:starting:grid-rows-[0fr]!",
        )}
      >
        <div className="min-h-0 overflow-clip">
          <ThreadTerminalDrawer
            visible={visible}
            height={terminalUiState.terminalHeight}
            composerHeight={composerHeight}
            onHeightChange={(height) => storeSetTerminalHeight(threadRef, height)}
          >
            {children}
          </ThreadTerminalDrawer>
        </div>
      </div>
    </ThreadTerminalDrawer.Ready>
  );
});

/** The project of a thread, also of one that has not started. */
function useThreadProject(threadRef: ScopedThreadRef) {
  const serverWorkspace = useThreadWorkspace(threadRef);
  const draftThread = useComposerDraftStore((store) => store.getDraftThreadByRef(threadRef));
  return useProject(
    serverWorkspace
      ? scopeProjectRef(threadRef.environmentId, serverWorkspace.projectId)
      : draftThread
        ? scopeProjectRef(draftThread.environmentId, draftThread.projectId)
        : null,
  );
}

interface TerminalTabProps {
  visible: boolean;
  threadRef: ScopedThreadRef;
  surface: TerminalTab;
  launchContext: PersistentTerminalLaunchContext | null;
  keybindings: ResolvedKeybindingsConfig;
  onAddTerminalContext: (selection: TerminalContextSelection) => void;
  splitShortcutLabel?: string | undefined;
  splitVerticalShortcutLabel?: string | undefined;
  newShortcutLabel?: string | undefined;
  closeShortcutLabel?: string | undefined;
}

/** The terminals of one tab, wherever the tab is. */
const PersistentTerminalTab = memo(function PersistentTerminalTab({
  visible,
  threadRef,
  surface,
  launchContext,
  keybindings,
  onAddTerminalContext,
  splitShortcutLabel,
  splitVerticalShortcutLabel,
  newShortcutLabel,
  closeShortcutLabel,
}: TerminalTabProps) {
  const messages = useMessages();
  const serverWorkspace = useThreadWorkspace(threadRef);
  const draftThread = useComposerDraftStore((store) => store.getDraftThreadByRef(threadRef));
  const project = useThreadProject(threadRef);
  const actions = useTerminalTabActions(threadRef, launchContext);
  const isDrawers = useRightPanelStore(
    (state) =>
      !selectThreadRightPanelState(state.byThreadKey, threadRef).surfaces.some(
        ({ id }) => id === surface.id,
      ),
  );
  const knownTerminalSessions = useKnownTerminalSessions({
    environmentId: threadRef.environmentId,
    threadId: threadRef.threadId,
  });
  const threadWorktreePath = serverWorkspace?.worktreePath ?? draftThread?.worktreePath ?? null;
  const activeSummary =
    knownTerminalSessions?.find((session) => session.target.terminalId === surface.activeTerminalId)
      ?.state.summary ?? null;
  const worktreePath = resolveTerminalWorktreePath({
    launchContext,
    summary: activeSummary,
    threadWorktreePath,
  });
  const cwd =
    launchContext?.cwd ??
    activeSummary?.cwd ??
    (project ? projectScriptCwd({ project: { cwd: project.workspaceRoot }, worktreePath }) : null);
  const runtimeEnv = project
    ? projectScriptRuntimeEnv({ project: { cwd: project.workspaceRoot }, worktreePath })
    : {};
  const terminalLabelsById = new Map<string, string>();
  const terminalLaunchLocationsById = new Map<string, TerminalLaunchLocationWithEnv>();
  for (const terminalId of surface.terminalIds) {
    const summary =
      knownTerminalSessions?.find((session) => session.target.terminalId === terminalId)?.state
        .summary ?? null;
    terminalLabelsById.set(terminalId, resolveTerminalSessionLabel(terminalId, summary, messages));
    if (!project) continue;
    const terminalWorktreePath = resolveTerminalWorktreePath({
      launchContext,
      summary,
      threadWorktreePath,
    });
    terminalLaunchLocationsById.set(terminalId, {
      cwd:
        launchContext?.cwd ??
        summary?.cwd ??
        projectScriptCwd({
          project: { cwd: project.workspaceRoot },
          worktreePath: terminalWorktreePath,
        }),
      worktreePath: terminalWorktreePath,
      runtimeEnv: projectScriptRuntimeEnv({
        project: { cwd: project.workspaceRoot },
        worktreePath: terminalWorktreePath,
      }),
    });
  }

  if (!project || !cwd) return null;

  return (
    <Suspense fallback={null}>
      <TerminalTabContent
        owner={isDrawers ? "drawer" : "right-panel"}
        visible={visible}
        threadRef={threadRef}
        threadId={threadRef.threadId}
        cwd={cwd}
        worktreePath={worktreePath}
        runtimeEnv={runtimeEnv}
        terminalIds={surface.terminalIds}
        activeTerminalId={surface.activeTerminalId}
        terminalGroups={[
          {
            id: surface.id,
            terminalIds: surface.terminalIds,
            ...(surface.splitDirection === "vertical"
              ? { splitDirection: "vertical" as const }
              : {}),
          },
        ]}
        activeTerminalGroupId={surface.id}
        onSplitTerminal={() => actions.split(surface)}
        onSplitTerminalVertical={() => actions.split(surface, "vertical")}
        onNewTerminal={() => actions.open(surface)}
        splitShortcutLabel={splitShortcutLabel}
        splitVerticalShortcutLabel={splitVerticalShortcutLabel}
        newShortcutLabel={newShortcutLabel}
        closeShortcutLabel={closeShortcutLabel}
        onActiveTerminalChange={(terminalId) => actions.activate(surface, terminalId)}
        onCloseTerminal={(terminalId, target) => actions.close(surface, terminalId, target)}
        onAddTerminalContext={onAddTerminalContext}
        terminalLabelsById={terminalLabelsById}
        terminalLaunchLocationsById={terminalLaunchLocationsById}
        keybindings={keybindings}
      />
    </Suspense>
  );
});

/** Where a drawer draws its tabs. Each thread has its own drawer, of which one is in sight. */
export const drawerPlace = (threadRef: ScopedThreadRef): string =>
  `${WORKSPACE_PANES.terminal}:${scopedThreadKey(threadRef)}`;

/**
 * Draws the terminals of a thread's tabs, each where its tab is. They are in one list, so a terminal
 * stays mounted when its tab moves between the drawer, the panel and the panes beside the chat.
 */
export function ThreadTerminals({
  threadRef,
  drawerMounted,
  drawerVisible,
  panelMounted,
  panelVisible,
  ...props
}: Omit<TerminalTabProps, "visible" | "surface"> & {
  readonly drawerMounted: boolean;
  readonly drawerVisible: boolean;
  /** False for a thread that is not on screen, of which only the drawer stays mounted. */
  readonly panelMounted: boolean;
  readonly panelVisible: boolean;
}) {
  const panes = usePaneTabs(threadRef);
  const tabs = panes.flatMap(({ windowId, paneId, selected }) => {
    if (selected?.kind !== "terminal") return [];
    const isDrawer = paneId === WORKSPACE_PANES.terminal;
    const isPanel = paneId === WORKSPACE_PANES.panel;
    if (isDrawer ? !drawerMounted : !panelMounted && isPanel) return [];
    return (
      <WorkspaceTab
        key={selected.id}
        windowId={windowId}
        place={isDrawer ? drawerPlace(threadRef) : tabsPlace({ windowId, paneId })}
      >
        <PersistentTerminalTab
          {...props}
          threadRef={threadRef}
          surface={selected}
          visible={isDrawer ? drawerVisible : isPanel ? panelVisible : true}
        />
      </WorkspaceTab>
    );
  });
  return (
    <>
      <DrawerTerminalReconciler threadRef={threadRef} />
      {tabs}
    </>
  );
}

/**
 * Keeps the drawer's terminals as the server lists them. They can be in other panes while the drawer
 * is closed, so this does not wait for it. One that never opened has nothing to follow.
 */
function DrawerTerminalReconciler({ threadRef }: { threadRef: ScopedThreadRef }) {
  const isUsed = useTerminalUiStateStore((state) => {
    const drawer = selectThreadTerminalUiState(state.terminalUiStateByThreadKey, threadRef);
    return drawer.terminalOpen || drawer.terminalIds.length > 0;
  });
  const metadata = useTerminalDrawerSessions(threadRef.environmentId, threadRef.threadId);
  const snapshotId = metadata?.snapshotId;
  const panelSurfaces = useRightPanelStore(
    (state) => selectThreadRightPanelState(state.byThreadKey, threadRef).surfaces,
  );
  const panelTerminalIds = new Set(
    panelSurfaces.flatMap((surface) => (surface.kind === "terminal" ? surface.terminalIds : [])),
  );
  const serverOrderedTerminalIds = (metadata?.sessions ?? []).flatMap(({ target }) =>
    panelTerminalIds.has(target.terminalId) ? [] : [target.terminalId],
  );
  const reconcileTerminalIds = useTerminalUiStateStore((state) => state.reconcileTerminalIds);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- feeds the server's terminal list into the terminal UI store, which owns how local ids follow it
  useEffect(() => {
    if (snapshotId === undefined || !isUsed) return;
    reconcileTerminalIds(threadRef, serverOrderedTerminalIds, snapshotId);
  }, [isUsed, reconcileTerminalIds, serverOrderedTerminalIds, snapshotId, threadRef]);

  return null;
}

/**
 * Panel terminals behind another tab have no viewport to see their session end,
 * so this drops the ones the server stops listing, as the drawer's reconcile does.
 */
export function RightPanelTerminalReconciler({ threadRef }: { threadRef: ScopedThreadRef }) {
  const metadata = useTerminalDrawerSessions(threadRef.environmentId, threadRef.threadId);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- feeds the server's terminal list into the right panel store, which drops panel terminals it no longer lists
  useEffect(() => {
    if (!metadata) return;
    useRightPanelStore.getState().reconcileTerminalSurfaces(
      threadRef,
      metadata.sessions.map((session) => session.target.terminalId),
      metadata.snapshotId,
    );
  }, [metadata, threadRef]);

  return null;
}
