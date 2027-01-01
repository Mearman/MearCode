import { useMessages, msg } from "gt-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { WORKSPACE_PANES } from "@t3tools/client-runtime/workspace-layout";

import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { Dispatch } from "react";
import type { ComposerHandleRef } from "../../composerHandleContext";
import type { selectThreadTerminalUiState } from "../../terminalUiStateStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import { type TerminalTab, useTerminalTabActions } from "../terminal/useTerminalTabActions";
import { useThreadTerminalActions } from "../terminal/useThreadTerminalActions";
import { getTerminalLabel } from "@t3tools/shared/terminalLabelsCopy";
import { AuthTerminalReadScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProjectScript } from "@t3tools/contracts/project";
import { projectScriptTerminalInput } from "@t3tools/shared/projectScripts";
import { type SetStateAction } from "react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { startPanelOpen, useRightPanelStore } from "../../rightPanelStore";
import { panesOf, readUserTab } from "../../threadTabs";
import { openUrlInPreview } from "../../browser/openFileInPreview";
import { isPreviewAvailableFor } from "../../browser/previewRuntime";
import { resolveDiscoveredServerUrl } from "../../browser/browserTargetResolver";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { cycleThreadTerminal } from "../../lib/cycleThreadTerminal";
import { requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { showDrawerTerminal, uncoverTerminalDrawer } from "../../lib/revealThreadTerminal";
import { readRightPanelSheetLayout } from "../../hooks/useRightPanelSheetLayout";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { confirmTerminalClose } from "../../lib/terminalCloseConfirm";
import { findReusableProjectScriptTerminal } from "../../lib/projectScriptTerminal";
import { closingTerminalIds } from "../terminal/closingTerminals";
import { type TerminalContextSelection } from "../../lib/terminalContext";
import { focusActiveDrawerTerminal, focusTerminal } from "../../lib/terminalFocus";
import { useTerminalUiStateStore } from "../../terminalUiStateStore";
import {
  LAST_INVOKED_SCRIPT_BY_PROJECT_KEY,
  LastInvokedScriptByProjectSchema,
  makeThreadErrorSetter,
} from "../ChatView.logic";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { previewEnvironment } from "../../state/preview";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import type { ChatShortcutCommands } from "./useChatShortcuts";
const SCRIPT_TERMINAL_COLS = 120;
const SCRIPT_TERMINAL_ROWS = 30;

export interface TerminalLaunchContext {
  threadId: ThreadId;
  cwd: string;
  worktreePath: string | null;
}

interface ChatTerminalActionsInput {
  readonly environmentId: EnvironmentId;
  readonly composerRef: ComposerHandleRef;
  readonly terminalUiState: ReturnType<typeof selectThreadTerminalUiState>;
  readonly activeThread: EnvironmentThreadShell | undefined;
  readonly activeThreadId: ThreadId | null;
  readonly activeThreadRef: ScopedThreadRef | null;
  readonly activeProject: EnvironmentProject | null;
  readonly runningTerminalIds: ReadonlyArray<string>;
  readonly activeServerOrderedTerminalIds: ReadonlyArray<string>;
  readonly activeTerminalLabelsById: ReadonlyMap<string, string>;
  readonly panelTerminalIds: ReadonlySet<string>;
  readonly canReuseTerminal: boolean;
  readonly gitCwd: string | null;
  readonly setTerminalUiLaunchContext: Dispatch<SetStateAction<TerminalLaunchContext | null>>;
  readonly setThreadError: ReturnType<typeof makeThreadErrorSetter>;
}

/**
 * The thread's terminals: the drawer's and the right panel's, and project scripts and chat
 * code blocks, which run in a reused or new drawer terminal.
 */
export function useChatTerminalActions(input: ChatTerminalActionsInput) {
  const m = useMessages();
  const view = useOwnerWindow();
  const {
    environmentId,
    composerRef,
    terminalUiState,
    activeThread,
    activeThreadId,
    activeThreadRef,
    activeProject,
    runningTerminalIds,
    activeServerOrderedTerminalIds,
    activeTerminalLabelsById,
    panelTerminalIds,
    canReuseTerminal,
    gitCwd,
    setTerminalUiLaunchContext,
    setThreadError,
  } = input;
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });

  const hasTerminalWriteAccess = () =>
    readEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const [lastInvokedScriptByProjectId, setLastInvokedScriptByProjectId] = useLocalStorage(
    LAST_INVOKED_SCRIPT_BY_PROJECT_KEY,
    {},
    LastInvokedScriptByProjectSchema,
  );
  const storeSetTerminalOpen = useTerminalUiStateStore((s) => s.setTerminalOpen);
  const storeEnsureTerminal = useTerminalUiStateStore((state) => state.ensureTerminal);
  const storeNewTerminal = useTerminalUiStateStore((s) => s.newTerminal);
  const storeSetDrawerOpen = useTerminalUiStateStore((s) => s.setDrawerOpen);
  const terminalActions = useThreadTerminalActions(activeThreadRef);
  const terminalTabs = useTerminalTabActions(activeThreadRef);
  const drawerTabs = () =>
    activeThreadRef === null
      ? undefined
      : panesOf(activeThreadRef).find(({ paneId }) => paneId === WORKSPACE_PANES.terminal);

  const addTerminalContextToDraft = (selection: TerminalContextSelection) => {
    composerRef.current?.addTerminalContext(selection);
  };
  const addTerminalContextToDraftStable = useStableCallback(addTerminalContextToDraft);
  const setTerminalOpen = (open: boolean) => {
    if (!activeThreadRef) return;
    // Opening starts a terminal where there is none, which a drawer with other tabs does not need.
    if (!open || drawerTabs()?.surfaces.length) storeSetDrawerOpen(activeThreadRef, open);
    else storeSetTerminalOpen(activeThreadRef, true);
    focusActiveDrawerTerminal(activeThreadRef);
  };
  const setTerminalOpenStable = useStableCallback(setTerminalOpen);
  const uncoverDrawer = () => {
    if (
      !activeThreadRef ||
      !uncoverTerminalDrawer(activeThreadRef, { sheetLayout: readRightPanelSheetLayout(view) })
    )
      return false;
    // A closing sheet hands focus back to the message box, which drops the terminal's own waiting
    // request while the drawer still loads.
    requestWorkspaceFocus(
      { area: "terminal", selector: "[data-active-terminal] textarea" },
      view.document,
    );
    return true;
  };
  const toggleTerminalVisibility = () => {
    if (!activeThreadRef) return;
    const nextOpen = !terminalUiState.terminalOpen;
    if (
      nextOpen &&
      !readEnvironmentScope(environmentId, AuthTerminalReadScope) &&
      !hasTerminalWriteAccess()
    )
      return;
    // An open drawer behind the panel is shown, not closed unseen.
    if (uncoverDrawer() && !nextOpen) {
      focusActiveDrawerTerminal(activeThreadRef);
      return;
    }
    if (nextOpen && hasTerminalWriteAccess() && !drawerTabs()?.surfaces.length) {
      // Server-created setup terminals exist before this client's drawer mounts.
      // Reuse them before allocating a shell from the still-empty UI state.
      // The server lists a closing terminal until its close finishes, which would end the reopen.
      const closingIds = new Set(closingTerminalIds(activeThreadRef));
      const isReusable = (id: string) =>
        !panelTerminalIds.has(id) &&
        !terminalUiState.terminalIds.includes(id) &&
        !closingIds.has(id);
      const existingTerminalId =
        runningTerminalIds.find(isReusable) ?? activeServerOrderedTerminalIds.find(isReusable);
      if (existingTerminalId !== undefined) {
        storeEnsureTerminal(activeThreadRef, existingTerminalId, { open: true, active: true });
        focusActiveDrawerTerminal(activeThreadRef);
        return;
      }
      void terminalActions.launchTerminal({
        place: (terminalId) => storeEnsureTerminal(activeThreadRef, terminalId, { open: true }),
      })?.result;
      focusActiveDrawerTerminal(activeThreadRef);
      return;
    }
    setTerminalOpen(nextOpen);
  };
  const toggleTerminalVisibilityStable = useStableCallback(toggleTerminalVisibility);
  const createNewTerminalStable = useStableCallback(() => terminalTabs.open());
  const runProjectScript = async (
    script: ProjectScript,
    options?: {
      cwd?: string;
      env?: Record<string, string>;
      worktreePath?: string | null;
      preferNewTerminal?: boolean;
      rememberAsLastInvoked?: boolean;
      shellHistory?: "preserve" | "suppress";
    },
  ) => {
    if (!hasTerminalWriteAccess() || !activeThreadId || !activeProject || !activeThread) return;
    if (options?.rememberAsLastInvoked !== false) {
      setLastInvokedScriptByProjectId((current) => {
        if (current[activeProject.id] === script.id) return current;
        return { ...current, [activeProject.id]: script.id };
      });
    }
    const targetCwd = options?.cwd ?? gitCwd ?? activeProject.workspaceRoot;
    const reusableTerminalId =
      script.stopOnSettle ||
      options?.preferNewTerminal ||
      !canReuseTerminal ||
      !readEnvironmentScope(environmentId, AuthTerminalReadScope)
        ? null
        : findReusableProjectScriptTerminal({
            // Server sessions cover drawer terminals this client has not opened yet, such as one
            // another window started; the helper drops panel-owned and setup-script shells.
            drawerTerminalIds: [
              ...new Set([...terminalUiState.terminalIds, ...activeServerOrderedTerminalIds]),
            ],
            activeTerminalId: terminalUiState.activeTerminalId,
            panelTerminalIds,
            runningTerminalIds,
            closingTerminalIds: activeThreadRef ? closingTerminalIds(activeThreadRef) : [],
          });
    const targetWorktreePath = options?.worktreePath ?? activeThread.worktreePath ?? null;

    setTerminalUiLaunchContext({
      threadId: activeThreadId,
      cwd: targetCwd,
      worktreePath: targetWorktreePath,
    });
    if (!activeThreadRef) {
      return;
    }

    const openPanel = startPanelOpen();
    const launched = terminalActions.launchTerminal({
      // The drawer opens with the target already placed: opening it empty would claim
      // DEFAULT_THREAD_TERMINAL_ID, which a right-panel terminal may already own.
      place: (terminalId) =>
        reusableTerminalId === null
          ? storeNewTerminal(activeThreadRef, terminalId)
          : showDrawerTerminal(activeThreadRef, terminalId, {
              sheetLayout: readRightPanelSheetLayout(view),
            }),
      ...(reusableTerminalId === null
        ? { size: { cols: SCRIPT_TERMINAL_COLS, rows: SCRIPT_TERMINAL_ROWS } }
        : { terminalId: reusableTerminalId }),
      location: { cwd: targetCwd, worktreePath: targetWorktreePath },
      stopOnSettle: script.stopOnSettle ?? false,
      ...(options?.env ? { extraEnv: options.env } : {}),
    });
    if (!launched) return;
    if (reusableTerminalId === null) uncoverDrawer();
    const targetTerminalId = launched.terminalId;
    focusTerminal(activeThreadRef, targetTerminalId);
    const reportFailure = (error?: unknown) =>
      setThreadError(
        activeThreadId,
        thrownErrorMessage(error, m) ?? m(msg`Failed to run script "${{ name: script.name }}".`),
      );
    const openResult = await launched.result;
    if (openResult._tag === "Failure") {
      if (!isAtomCommandInterrupted(openResult))
        reportFailure(squashAtomCommandFailure(openResult));
      return;
    }

    const writeResult = await terminalActions.writeToTerminal(
      targetTerminalId,
      options?.shellHistory === "preserve"
        ? `${script.command}\r`
        : projectScriptTerminalInput(script.command),
      reportFailure,
    );
    if (!writeResult) return;
    if (writeResult._tag === "Failure") {
      if (!isAtomCommandInterrupted(writeResult))
        reportFailure(squashAtomCommandFailure(writeResult));
      return;
    }
    if (
      script.autoOpenPreview &&
      script.previewUrl &&
      isPreviewAvailableFor(activeThreadRef.environmentId)
    ) {
      const previewResult = await openUrlInPreview({
        threadRef: activeThreadRef,
        url: resolveDiscoveredServerUrl(activeThreadRef.environmentId, script.previewUrl),
        openPreview,
        openPanel,
      });
      if (previewResult._tag === "Failure" && !isAtomCommandInterrupted(previewResult)) {
        const error = squashAtomCommandFailure(previewResult);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg("Could not open preview")),
            description: thrownErrorMessage(error, m) ?? m(msg("An unexpected error occurred.")),
          }),
        );
      }
    }
  };
  const runProjectScriptStable = useStableCallback(runProjectScript);

  const runShellCommand = (command: string) => {
    void runProjectScript(
      {
        id: "chat-code-block",
        name: m(msg("Chat code block")),
        command,
        icon: "play",
        runOnWorktreeCreate: false,
      },
      { rememberAsLastInvoked: false, shellHistory: "preserve" },
    );
  };
  const runShellCommandStable = useStableCallback(runShellCommand);
  const addTerminalSurface = () => {
    if (!activeThreadRef) return;
    const launched = terminalActions.launchTerminal({
      place: (terminalId) =>
        useRightPanelStore.getState().openTerminal(activeThreadRef, terminalId),
    });
    if (!launched) return;
    focusTerminal(activeThreadRef, launched.terminalId);
    void launched.result;
  };
  const addTerminalSurfaceStable = useStableCallback(addTerminalSurface);
  const requestCloseTerminal = (tab: TerminalTab) => {
    const terminalId = tab.activeTerminalId;
    const label = activeTerminalLabelsById.get(terminalId) ?? getTerminalLabel(terminalId, m);
    void confirmTerminalClose([label], view).then((confirmed) => {
      if (confirmed) terminalTabs.close(tab, terminalId);
    });
  };
  const openTerminalIfClosed = () => {
    uncoverDrawer();
    if (!terminalUiState.terminalOpen) setTerminalOpen(true);
  };
  /** The terminals a shortcut is for: the ones that have the focus, or else the drawer's. */
  const terminalTabOf = (focused: boolean): TerminalTab | undefined => {
    if (!activeThreadRef) return undefined;
    const surface = focused ? readUserTab(activeThreadRef)?.surface : drawerTabs()?.selected;
    return surface?.kind === "terminal" ? surface : undefined;
  };
  const splitTerminal = (focused: boolean, direction: "horizontal" | "vertical") => {
    if (!focused) openTerminalIfClosed();
    const tab = terminalTabOf(focused);
    if (tab) terminalTabs.split(tab, direction);
    else terminalTabs.open();
  };
  const shortcuts = {
    "terminal.toggle": () => {
      if (
        !terminalUiState.terminalOpen &&
        !readEnvironmentScope(environmentId, AuthTerminalReadScope) &&
        !hasTerminalWriteAccess()
      )
        return false;
      toggleTerminalVisibility();
    },
    "terminal.previous": ({ terminalFocusOwner }) => {
      if (!activeThreadRef || !terminalFocusOwner) return false;
      return cycleThreadTerminal(activeThreadRef, "previous");
    },
    "terminal.next": ({ terminalFocusOwner }) => {
      if (!activeThreadRef || !terminalFocusOwner) return false;
      return cycleThreadTerminal(activeThreadRef, "next");
    },
    "terminal.split": ({ terminalFocusOwner }) => {
      if (!hasTerminalWriteAccess()) return false;
      splitTerminal(terminalFocusOwner !== null, "horizontal");
    },
    "terminal.splitVertical": ({ terminalFocusOwner }) => {
      if (!hasTerminalWriteAccess()) return false;
      splitTerminal(terminalFocusOwner !== null, "vertical");
    },
    "terminal.close": ({ terminalFocusOwner }) => {
      if (!hasTerminalWriteAccess()) return false;
      if (terminalFocusOwner === null && !terminalUiState.terminalOpen) return;
      const tab = terminalTabOf(terminalFocusOwner !== null);
      if (tab) requestCloseTerminal(tab);
    },
    "terminal.new": ({ terminalFocusOwner }) => {
      if (!hasTerminalWriteAccess()) return false;
      const isFocused = terminalFocusOwner !== null;
      if (!isFocused) openTerminalIfClosed();
      terminalTabs.open(terminalTabOf(isFocused));
    },
  } satisfies ChatShortcutCommands;
  return {
    shortcuts,
    addTerminalContextToDraftStable,
    addTerminalSurfaceStable,
    createNewTerminalStable,
    lastInvokedScriptByProjectId,
    runProjectScriptStable,
    runShellCommandStable,
    setTerminalOpenStable,
    toggleTerminalVisibilityStable,
  };
}
