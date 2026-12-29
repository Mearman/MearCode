/** One read of a machine's state that an app's first screen mounts. */
export interface FirstScreenRead {
  /** Under the app's `src`. */
  readonly file: string;
  /** As written there. */
  readonly read: string;
  /** What the machine is asked for. */
  readonly sends: string;
  /** Asked of every machine with a thread listed, and not of the open thread's alone. */
  readonly everyMachine?: true;
  /**
   * Waits in low-data mode, since nobody asked for it: the app reads it through `inBackground`, or
   * client-runtime does that for every app.
   */
  readonly waits?: "app" | "client-runtime";
  /** For a read that `waits`: the open thread needs it too, so its own machine is still asked. */
  readonly openThreadNeedsIt?: true;
  /** Files of `everyMachineFiles` that use it, but not for what the benchmark seeds. */
  readonly laterIn?: ReadonlyArray<string>;
}

/**
 * Where each app mounts what `firstScreens.ts` lists. `scripts/first-screen-reads.test.ts` checks these against the apps' sources, and the benchmark that a client asks each machine for just these.
 */
export interface AppReads {
  readonly app: string;
  readonly firstScreen: ReadonlyArray<FirstScreenRead>;
  /** Files, and folders of files, that the thread list or the app's root mounts for every machine. */
  readonly everyMachineFiles: ReadonlyArray<string>;
  /** Folders whose screens are never the first. */
  readonly otherScreens: ReadonlyArray<string>;
  /**
   * The app's other reads of a live subscription, each by what mounts it: another screen, a menu or
   * sheet someone opens, or a thread that has a worktree, only a branch, a linked task or a device
   * preview. A one-shot query is here only where the benchmark's folders not being Git repositories
   * is what keeps it off the first screen, and nothing checks that all of those are.
   */
  readonly later: Readonly<Record<string, ReadonlyArray<string>>>;
}

export const WEB_READS: AppReads = {
  app: "apps/web",
  firstScreen: [
    {
      file: "components/ConnectDeviceApprovalCoordinator.tsx",
      read: "authEnvironment.accessChanges",
      sends: "subscribeAuthAccess",
      everyMachine: true,
    },
    {
      file: "components/ProjectFavicon.tsx",
      read: "projectFaviconUrlAtom",
      sends: "assets.createUrl",
      everyMachine: true,
      waits: "client-runtime",
    },
    {
      file: "state/projectClones.ts",
      read: "sourceControlEnvironment.projectClones",
      sends: "subscribeProjectClones",
      everyMachine: true,
    },
    {
      file: "components/ChatView.tsx",
      read: "vcsEnvironment.status",
      sends: "subscribeVcsStatus",
    },
    {
      file: "state/terminalSessions.ts",
      read: "terminalEnvironment.metadata",
      sends: "subscribeTerminalMetadata",
      everyMachine: true,
      waits: "app",
      openThreadNeedsIt: true,
    },
    {
      file: "components/chat/usePromptSuggestion.ts",
      read: "orchestrationEnvironment.v2.promptSuggestion",
      sends: "orchestration.subscribePromptSuggestion",
      waits: "app",
    },
    { file: "state/peerLinks.ts", read: "peerLinkEnvironment.names", sends: "peerLinks.names" },
    {
      file: "hooks/useHtmlRenderTheme.ts",
      read: "previewEnvironment.htmlPreviewTheme",
      sends: "subscribeHtmlPreviewTheme",
    },
    {
      file: "components/preview/usePreviewSession.ts",
      read: "createPreviewSessionSyncAtom(previewEnvironment)",
      sends: "preview.list",
      waits: "app",
    },
    {
      file: "components/preview/usePreviewSession.ts",
      read: "previewEnvironment.events",
      sends: "subscribePreviewEvents",
      waits: "app",
    },
    {
      file: "portDiscoveryState.ts",
      read: "previewEnvironment.discoveredServers",
      sends: "subscribeDiscoveredLocalServers",
      waits: "app",
    },
    {
      file: "components/chat/ThreadDetailsPanel.tsx",
      read: "useT3ProjectFileState",
      sends: "projects.readFile",
    },
    {
      file: "components/chat/ThreadAutomationsPanel.tsx",
      read: "serverEnvironment.scheduledTasksLive",
      sends: "scheduledTasks.subscribe",
      waits: "app",
    },
    {
      file: "state/runtimeModeLimits.ts",
      read: "serverEnvironment.providerRuntimeModeLimits",
      sends: "server.getProviderRuntimeModeLimits",
    },
  ],
  everyMachineFiles: [
    "components/ConnectDeviceApprovalCoordinator.tsx",
    "components/ProjectCloneToastCoordinator.tsx",
    "components/Sidebar.tsx",
    "components/sidebar/",
  ],
  otherScreens: ["components/onboarding/", "components/settings/", "components/workflows/"],
  later: {
    "components/BranchToolbarBranchSelector.tsx": ["vcsEnvironment.status"],
    "components/DiffPanel.tsx": ["vcsEnvironment.status"],
    "components/GitActionsControl.tsx": ["reviewEnvironment.diffPreview", "vcsEnvironment.status"],
    "components/PullRequestThreadDialog.tsx": ["vcsEnvironment.status"],
    "components/ReopenClosedViewShortcut.tsx": ["serverEnvironment.workflowsLive"],
    "components/ThreadStatusIndicators.tsx": ["vcsEnvironment.status"],
    "components/ThreadTerminalDrawer.tsx": ["terminalEnvironment.metadata"],
    "components/WorktreeBaseBranchPicker.tsx": ["vcsEnvironment.status"],
    "components/chat/BackgroundWorkDetails.tsx": ["orchestrationEnvironment.v2.commandOutput"],
    "components/chat/CommandOutputPanel.tsx": ["orchestrationEnvironment.v2.commandOutput"],
    "components/chat/ThreadRepositorySections.tsx": ["vcsEnvironment.status"],
    "components/chat/TimelineUserMessageRow.tsx": ["serverEnvironment.scheduledTasksLive"],
    "components/chat/useThreadFind.ts": ["orchestrationEnvironment.threadFindProgressive"],
    "components/chat/useWorktreeSetup.ts": ["vcsEnvironment.worktreeSetup"],
    "components/preview/agentOpenedPreviews.ts": ["deviceEnvironment.state"],
    "components/sidebar/SidebarThreadRow.tsx": ["vcsEnvironment.branch"],
    "hooks/useWorkspaceRevision.ts": ["vcsEnvironment.status"],
    "lib/resourceTelemetryState.ts": ["serverEnvironment.resourceTelemetry"],
    "state/device.ts": ["deviceEnvironment.state"],
    "state/terminalSessions.ts": [
      "terminalEnvironment.attach",
      "terminalEnvironment.metadataFeed",
      "terminalEnvironment.observe",
    ],
    "state/vcs.ts": ["vcsEnvironment.status"],
  },
};

export const MOBILE_READS: AppReads = {
  app: "apps/mobile",
  firstScreen: [
    {
      file: "features/connection/ConnectDeviceApprovalCoordinator.tsx",
      read: "authEnvironment.accessChanges",
      sends: "subscribeAuthAccess",
      everyMachine: true,
    },
    {
      file: "components/ProjectFavicon.tsx",
      read: "projectFaviconUrlAtom",
      sends: "assets.createUrl",
      everyMachine: true,
      waits: "client-runtime",
    },
    {
      file: "state/projectClones.ts",
      read: "sourceControlEnvironment.projectClones",
      sends: "subscribeProjectClones",
      everyMachine: true,
    },
    {
      file: "features/threads/ThreadRouteScreen.tsx",
      read: "vcsEnvironment.status",
      sends: "subscribeVcsStatus",
    },
    {
      file: "state/use-selected-thread-git-actions.ts",
      read: "createVcsStatusRevalidationAtomFamily",
      sends: "vcs.refreshStatus",
    },
    {
      file: "state/use-terminal-session.ts",
      read: "terminalEnvironment.metadata",
      sends: "subscribeTerminalMetadata",
    },
    {
      file: "state/use-thread-composer-state.ts",
      read: "orchestrationEnvironment.v2.promptSuggestion",
      sends: "orchestration.subscribePromptSuggestion",
      waits: "app",
    },
    { file: "state/peerLinks.ts", read: "peerLinkEnvironment.names", sends: "peerLinks.names" },
    {
      file: "features/threads/ThreadDetailScreen.tsx",
      read: "previewEnvironment.htmlPreviewTheme",
      sends: "subscribeHtmlPreviewTheme",
    },
    {
      file: "state/preview.ts",
      read: "previewEnvironment.list",
      sends: "preview.list",
      waits: "app",
    },
    {
      file: "state/preview.ts",
      read: "previewEnvironment.events",
      sends: "subscribePreviewEvents",
      waits: "app",
    },
    {
      file: "state/use-selected-thread-git-state.ts",
      read: "sourceControlEnvironment.discovery",
      sends: "server.discoverSourceControl",
      waits: "app",
    },
    {
      file: "state/queries.ts",
      read: "vcsEnvironment.listRefs",
      sends: "vcs.listRefs",
      // For the row of a draft whose branch has to be looked up.
      laterIn: ["features/threads/thread-list-items.tsx"],
      waits: "app",
    },
  ],
  everyMachineFiles: [
    "features/connection/ConnectDeviceApprovalCoordinator.tsx",
    "features/home/",
    "features/threads/thread-list-items.tsx",
    "state/assets.ts",
  ],
  otherScreens: ["features/settings/", "features/workflows/"],
  later: {
    "features/devices/DevicePreviewRouteScreen.tsx": ["deviceEnvironment.state"],
    "features/review/useReviewHeaderPresentation.tsx": ["vcsEnvironment.status"],
    "features/review/useReviewSections.ts": ["vcsEnvironment.status"],
    "features/terminal/ThreadTerminalRouteScreen.tsx": ["terminalEnvironment.metadata"],
    "features/threads/DraftThreadHeader.tsx": ["vcsEnvironment.status"],
    "features/threads/ThreadFeed.tsx": ["serverEnvironment.scheduledTasksLive"],
    "features/threads/ThreadQueueControl.tsx": ["serverEnvironment.scheduledTasksLive"],
    "features/threads/git/GitBranchesSheet.tsx": ["vcsEnvironment.branch"],
    "features/threads/git/GitCommitSheet.tsx": ["vcsEnvironment.status"],
    "features/threads/git/GitConfirmSheet.tsx": ["vcsEnvironment.status"],
    "features/threads/git/GitOverviewSheet.tsx": ["vcsEnvironment.status"],
    "features/threads/git/ThreadRepositoryRows.tsx": ["vcsEnvironment.status"],
    "features/threads/new-task-flow-provider.tsx": ["vcsEnvironment.status"],
    "features/threads/thread-command-output.tsx": ["orchestrationEnvironment.v2.commandOutput"],
    "features/threads/use-worktree-setup.ts": ["vcsEnvironment.worktreeSetup"],
    "state/device.ts": ["deviceEnvironment.state"],
    "state/use-terminal-session.ts": ["terminalEnvironment.attach", "terminalEnvironment.observe"],
  },
};

export const MOBILE_NITRO_READS: AppReads = {
  app: "apps/mobile-nitro",
  firstScreen: [
    {
      file: "features/connection/ConnectDeviceApprovalCoordinator.tsx",
      read: "authEnvironment.accessChanges",
      sends: "subscribeAuthAccess",
      everyMachine: true,
    },
    {
      file: "ui/ProjectFavicon.tsx",
      read: "projectFaviconUrlAtom",
      sends: "assets.createUrl",
      everyMachine: true,
      waits: "client-runtime",
    },
    {
      file: "widgets/homeWidgetsRuntime.ts",
      read: "serverEnvironment.homeWidgetsLive",
      sends: "homeWidgets.subscribe",
      everyMachine: true,
      waits: "app",
    },
    {
      file: "features/intents/intentsRuntime.ts",
      read: "serverEnvironment.scheduledTasksLive",
      sends: "scheduledTasks.subscribe",
      everyMachine: true,
      waits: "app",
    },
    {
      file: "features/thread/git/threadGit.ts",
      read: "vcsEnvironment.status",
      sends: "subscribeVcsStatus",
    },
    {
      file: "features/thread/git/threadGit.ts",
      read: "createVcsStatusRevalidationAtomFamily",
      sends: "vcs.refreshStatus",
    },
    {
      file: "state/terminal.ts",
      read: "terminalEnvironment.metadata",
      sends: "subscribeTerminalMetadata",
    },
    {
      file: "features/thread/usePromptSuggestion.ts",
      read: "orchestrationEnvironment.v2.promptSuggestion",
      sends: "orchestration.subscribePromptSuggestion",
      waits: "app",
    },
    {
      file: "state/preview.ts",
      read: "previewEnvironment.list",
      sends: "preview.list",
      waits: "app",
    },
    {
      file: "state/preview.ts",
      read: "previewEnvironment.events",
      sends: "subscribePreviewEvents",
      waits: "app",
    },
  ],
  everyMachineFiles: [
    "features/connection/ConnectDeviceApprovalCoordinator.tsx",
    "features/home/",
    "features/intents/",
    "widgets/",
  ],
  otherScreens: ["features/settings/", "features/workflows/"],
  later: {
    "features/devices/DevicePreviewScreen.tsx": ["deviceEnvironment.state"],
    "features/newChat/useDraftGitMenu.ts": ["vcsEnvironment.status"],
    "features/review/ThreadReviewScreen.tsx": ["vcsEnvironment.status"],
    "features/terminal/ThreadTerminalScreen.tsx": ["terminalEnvironment.metadata"],
    "features/thread/HomeWidgetCard.tsx": ["serverEnvironment.homeWidgetsLive"],
    "features/thread/ThreadBackgroundWorkScreen.tsx": ["orchestrationEnvironment.v2.commandOutput"],
    "features/thread/WorktreeSetupCard.tsx": ["vcsEnvironment.worktreeSetup"],
    "features/thread/git/GitCommitScreen.tsx": ["vcsEnvironment.status"],
    "state/device.ts": ["deviceEnvironment.state"],
    "state/projectClones.ts": ["sourceControlEnvironment.projectClones"],
    "state/server.ts": ["serverEnvironment.scheduledTasksLive"],
    "state/terminal.ts": ["terminalEnvironment.attach", "terminalEnvironment.observe"],
  },
};
