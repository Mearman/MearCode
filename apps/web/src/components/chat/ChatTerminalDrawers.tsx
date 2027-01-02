import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { chatPanes, WORKSPACE_PANES } from "@t3tools/client-runtime/workspace-layout";
import { guestThreads } from "@t3tools/client-runtime/workspace-windows";
import { type ReactNode, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useOwnerWindow } from "../../lib/ownerWindow";
import type { TerminalContextSelection } from "../../lib/terminalContext";
import { usePanelAnimationSettings, usePanelPresence } from "../../panelAnimations";
import { useThreadRefs } from "../../state/entities";
import { useTerminalUiStateStore } from "../../terminalUiStateStore";
import { useWorkspaceLayoutStore } from "../../workspaceLayoutStore";
import {
  MAX_HIDDEN_MOUNTED_TERMINAL_THREADS,
  reconcileMountedTerminalThreadIds,
} from "../ChatView.logic";
import {
  drawerPlace,
  PersistentThreadTerminalDrawer,
  type PersistentTerminalLaunchContext,
  ThreadTerminals,
} from "../PersistentThreadTerminals";
import { TabsPlace, WorkspacePane } from "../workspace/WorkspaceWindow";
import { useWorkspaceWindow } from "../workspace/workspaceWindowContext";

interface ChatTerminalDrawersProps {
  readonly activeThreadKey: string | null;
  readonly activeTerminalOpen: boolean;
  /** While another pane covers the drawer. */
  readonly inert: boolean;
  readonly composerHeight: number;
  readonly launchContext: PersistentTerminalLaunchContext | null;
  /** The panel is drawn for the focused chat, also while it animates closed. */
  readonly panelPresent: boolean;
  readonly panelOpen: boolean;
  /** The tabs of the drawer in sight, above what they show. */
  readonly tabs: ReactNode;
  readonly splitShortcutLabel: string | undefined;
  readonly splitVerticalShortcutLabel: string | undefined;
  readonly newShortcutLabel: string | undefined;
  readonly closeShortcutLabel: string | undefined;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly onAddTerminalContext: (selection: TerminalContextSelection) => void;
}

/**
 * Draws the drawer and the terminals of all the chat's tabs. Drawers of recent threads stay mounted,
 * so that going back finds their sessions as they were. A terminal has one view, so neither a chat in
 * another pane nor one in a window of its own has its drawer mounted here.
 */
export function ChatTerminalDrawers(props: ChatTerminalDrawersProps) {
  const { activeThreadKey } = props;
  const workspaceWindow = useWorkspaceWindow();
  const focused = workspaceWindow?.chat.focused !== false;
  const openTerminalThreadKeys = useTerminalUiStateStore(
    useShallow((state) =>
      Object.entries(state.terminalUiStateByThreadKey).flatMap(
        ([nextThreadKey, nextTerminalUiState]) =>
          nextTerminalUiState.terminalOpen ? [nextThreadKey] : [],
      ),
    ),
  );
  const serverThreadRefs = useThreadRefs();
  const serverThreadKeys = serverThreadRefs.map(scopedThreadKey);
  const draftThreadsByThreadKey = useComposerDraftStore((store) => store.draftThreadsByThreadKey);
  const draftThreadKeys = Object.values(draftThreadsByThreadKey).map((draftThread) =>
    scopedThreadKey(scopeThreadRef(draftThread.environmentId, draftThread.threadId)),
  );
  const { active: panelAnimationsActive, durationMs: panelAnimationDurationMs } =
    usePanelAnimationSettings();
  const activeTerminalDrawerPresence = usePanelPresence(
    Boolean(activeThreadKey && props.activeTerminalOpen),
    true,
    panelAnimationsActive && focused,
    activeThreadKey,
    panelAnimationDurationMs,
  );
  const [mountedTerminalThreadKeys, setMountedTerminalThreadKeys] = useState<string[]>([]);
  const inMainWindow = useOwnerWindow() === window;
  // Another pane's chat mounts its own, as one does that has tabs in another window.
  const layouts = useWorkspaceLayoutStore((state) => state.layouts);
  const drawnElsewhere = new Set(
    Object.values(layouts)
      .flatMap((layout) => [
        ...chatPanes(layout).flatMap(({ tab }) => (tab ? [tab.data] : [])),
        ...guestThreads(layout),
      ])
      .map(scopedThreadKey),
  );
  const existingOpenTerminalThreadKeys = (() => {
    if (!inMainWindow) return [];
    const existingThreadKeys = new Set<string>([...serverThreadKeys, ...draftThreadKeys]);
    return openTerminalThreadKeys.filter(
      (nextThreadKey) =>
        existingThreadKeys.has(nextThreadKey) &&
        (nextThreadKey === activeThreadKey || !drawnElsewhere.has(nextThreadKey)),
    );
  })();
  const reconciledMountedTerminalThreadKeys = reconcileMountedTerminalThreadIds({
    currentThreadIds: mountedTerminalThreadKeys,
    openThreadIds: existingOpenTerminalThreadKeys,
    activeThreadId: activeThreadKey,
    activeThreadTerminalOpen: activeTerminalDrawerPresence.present,
    maxHiddenThreadCount: MAX_HIDDEN_MOUNTED_TERMINAL_THREADS,
  });
  if (
    reconciledMountedTerminalThreadKeys.length !== mountedTerminalThreadKeys.length ||
    reconciledMountedTerminalThreadKeys.some(
      (threadKey, index) => threadKey !== mountedTerminalThreadKeys[index],
    )
  ) {
    setMountedTerminalThreadKeys(reconciledMountedTerminalThreadKeys);
  }
  const mountedTerminalThreadRefs = mountedTerminalThreadKeys.flatMap((mountedThreadKey) => {
    const mountedThreadRef = parseScopedThreadKey(mountedThreadKey);
    return mountedThreadRef ? [{ key: mountedThreadKey, threadRef: mountedThreadRef }] : [];
  });

  const isActive = (key: string) => focused && key === activeThreadKey;
  const activeThreadRef = activeThreadKey === null ? null : parseScopedThreadKey(activeThreadKey);
  const isActiveMounted = mountedTerminalThreadRefs.some(({ key }) => key === activeThreadKey);
  // The active thread can have terminals in other panes without ever opening its drawer.
  const terminalThreads =
    activeThreadRef === null || activeThreadKey === null || isActiveMounted
      ? mountedTerminalThreadRefs
      : [...mountedTerminalThreadRefs, { key: activeThreadKey, threadRef: activeThreadRef }];
  return (
    <>
      <WorkspacePane
        paneId="terminal"
        window={workspaceWindow}
        className={focused ? "flex min-w-0 flex-1 flex-col" : "hidden"}
        inert={props.inert}
      >
        {mountedTerminalThreadRefs.map(({ key, threadRef }) => (
          <PersistentThreadTerminalDrawer
            key={key}
            threadRef={threadRef}
            active={isActive(key)}
            composerHeight={key === activeThreadKey ? props.composerHeight : 0}
          >
            {isActive(key) ? props.tabs : null}
            <div
              data-tab-pane={WORKSPACE_PANES.terminal}
              className="relative flex min-h-0 w-full flex-1 flex-col"
            >
              <TabsPlace place={drawerPlace(threadRef)} />
            </div>
          </PersistentThreadTerminalDrawer>
        ))}
      </WorkspacePane>
      {terminalThreads.map(({ key, threadRef }) => (
        <ThreadTerminals
          key={key}
          threadRef={threadRef}
          drawerMounted={key !== activeThreadKey || isActiveMounted}
          drawerVisible={isActive(key) && props.activeTerminalOpen}
          panelMounted={isActive(key) && props.panelPresent}
          panelVisible={props.panelOpen}
          launchContext={key === activeThreadKey ? props.launchContext : null}
          keybindings={props.keybindings}
          onAddTerminalContext={props.onAddTerminalContext}
          splitShortcutLabel={props.splitShortcutLabel}
          splitVerticalShortcutLabel={props.splitVerticalShortcutLabel}
          newShortcutLabel={props.newShortcutLabel}
          closeShortcutLabel={props.closeShortcutLabel}
        />
      ))}
    </>
  );
}
