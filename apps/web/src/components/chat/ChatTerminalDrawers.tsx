import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useOwnerWindow } from "../../lib/ownerWindow";
import type { TerminalContextSelection } from "../../lib/terminalContext";
import { usePanelAnimationSettings, usePanelPresence } from "../../panelAnimations";
import { useThreadRefs } from "../../state/entities";
import { useTerminalUiStateStore } from "../../terminalUiStateStore";
import { useShownChats } from "../../workspaceLayoutStore";
import { useThreadPopoutStore } from "../../threadPopoutStore";
import {
  MAX_HIDDEN_MOUNTED_TERMINAL_THREADS,
  reconcileMountedTerminalThreadIds,
} from "../ChatView.logic";
import {
  PersistentThreadTerminalDrawer,
  type PersistentTerminalLaunchContext,
} from "../PersistentThreadTerminals";
import { WorkspacePane } from "../workspace/WorkspaceWindow";
import { useWorkspaceWindow } from "../workspace/workspaceWindowContext";

interface ChatTerminalDrawersProps {
  readonly activeThreadKey: string | null;
  readonly activeTerminalOpen: boolean;
  /** While another pane covers the drawer. */
  readonly inert: boolean;
  readonly composerHeight: number;
  readonly launchContext: PersistentTerminalLaunchContext | null;
  readonly onTerminalOpenChange: (open: boolean) => void;
  readonly toggleShortcutLabel: string | undefined;
  readonly splitShortcutLabel: string | undefined;
  readonly splitVerticalShortcutLabel: string | undefined;
  readonly newShortcutLabel: string | undefined;
  readonly closeShortcutLabel: string | undefined;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly onAddTerminalContext: (selection: TerminalContextSelection) => void;
}

/**
 * Keeps terminal drawers mounted for recently open threads, so switching back to one finds its
 * sessions as they were. A terminal has one view: a thread in its own window is mounted there
 * only, so the main window drops its drawer and a pop-out keeps no drawer but its own. The window's
 * one drawer shows the focused chat's, and every chat on screen keeps its own mounted there.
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
  // Another pane's chat mounts its own.
  const chatsElsewhere = useShownChats()
    .map(scopedThreadKey)
    .filter((key) => key !== activeThreadKey);
  const poppedOutThreadKeys = useThreadPopoutStore(
    useShallow((state) => state.popouts.map((popout) => popout.key)),
  );
  const existingOpenTerminalThreadKeys = (() => {
    if (!inMainWindow) return [];
    const existingThreadKeys = new Set<string>([...serverThreadKeys, ...draftThreadKeys]);
    return openTerminalThreadKeys.filter(
      (nextThreadKey) =>
        existingThreadKeys.has(nextThreadKey) &&
        !poppedOutThreadKeys.includes(nextThreadKey) &&
        !chatsElsewhere.includes(nextThreadKey),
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

  const drawers = mountedTerminalThreadRefs.map(
    ({ key: mountedThreadKey, threadRef: mountedThreadRef }) => (
      <PersistentThreadTerminalDrawer
        key={mountedThreadKey}
        threadRef={mountedThreadRef}
        threadId={mountedThreadRef.threadId}
        active={focused && mountedThreadKey === activeThreadKey}
        composerHeight={mountedThreadKey === activeThreadKey ? props.composerHeight : 0}
        launchContext={mountedThreadKey === activeThreadKey ? props.launchContext : null}
        onTerminalOpenChange={props.onTerminalOpenChange}
        toggleShortcutLabel={props.toggleShortcutLabel}
        splitShortcutLabel={props.splitShortcutLabel}
        splitVerticalShortcutLabel={props.splitVerticalShortcutLabel}
        newShortcutLabel={props.newShortcutLabel}
        closeShortcutLabel={props.closeShortcutLabel}
        keybindings={props.keybindings}
        onAddTerminalContext={props.onAddTerminalContext}
      />
    ),
  );
  return (
    <WorkspacePane
      paneId="terminal"
      window={workspaceWindow}
      className={focused ? "flex min-w-0 flex-1 flex-col" : "hidden"}
      inert={props.inert}
    >
      {drawers}
    </WorkspacePane>
  );
}
