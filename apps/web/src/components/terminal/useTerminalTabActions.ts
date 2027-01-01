import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { WORKSPACE_PANES } from "@t3tools/client-runtime/workspace-layout";

import { focusTerminal } from "../../lib/terminalFocus";
import { type RightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { readEnvironmentScope } from "../../state/session";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../../terminalUiStateStore";
import { paneOfSurface, panesOf } from "../../threadTabs";
import { MAX_TERMINALS_PER_GROUP } from "../../types";
import { isDrawerTerminal } from "../../workspaceSurfaces";
import { type TerminalLaunchLocation, useThreadTerminalActions } from "./useThreadTerminalActions";

export type TerminalTab = Extract<RightPanelSurface, { kind: "terminal" }>;

/**
 * What the terminals of a tab can do, in whichever pane the tab is. The drawer's store or the
 * panel's has the tab, by where it was opened.
 */
export function useTerminalTabActions(
  threadRef: ScopedThreadRef | null,
  location?: TerminalLaunchLocation | null,
) {
  const terminalActions = useThreadTerminalActions(threadRef);
  const drawer = () => useTerminalUiStateStore.getState();
  const panel = () => useRightPanelStore.getState();
  const launch = (place: (terminalId: string) => void) => {
    if (threadRef === null) return;
    const launched = terminalActions.launchTerminal({ place, location: location ?? null });
    if (!launched) return;
    focusTerminal(threadRef, launched.terminalId);
    void launched.result;
  };
  const split = (tab: TerminalTab, direction: "horizontal" | "vertical" = "horizontal") => {
    if (threadRef === null || tab.terminalIds.length >= MAX_TERMINALS_PER_GROUP) return;
    if (!isDrawerTerminal(threadRef, tab)) {
      launch((terminalId) => panel().splitTerminal(threadRef, tab.id, terminalId, direction));
      return;
    }
    const wasOpen = selectThreadTerminalUiState(
      drawer().terminalUiStateByThreadKey,
      threadRef,
    ).terminalOpen;
    launch((terminalId) => {
      drawer().setActiveTerminal(threadRef, tab.activeTerminalId);
      if (direction === "vertical") drawer().splitTerminalVertical(threadRef, terminalId);
      else drawer().splitTerminal(threadRef, terminalId);
      // The drawer's store opens the drawer for it, which is not where a moved tab is.
      if (!wasOpen && paneOfSurface(threadRef, tab.id)?.paneId !== WORKSPACE_PANES.terminal) {
        drawer().setDrawerOpen(threadRef, false);
      }
    });
  };
  /** Opens another terminal beside the tab, or without one in the drawer. */
  const open = (beside?: TerminalTab) => {
    if (threadRef === null) return;
    const pane = beside && paneOfSurface(threadRef, beside.id);
    launch((terminalId) =>
      pane === undefined || pane.paneId === WORKSPACE_PANES.terminal
        ? drawer().newTerminal(threadRef, terminalId)
        : panel().openTerminal(threadRef, terminalId),
    );
  };
  const activate = (tab: TerminalTab, terminalId: string) => {
    if (threadRef === null) return;
    if (isDrawerTerminal(threadRef, tab)) drawer().setActiveTerminal(threadRef, terminalId);
    else panel().activateTerminal(threadRef, tab.id, terminalId);
    focusTerminal(threadRef, terminalId);
  };
  /** Ends one terminal. The one left in its place takes the focus, or the tab beside its own. */
  const close = (tab: TerminalTab, terminalId: string, target = threadRef) => {
    if (!target || !readEnvironmentScope(target.environmentId, AuthTerminalOperateScope)) return;
    const pane = paneOfSurface(target, tab.id);
    const isDrawers = isDrawerTerminal(target, tab);
    terminalActions.rememberClosedTerminals(tab, [terminalId], target);
    terminalActions.closeTerminalSession(terminalId, target);
    drawer().closeTerminal(target, terminalId);
    if (!isDrawers) panel().closeTerminal(target, tab.id, terminalId);
    const next = panesOf(target).find(({ paneId }) => paneId === pane?.paneId)?.selected;
    if (next?.kind === "terminal") focusTerminal(target, next.activeTerminalId);
  };
  return { split, open, activate, close };
}
