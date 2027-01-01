import { WORKSPACE_PANES } from "@t3tools/client-runtime/workspace-layout";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TerminalOpenInput } from "@t3tools/contracts/terminal";
import { projectScriptCwd, projectScriptRuntimeEnv } from "@t3tools/shared/projectScripts";
import { nextTerminalId } from "@t3tools/shared/terminalLabels";

import type { ClosedView } from "../../closedViewStore";
import { randomUUID } from "../../lib/utils";
import { type RightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { readEnvironmentScope } from "../../state/session";
import { terminalGroupId, useTerminalUiStateStore } from "../../terminalUiStateStore";
import { panesOf, reopenInPlace } from "../../threadTabs";

export type OpenTerminalMutation = (input: {
  readonly environmentId: EnvironmentId;
  readonly input: TerminalOpenInput;
}) => Promise<{ readonly _tag: "Success" | "Failure" }>;

export interface TerminalWorkspace {
  readonly root: string;
  readonly worktreePath: string | null;
}

const terminalTab = (id: string, terminalId: string): RightPanelSurface => ({
  id: `terminal:${id}`,
  kind: "terminal",
  resourceId: id,
  terminalIds: [terminalId],
  activeTerminalId: terminalId,
});

/** Starts new shells where closed terminals were, and says whether it could. */
export async function reopenTerminals(
  {
    threadRef,
    tabId,
    inDrawer,
    splitDirection,
    locations,
  }: Extract<ClosedView, { kind: "terminal" }>,
  { root, worktreePath: threadWorktreePath }: TerminalWorkspace,
  openTerminal: OpenTerminalMutation,
): Promise<boolean> {
  if (!readEnvironmentScope(threadRef.environmentId, AuthTerminalOperateScope)) return false;
  const drawer = useTerminalUiStateStore.getState();
  const panel = useRightPanelStore.getState();
  const open = panesOf(threadRef).flatMap(({ surfaces }) =>
    surfaces.flatMap((surface) => (surface.kind === "terminal" ? [surface] : [])),
  );
  // The server may still list terminals that no tab has, so these ids are new everywhere.
  const used = open.flatMap(({ terminalIds }) => terminalIds);
  const opened = locations.map((location) => {
    const terminalId = nextTerminalId(used, randomUUID());
    used.push(terminalId);
    return { terminalId, location };
  });
  const [first] = opened;
  if (first === undefined) return false;
  const rest = open.find(({ id }) => id === tabId);
  const tab =
    rest ??
    terminalTab(inDrawer ? terminalGroupId(first.terminalId) : first.terminalId, first.terminalId);
  if (rest === undefined) {
    reopenInPlace(
      threadRef,
      () =>
        inDrawer
          ? drawer.newTerminal(threadRef, first.terminalId)
          : panel.openTerminal(threadRef, first.terminalId),
      { closed: terminalTab(tabId.replace(/^terminal:/, ""), first.terminalId), opened: tab },
    );
  } else if (inDrawer) drawer.setActiveTerminal(threadRef, rest.activeTerminalId);
  for (const { terminalId } of rest === undefined ? opened.slice(1) : opened) {
    if (!inDrawer) panel.splitTerminal(threadRef, tab.id, terminalId, splitDirection);
    else if (splitDirection === "vertical") drawer.splitTerminalVertical(threadRef, terminalId);
    else drawer.splitTerminal(threadRef, terminalId);
  }
  // A terminal of the drawer's opens the drawer, also when its tab went to another pane.
  const inDrawerNow = panesOf(threadRef).find(({ paneId }) => paneId === WORKSPACE_PANES.terminal);
  if (inDrawer && inDrawerNow?.surfaces.length === 0) drawer.setDrawerOpen(threadRef, false);
  const results = await Promise.all(
    opened.map(({ terminalId, location }) => {
      const worktreePath = location ? location.worktreePath : threadWorktreePath;
      const project = { cwd: root };
      return openTerminal({
        environmentId: threadRef.environmentId,
        input: {
          threadId: threadRef.threadId,
          terminalId,
          cwd: location?.cwd ?? projectScriptCwd({ project, worktreePath }),
          ...(worktreePath === null ? {} : { worktreePath }),
          env: projectScriptRuntimeEnv({ project, worktreePath }),
        },
      });
    }),
  );
  return results.some(({ _tag }) => _tag === "Success");
}
