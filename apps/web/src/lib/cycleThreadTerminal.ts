import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { useRightPanelStore } from "../rightPanelStore";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { panesOf, readUserTab, showTab } from "../threadTabs";
import { isDrawerTerminal } from "../workspaceSurfaces";
import { focusTerminal } from "./terminalFocus";

/** Goes to the next terminal of the pane the user is in, through every split and tab of it. */
export function cycleThreadTerminal(
  threadRef: ScopedThreadRef,
  direction: "previous" | "next",
): boolean {
  const user = readUserTab(threadRef);
  if (user?.surface.kind !== "terminal") return false;
  const { activeTerminalId } = user.surface;
  const pane = panesOf(threadRef).find(({ paneId }) => paneId === user.paneId);
  const terminals = (pane?.surfaces ?? []).flatMap((surface) =>
    surface.kind === "terminal"
      ? surface.terminalIds.map((terminalId) => ({ surface, terminalId }))
      : [],
  );
  const index = terminals.findIndex(({ terminalId }) => terminalId === activeTerminalId);
  const offset = direction === "next" ? 1 : -1;
  const next = terminals[(index + offset + terminals.length) % terminals.length];
  if (index === -1 || next === undefined) return false;
  const { surface, terminalId } = next;
  if (isDrawerTerminal(threadRef, surface)) {
    useTerminalUiStateStore.getState().setActiveTerminal(threadRef, terminalId);
  } else {
    useRightPanelStore.getState().activateTerminal(threadRef, surface.id, terminalId);
  }
  showTab(threadRef, { ...surface, activeTerminalId: terminalId });
  focusTerminal(threadRef, terminalId);
  return true;
}
