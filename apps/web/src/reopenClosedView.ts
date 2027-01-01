import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";

import type { OpenPreviewMutation } from "./browser/openFileInPreview";
import type { ClosedView, ClosedViewEntry } from "./closedViewStore";
import { openPreviewSession } from "./components/preview/openPreviewSession";
import {
  type OpenTerminalMutation,
  reopenTerminals,
  type TerminalWorkspace,
} from "./components/terminal/reopenTerminals";
import {
  openPanelInPlace,
  rightPanelHostRef,
  type RightPanelSurface,
  selectThreadRightPanelState,
  type ThreadRightPanelState,
  useRightPanelStore,
} from "./rightPanelStore";
import { reopenInPlace } from "./threadTabs";
import { reopenChatTab } from "./chatPanes";

export interface ReopenOwnerState {
  environmentKnown: boolean;
  catalogReady: boolean;
  ownerExists: boolean;
  /** False only for a side chat tab whose thread is gone, or a workflow run gone from its list. */
  sideChatExists: boolean;
  shellLive: boolean;
  panel: ThreadRightPanelState;
  /** The main window has the thread's chat as a tab. */
  chatOpen: boolean;
}

export function planNextReopen(
  entries: readonly ClosedViewEntry[],
  ownerState: (entry: ClosedViewEntry) => ReopenOwnerState,
): { drop: ClosedViewEntry[]; restore: ClosedViewEntry | null } {
  const drop: ClosedViewEntry[] = [];
  for (const entry of entries) {
    const owner = ownerState(entry);
    if (!owner.environmentKnown) {
      if (!owner.catalogReady) break;
      drop.push(entry);
      continue;
    }
    if (!owner.ownerExists || !owner.sideChatExists) {
      if (owner.shellLive) continue;
      break;
    }
    const alreadyOpen =
      entry.kind === "chat"
        ? owner.chatOpen
        : entry.kind === "panel-tab"
          ? owner.panel.isOpen && owner.panel.surfaces.some((s) => s.id === entry.surface.id)
          : entry.kind === "browser" &&
            owner.panel.surfaces.some(
              (s) => s.kind === "preview" && s.resourceId === entry.snapshot.tabId,
            );
    if (alreadyOpen) {
      drop.push(entry);
      continue;
    }
    return { drop, restore: entry };
  }
  return { drop, restore: null };
}

export function pullRequestsSearchForRestore<S extends object>(
  preferences: S,
  selected: RightPanelSurface | null,
) {
  if (selected?.kind !== "pull-request") return preferences;
  return {
    ...preferences,
    repository: selected.repository,
    number: selected.number,
    selectedProjectId: selected.projectId as ProjectId,
    ...(selected.host === undefined ? {} : { selectedHost: selected.host }),
    ...(selected.environmentId === undefined
      ? {}
      : { selectedEnvironmentId: selected.environmentId as EnvironmentId }),
  };
}

export function issuesSearchForRestore<S extends object>(
  preferences: S,
  selected: RightPanelSurface | null,
) {
  if (selected?.kind !== "issue") return preferences;
  return {
    ...preferences,
    ...(selected.environmentId === undefined
      ? {}
      : { selectedEnvironmentId: selected.environmentId as EnvironmentId }),
    selectedProjectId: selected.projectId as ProjectId,
    ...(selected.host === undefined ? {} : { selectedHost: selected.host }),
    tracker: selected.tracker,
    scope: selected.scope,
    key: selected.key,
  };
}

/** Opens the view where it was and leaves the user in place: going there is the caller's. */
export async function reopenClosedView(
  view: ClosedView,
  options: {
    openPreview: OpenPreviewMutation;
    openTerminal: OpenTerminalMutation;
    /** Undefined where the thread's project is gone. */
    workspace: TerminalWorkspace | undefined;
  },
): Promise<boolean> {
  const panels = useRightPanelStore.getState();
  const ref = view.threadRef;

  if (view.kind === "chat") return reopenChatTab(view.threadRef, view);

  if (view.kind === "terminal") {
    return (
      options.workspace !== undefined &&
      reopenTerminals(view, options.workspace, options.openTerminal)
    );
  }

  if (view.kind === "browser") {
    const url = view.snapshot.navStatus._tag === "Idle" ? undefined : view.snapshot.navStatus.url;
    const result = await openPreviewSession({
      openPreview: options.openPreview,
      threadRef: ref,
      ...(url === undefined ? {} : { url }),
      ...(view.snapshot.viewport === undefined ? {} : { viewport: view.snapshot.viewport }),
      ...(view.snapshot.profileId === undefined ? {} : { profileId: view.snapshot.profileId }),
      ...(view.snapshot.zoomFactor === undefined ? {} : { zoomFactor: view.snapshot.zoomFactor }),
      ...(view.snapshot.colorScheme === undefined
        ? {}
        : { colorScheme: view.snapshot.colorScheme }),
    });
    if (result._tag === "Failure") return false;
    const { tabId } = result.value;
    const surfaceOf = (resourceId: string): RightPanelSurface => ({
      id: `browser:${resourceId}`,
      kind: "preview",
      resourceId,
    });
    reopenInPlace(ref, () => openPanelInPlace(() => panels.openBrowser(ref, tabId)), {
      closed: surfaceOf(view.snapshot.tabId),
      opened: surfaceOf(tabId),
    });
    return true;
  }
  return reopenInPlace(ref, () =>
    openPanelInPlace(() => reopenPanelTab(view, options.workspace !== undefined)),
  );
}

function reopenPanelTab(
  view: Extract<ClosedView, { kind: "panel-tab" }>,
  workspaceAvailable: boolean,
): boolean {
  const panels = useRightPanelStore.getState();
  const ref = view.threadRef;
  const surface = view.surface;
  if (
    !workspaceAvailable &&
    (surface.kind === "files" || (surface.kind === "file" && !surface.attachment))
  )
    return false;
  switch (surface.kind) {
    case "preview":
      if (surface.resourceId !== null) return false;
      panels.openBrowser(ref, null);
      break;
    case "file":
      if (surface.attachment) panels.openAttachment(ref, surface.attachment);
      else {
        panels.openFile(ref, surface.relativePath, surface.revealLine ?? undefined);
        if (typeof surface.folderTrail === "string") {
          panels.navigateFolder(ref, surface.id, surface.relativePath, surface.folderTrail);
        }
      }
      break;
    case "files": {
      const rootAlreadyExists = selectThreadRightPanelState(
        panels.byThreadKey,
        rightPanelHostRef(ref),
      ).surfaces.some((current) => current.kind === "files");
      panels.open(ref, "files");
      if (!rootAlreadyExists && typeof surface.folderTrail === "string") {
        panels.navigateFolder(ref, surface.id, "", surface.folderTrail);
      }
      break;
    }
    case "device":
      if (surface.target) {
        panels.openDevice(ref, surface.target);
        if (surface.title) panels.renameDevice(ref, surface.id, surface.title, surface.title);
      } else panels.open(ref, "device");
      break;
    case "pull-request":
      panels.openPullRequest(ref, surface);
      break;
    case "issue":
      panels.openIssue(ref, surface);
      break;
    case "thread":
      panels.openThread(ref, surface.threadId);
      break;
    case "linked-thread":
      panels.openLinkedThread(ref, surface);
      break;
    case "workflow-run":
      return false;
    default:
      panels.open(ref, surface.kind);
  }
  return true;
}
