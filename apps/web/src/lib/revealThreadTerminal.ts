import { WORKSPACE_PANES } from "@t3tools/client-runtime/workspace-layout";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { panesOf, showTab } from "../threadTabs";
import { closeRightPanel } from "./closeRightPanel";
import { focusTerminalOnNavigation } from "./terminalFocus";

/**
 * Moves the panel off the terminal drawer, and says whether it was in the way. The drawer is in the
 * chat column: a maximized panel hides it and a sheet covers it.
 * `sheetLayout`: whether the window that shows the thread draws its panel as a sheet.
 */
export function uncoverTerminalDrawer(
  threadRef: ScopedThreadRef,
  options: { readonly sheetLayout: boolean },
): boolean {
  const panels = useRightPanelStore.getState();
  const shown = selectThreadRightPanelState(panels.byThreadKey, threadRef);
  if (!shown.isOpen) return false;
  if (options.sheetLayout) {
    closeRightPanel(
      threadRef,
      shown.surfaces.find((surface) => surface.id === shown.activeSurfaceId) ?? null,
    );
    return true;
  }
  if (!shown.maximized) return false;
  panels.setMaximized(threadRef, false);
  return true;
}

export function revealThreadTerminal(
  threadRef: ScopedThreadRef,
  terminalId: string,
  options: { readonly sheetLayout: boolean },
) {
  const panels = useRightPanelStore.getState();
  const surface = selectThreadRightPanelState(panels.byThreadKey, threadRef).surfaces.find(
    (surface) => surface.kind === "terminal" && surface.terminalIds.includes(terminalId),
  );
  if (surface) {
    panels.activateTerminal(threadRef, surface.id, terminalId);
    panels.activateSurface(threadRef, surface.id);
    focusTerminalOnNavigation(threadRef, terminalId);
    return;
  }
  const drawer = useTerminalUiStateStore.getState();
  const moved = panesOf(threadRef).find(
    ({ paneId, surfaces }) =>
      paneId !== WORKSPACE_PANES.terminal &&
      surfaces.some((tab) => tab.kind === "terminal" && tab.terminalIds.includes(terminalId)),
  );
  const tab = moved?.surfaces.find(
    (candidate) => candidate.kind === "terminal" && candidate.terminalIds.includes(terminalId),
  );
  if (tab?.kind === "terminal") {
    showTab(threadRef, { ...tab, activeTerminalId: terminalId });
  } else {
    uncoverTerminalDrawer(threadRef, options);
    drawer.ensureTerminal(threadRef, terminalId, { open: true, active: true });
  }
  focusTerminalOnNavigation(threadRef, terminalId);
}
