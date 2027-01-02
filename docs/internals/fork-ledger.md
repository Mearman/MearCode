# Fork ledger

Where MearCode differs from [pingdotgg/t3code](https://github.com/pingdotgg/t3code): every feature MearCode adds, every behaviour it changes and everything it removes. Anything not listed here behaves as upstream does. Keep it current in the same change that alters the difference.

How to keep it:

- A change that adds or alters behaviour upstream does not have adds or updates the entry that owns it, or writes a new one, in the same pull request. Say what differs from upstream, not how the code does it.
- A new entry needs `Paths` (the files that carry the difference, as globs) and `Refs` (the pull requests or commits that introduced it). Put detail that does not fit in an entry in a page under `docs/`, and link it from the entry.
- When upstream adopts a behaviour, or the fork drops one, delete the entry or narrow its `Paths`. A glob that matches nothing that differs from upstream fails the check.
- After `git fetch origin upstream`, `node .github/scripts/fork-ledger.cjs --upstream origin/upstream` fails when a file differs from upstream and no entry claims it, when a glob matches nothing that differs, or when an entry cites nothing. The `upstream` branch is the one [the sync workflow](../../.github/workflows/sync-upstream.yml) keeps equal to upstream's `main`. [The Fork ledger workflow](../../.github/workflows/fork-ledger.yml) runs it on every pull request and on `main`, and fails a pull request that adds a file outside [Not listed](#not-listed) unless it also changes this file or its description says `Ledger: none (<reason>)`.
- The entries under Clients, Documentation and Repository tooling list the directories whose files differ from upstream, because the behaviour those files carry is described by the entries above them. A file in a directory they do not list needs an entry of its own.
- The check proves a file is claimed. It does not prove an entry is accurate, or that a change inside an already claimed file was written up. Read the entry when you change its files.

`Paths` are globs: `**` crosses directories, `*` does not. `Refs` lists the commit that introduced the entry and the pull requests that changed most of its files; `git log <upstream>..main` limited to an entry's paths gives the whole history. The [connectivity design](connectivity/README.md) states the intended behaviour of the connection features below.

Features of the earlier fork that were not rebuilt on upstream, such as session sync with Claude Code and the mesh channel, are not in the tree and so not here. The `backup/main-before-rebuild-20261222` branch keeps them as reference.

## Identity and distribution

### MearCode's own name, icons and identity

MearCode claims none of the names, paths or link schemes T3 Code does: its command is `mearcode`, its data is in `~/.mearcode`, and its desktop profile, background service, Linux package and bundle id are its own. Every product name, icon and wordmark in the apps, installers, mobile apps and docs is MearCode's, and the apps say they are an unofficial fork.

- Paths: `packages/shared/src/productIdentity.ts`, `packages/shared/src/productName.ts`, `assets/mearcode/**`, `assets/prod/**`, `assets/dev/**`, `assets/nightly/**`, `scripts/rebrand-mearcode.ts`, `scripts/export-mearcode-icons.ts`, `scripts/apply-web-brand-assets.ts`, `scripts/lib/product-name-*.ts`, `scripts/check-fork-*`, `apps/web/src/branding.ts`, `apps/web/src/legalLinks.ts`, `apps/web/src/components/AppWordmark.tsx`, `apps/web/src/components/T3AppIcon.tsx`, `apps/web/src/components/T3Wordmark.tsx`, `apps/web/src/components/t3WordmarkPath.ts`, `apps/web/public/**`, `apps/docs/**`, `apps/mobile/babel-plugin-product-name.cjs`, `apps/mobile/src/lib/productName.ts`, `apps/mobile/src/components/**`, `apps/mobile/assets/**`, `apps/mobile/app.config.ts`, `apps/mobile-nitro/android/app/src/main/res/**`, `apps/desktop/resources/**`, `apps/desktop/src/app/DesktopAppIdentity.ts`, `apps/desktop/src/app/DesktopAssets.ts`, `apps/desktop/src/app/DesktopEnvironment.ts`, `apps/desktop/src/app/DesktopStatePaths.ts`, `apps/desktop/src/app/DesktopUserData.ts`, `apps/desktop/src/app/DesktopCliCommand.ts`, `apps/desktop/src/app/DesktopCliShim.ts`, `apps/desktop/src/app/DesktopLinuxUrlHandler.ts`, `apps/server/src/forkIdentity*`, `SECURITY.md`, `CONTRIBUTING.md`, `.github/ISSUE_TEMPLATE/**`, `.github/pull_request_template.md`, `.github/SECURITY.md`
- Refs: introduced in `401be443ef`; main pull requests [#27](https://github.com/Mearman/MearCode/pull/27), [#370](https://github.com/Mearman/MearCode/pull/370), [#424](https://github.com/Mearman/MearCode/pull/424), [#449](https://github.com/Mearman/MearCode/pull/449), [#577](https://github.com/Mearman/MearCode/pull/577)

### MearCode runs beside T3 Code <!-- product-name: keep -->

MearCode refuses to open T3 Code's data folder, because it applies database migrations T3 Code does not have, and keeps its own background service, single-instance lock and link scheme. A CI check proves a fork build shares no name with upstream. See the "Running beside T3 Code" section of the [README](../../README.md).

- Paths: `apps/desktop/src/backend/DesktopHomeOwner.ts`, `packages/shared/src/upstreamHome.ts`, `scripts/check-fork-coexistence.sh`
- Refs: introduced in `9a6c204c21`; main pull requests [#472](https://github.com/Mearman/MearCode/pull/472)

### Import from T3 Code <!-- product-name: keep -->

`mearcode import` copies T3 Code's threads, projects and settings into a fresh MearCode home, leaving T3 Code untouched. Imported threads are read-only and can be forked to continue them, a copied database resumes none of the original's work, and Wrapped counts imported history. See [Import](../user/import.md). <!-- product-name: keep -->

- Paths: `apps/server/src/homeImport/**`, `apps/server/src/cli/import.ts`, `apps/server/src/persistence/databaseLiveState.ts`, `docs/user/import.md`, `packages/shared/src/wrappedImported.ts`
- Refs: introduced in `02d136ccd0`; main pull requests [#153](https://github.com/Mearman/MearCode/pull/153), [#345](https://github.com/Mearman/MearCode/pull/345), [#381](https://github.com/Mearman/MearCode/pull/381), [#398](https://github.com/Mearman/MearCode/pull/398), [#424](https://github.com/Mearman/MearCode/pull/424), [#466](https://github.com/Mearman/MearCode/pull/466)

### Fork migration history

MearCode's own database tables are named `fork_*` and have their own migration history, so upstream's migration ids stay free for upstream and its migrator never skips one. A server refuses a fork history it does not know before it writes anything, the ids of the earlier fork are reserved, and self-update checks the history before it switches.

- Paths: `apps/server/src/persistence/ForkMigrations.ts`, `apps/server/src/persistence/databaseMigrationHead.ts`, `apps/server/src/persistence/initializeV2Database.ts`, `apps/server/src/persistence/Migrations.ts`, `apps/server/src/persistence/Sqlite.ts`, `apps/server/scripts/migrate-dev-db.ts`
- Refs: introduced in `7e061b1eb1`; main pull requests [#398](https://github.com/Mearman/MearCode/pull/398)

### Release pipeline, packaging and installers

MearCode builds, signs and publishes itself: semantic-release versions, desktop builds for macOS (signed with its own certificate), Linux and Windows (unsigned) under its own bundle ids, an Android APK, Homebrew tap and Scoop bucket manifests, `install.sh` and `install.ps1` that install this repository's releases, and a CLI, desktop app and mobile apps that take their updates from this repository's release feed. Upstream's release and deployment workflows are disabled. See [Release](../operations/03_release.md#mearcode).

- Paths: `.github/workflows/mearcode-*.yml`, `.github/workflows/release-desktop.yml`, `.github/workflows/mobile-nitro-cd.yml`, `.github/actions/attach-mearcode-macos-assets/**`, `.github/actions/build-nitro-android/**`, `.github/scripts/hermes-crypto-vectors.sh`, `release.config.ts`, `packaging/**`, `Casks/**`, `Formula/**`, `bucket/**`, `scripts/mearcode-*`, `scripts/lib/release-repository.ts`, `scripts/lib/gt-hash.ts`, `scripts/check-release-repository-bundle.sh`, `scripts/build-desktop-artifact.ts`, `scripts/install.sh`, `scripts/install.ps1`, `scripts/merge-*update-manifests.ts`, `packages/shared/src/cliRelease.ts`, `apps/server/src/cloud/selfUpdate.ts`, `apps/server/src/cli/update.ts`, `apps/desktop/src/updates/**`, `docs/operations/03_release.md`, `docs/user/updating.md`, `docs/user/install.md`, `patches/**`
- Refs: introduced in `401be443ef`; main pull requests [#27](https://github.com/Mearman/MearCode/pull/27), [#345](https://github.com/Mearman/MearCode/pull/345), [#370](https://github.com/Mearman/MearCode/pull/370), [#424](https://github.com/Mearman/MearCode/pull/424), [#427](https://github.com/Mearman/MearCode/pull/427), [#577](https://github.com/Mearman/MearCode/pull/577)

### Upstream sync

The `upstream` branch copies upstream's `main` every hour, with one pull request from it into the default branch, and a daily run checks how the next upstream release behaves against MearCode's clients and servers. The default branch is never rewritten by a sync.

- Paths: `.github/workflows/sync-upstream.yml`, `.github/workflows/mirror-t3code.yml`, `.github/workflows/stock-*.yml`, `.github/actions/stock-check/**`, `scripts/stock-*`, `scripts/stock-*/**`
- Refs: introduced in `401be443ef`; main pull requests [#27](https://github.com/Mearman/MearCode/pull/27), [#370](https://github.com/Mearman/MearCode/pull/370), [#398](https://github.com/Mearman/MearCode/pull/398), [#415](https://github.com/Mearman/MearCode/pull/415), [#438](https://github.com/Mearman/MearCode/pull/438), [#577](https://github.com/Mearman/MearCode/pull/577)

### Fork ledger

This page and the check that keeps it complete: a script, its tests and a workflow that runs it on every pull request.

- Paths: `docs/internals/fork-ledger.md`, `.github/scripts/fork-ledger.cjs`, `.github/workflows/fork-ledger.yml`
- Refs: [#620](https://github.com/Mearman/MearCode/pull/620)

### Removed from upstream

The t3.codes marketing site, its images and the status app are gone, as are upstream's repository readme assets.

- Paths: `apps/marketing/**`, `infra/status/**`, `.github/readme/**`
- Refs: introduced in `d23dd7c7f0`

## Threads and conversations

### Threads as tabs, panes and windows

Several threads can be on screen at once: split panes, a thread's chat, panel and terminal drawer as tabs in any pane, tabs dragged between panes and windows, popped-out thread windows, and a browser tab that keeps running when its thread changes window. Tabs move, close and reopen from the keyboard, the command palette and menus, and phones and tablets keep several chats and panels open. See [Thread sidebar](../user/thread-sidebar.md#view-threads-side-by-side).

- Paths: `apps/web/src/chatPanes.ts`, `apps/web/src/threadTabs.ts`, `apps/web/src/threadPopout*`, `apps/web/src/workspaceLayoutStore.ts`, `apps/web/src/workspaceSurfaces.ts`, `apps/web/src/closedViewStore.ts`, `apps/web/src/reopenClosedView.ts`, `apps/web/src/rightPanelStore.ts`, `apps/web/src/terminalUiStateStore.ts`, `apps/web/src/browser/**`, `apps/web/src/components/workspace/**`, `apps/web/src/components/PoppedOutChat.tsx`, `apps/web/src/components/ThreadPopoutHost.tsx`, `apps/web/src/components/threadPopoutChat.ts`, `apps/web/src/components/ReopenClosedViewShortcut.tsx`, `apps/web/src/components/CommandPaletteChatPaneItems.tsx`, `apps/web/src/components/RightPanelTabs.tsx`, `apps/web/src/components/chat/ChatTabPanes.tsx`, `apps/web/src/components/chat/ChatRightPanel.tsx`, `apps/web/src/components/chat/ChatTerminalDrawers.tsx`, `apps/web/src/components/chat/RightPanelSurfaceContent.tsx`, `apps/web/src/components/chat/SideThreadPane.tsx`, `apps/web/src/components/chat/ThreadCrumbMenu.tsx`, `apps/web/src/components/terminal/reopenTerminals.ts`, `apps/web/src/components/terminal/useTerminalTabActions.ts`, `apps/web/src/components/terminal/useThreadTerminalActions.ts`, `apps/web/src/components/ui/window-overlay.tsx`, `apps/web/src/hooks/useProactivePanels.ts`, `apps/web/src/hooks/useRightPanelSurfaceClose.ts`, `apps/web/src/lib/sideChatPane.ts`, `apps/web/src/lib/stageWindow.ts`, `apps/web/src/lib/threadAncestors.ts`, `apps/web/src/lib/terminalFocus.ts`, `apps/web/src/lib/workspaceFocus.ts`, `apps/web/src/lib/cycleThreadTerminal.ts`, `apps/web/src/lib/revealThreadTerminal.ts`, `apps/web/src/lib/previewFocus.ts`, `apps/web/src/shortcuts/chatPaneCommands.ts`, `apps/desktop/src/window/**`, `apps/desktop/src/ipc/methods/window.ts`, `packages/client-runtime/src/openChats.ts`, `packages/client-runtime/src/panelTabs.ts`, `packages/client-runtime/src/workspaceLayout.ts`, `packages/client-runtime/src/workspaceTabs.ts`, `apps/mobile/src/features/layout/**`, `apps/mobile/src/features/threads/usePanelTabs.ts`, `apps/mobile-nitro/src/features/thread/ChatTabsRow.tsx`, `apps/mobile-nitro/src/features/thread/ThreadSplitView.tsx`, `apps/mobile-nitro/src/features/thread/usePanelTabs.ts`, `apps/mobile-nitro/src/navigation/**`
- Refs: introduced in `3a5c9868eb`

### A held modifier says where something opens

Click and Enter open in place, Cmd/Ctrl or a middle click opens a background tab and Cmd/Ctrl+Shift opens a split beside, falling back to a focused tab with no room. Upstream opens a new window or ignores the modifier; here the window stays on menus and Shift+click of a thread link. Navigation and in-app links that no item answers itself are handled the same way, and on tablets a held modifier on a tap opens a thread in a tab or beside the chat. A lint rule keeps new clickable items from opening without an intent. See [Thread sidebar](../user/thread-sidebar.md#view-threads-side-by-side).

- Paths: `packages/client-runtime/src/activation.ts`, `packages/client-runtime/src/sideThread.ts`, `apps/web/src/activation/**`, `apps/web/src/hooks/useSideThreadTrigger.ts`, `apps/web/src/components/ThreadContextChip.tsx`, `apps/web/src/components/chat/MarkdownThreadLink.tsx`, `apps/web/src/components/chat/ThreadActivityBanners.tsx`, `apps/web/src/components/sidebar/SidebarThreadRow.tsx`, `apps/web/src/components/sidebar/SidebarDraftBlock.tsx`, `apps/web/src/components/Sidebar.tsx`, `oxlint-plugin-t3code/rules/no-activation-bypass.ts`, `apps/mobile/modules/t3-composer-editor/android/src/main/java/expo/modules/t3composereditor/T3ComposerEditorView.kt`, `apps/web/src/browser/browserLinkTarget.ts`, `apps/web/src/browser/useOpenLink.ts`, `apps/web/src/components/AgentOutputs.tsx`, `apps/web/src/components/ChatMarkdown.tsx`, `apps/web/src/components/CommandPalette.logic.ts`, `apps/web/src/components/CommandPalette.tsx`, `apps/web/src/components/CommandPaletteResults.tsx`, `apps/web/src/components/DiffPanel.tsx`, `apps/web/src/components/ThreadNotificationCoordinator.tsx`, `apps/web/src/components/chat/ChatComposer.tsx`, `apps/web/src/components/chat/ChatHeader.tsx`, `apps/web/src/components/chat/MarkdownFileLink.tsx`, `apps/web/src/components/chat/RelayedQuestions.tsx`, `apps/web/src/components/chat/ThreadHandoffBanner.tsx`, `apps/web/src/components/chat/ThreadServersPanel.tsx`, `apps/web/src/components/chat/TimelineWorkEntryRow.tsx`, `apps/web/src/components/chat/UserMessageContextChips.tsx`, `apps/web/src/components/chat/chatViewSend.ts`, `apps/web/src/components/chat/useComposerSend.ts`, `apps/web/src/components/chat/useMultipleModelSend.ts`, `apps/web/src/components/files/FileBrowserPanel.tsx`, `apps/web/src/components/files/FilePreviewPanel.tsx`, `apps/web/src/components/files/ProjectFilePicker.tsx`, `apps/web/src/components/issue/IssueRow.tsx`, `apps/web/src/components/issue/IssuesPage.tsx`, `apps/web/src/components/projectScriptEditor.tsx`, `apps/web/src/components/pullRequest/PullRequestListGroups.tsx`, `apps/web/src/components/pullRequest/PullRequestRow.tsx`, `apps/web/src/components/pullRequest/PullRequestsPage.tsx`, `apps/web/src/components/search/ProjectContentSearchDialog.tsx`, `apps/web/src/components/settings/ScheduledTasksSettings.tsx`, `apps/web/src/components/settings/SharedThreadsSettings.tsx`, `apps/web/src/components/settings/StorageSettings.tsx`, `apps/web/src/components/sidebar/SidebarHostPressureWarning.tsx`, `apps/web/src/lib/openIssueLink.ts`, `apps/web/src/lib/openPullRequestLink.ts`, `apps/web/src/lib/sideChatPane.ts`, `apps/web/src/state/linkedThreadView.ts`, `oxlint-plugin-t3code/index.ts`, `oxlint-plugin-t3code/activation-exemptions.json`, `packages/client-runtime/package.json`, `scripts/smoke-desktop-browser.ts`, `vite.config.ts`, `apps/mobile-nitro/src/features/issues/IssueScreen.tsx`, `apps/mobile-nitro/src/features/pull-requests/pullRequestAgent.ts`, `apps/mobile-nitro/src/features/workflows/WorkflowSubject.tsx`, `apps/mobile-nitro/src/ui/uikit.ts`, `apps/web/src/components/diffs/DiffFileTree.tsx`, `apps/web/src/components/issue/IssueDetailPanel.tsx`, `apps/web/src/components/pullRequest/guide/GuideTour.tsx`, `apps/web/src/speech/readAloudHighlight.ts`, `apps/mobile/src/features/workflows/WorkflowStepSheet.tsx`, `apps/mobile/src/features/workflows/WorkflowRunRouteScreen.tsx`, `apps/mobile/src/features/workflows/WorkflowSubject.tsx`, `apps/mobile/src/features/pull-requests/usePullRequestThreads.ts`
- Refs: main pull requests [#626](https://github.com/Mearman/MearCode/pull/626)

### Sidebar groups and project folders have shelves

A group or project folder lists the threads that need you or are idle, with Working, Snoozed and Settled shelves underneath. Each shelf starts closed, shows a count and steps through more or fewer threads, and the older settled threads sit on their own shelf. See [Thread sidebar](../user/thread-sidebar.md).

- Paths: `apps/web/src/components/sidebar/**`, `apps/web/src/components/Sidebar*`, `apps/web/src/lib/sidebarTree.ts`, `apps/web/src/state/olderSettledShelf.ts`, `packages/client-runtime/src/state/headingOlder.ts`, `packages/client-runtime/src/state/olderSettledThreads.ts`, `packages/client-runtime/src/state/idleThreadPages.ts`, `apps/mobile/src/state/olderSettledShelf.ts`, `apps/mobile-nitro/src/state/olderSettledShelf.ts`, `apps/mobile/src/features/threads/use-thread-list-shelf-preferences.ts`
- Refs: introduced in `1c12274c8f`; main pull requests [#27](https://github.com/Mearman/MearCode/pull/27), [#345](https://github.com/Mearman/MearCode/pull/345), [#443](https://github.com/Mearman/MearCode/pull/443), [#449](https://github.com/Mearman/MearCode/pull/449), [#489](https://github.com/Mearman/MearCode/pull/489), [#577](https://github.com/Mearman/MearCode/pull/577)

### A queued message says why it waits

Each queued message shows its place in line and why it has not started. When a turn is stopped, fails, its provider is disabled or the server restarts, the queue pauses in order, the thread says why and offers the step that releases it, and a new message runs the held ones or cancels them. Agents and `mearcode thread queue` read and change the queue. See [Composer](../user/composer.md).

- Paths: `packages/shared/src/queueHold.ts`, `packages/shared/src/queueWait.ts`, `packages/shared/src/queuedRunOrder.ts`, `packages/client-runtime/src/state/queueHold.ts`, `packages/client-runtime/src/state/queueStatus.ts`, `packages/client-runtime/src/state/threadCommandQueue.ts`, `apps/web/src/components/chat/QueueHoldLine.tsx`, `apps/web/src/components/chat/QueuedRunsControl.tsx`, `apps/web/src/components/chat/ComposerHeldRunsBanner.tsx`, `apps/web/src/components/chat/useHeldRunsBanner.tsx`, `apps/web/src/components/chat/useShowSendPoint.ts`, `packages/client-runtime/src/sendPoint.ts`, `**/QueueHoldCard.*`, `**/queueHoldCard.logic.ts`, `apps/mobile/src/features/threads/ThreadQueueControl.tsx`, `apps/mobile-nitro/src/features/thread/QueueSheet.tsx`, `apps/server/src/orchestration-v2/KeyedHolds.ts`, `apps/server/src/mcp/threadQueue.ts`, `apps/server/src/orchestration-v2/latestBackgroundTurns.ts`, `apps/server/src/orchestration-v2/sessionBackgroundWork.ts`
- Refs: introduced in `48ef635bf1`; main pull requests [#382](https://github.com/Mearman/MearCode/pull/382), [#398](https://github.com/Mearman/MearCode/pull/398), [#429](https://github.com/Mearman/MearCode/pull/429), [#449](https://github.com/Mearman/MearCode/pull/449), [#482](https://github.com/Mearman/MearCode/pull/482), [#485](https://github.com/Mearman/MearCode/pull/485)

### Quiet and not-started runs, and ways to recover

A thread whose agent has reported nothing for a long time is marked Quiet, and one whose turn never began is marked Not started. The notice says what was last seen and offers Keep waiting, Retry, Stop and continue, Switch provider or Stop and move, showing only the actions that can work. A delegated task waiting for a usage limit is Waiting, not Quiet. See [Composer](../user/composer.md#when-the-agent-goes-quiet-or-never-starts).

- Paths: `apps/server/src/orchestration-v2/RunLiveness.ts`, `packages/client-runtime/src/state/runLiveness.ts`, `packages/client-runtime/src/state/runRecovery.ts`, `**/RunLivenessCard.tsx`, `**/RecoveryAction.tsx`, `apps/web/src/components/chat/RunRecoveryActions.tsx`, `**/runRecovery.ts`, `**/shownRunStop.ts`, `docs/internals/connectivity/run-liveness.md`
- Refs: introduced in `e18c468b61`; main pull requests [#443](https://github.com/Mearman/MearCode/pull/443), [#488](https://github.com/Mearman/MearCode/pull/488)

### Turns that a lost provider or a restart cut go on

A turn cut by a lost provider connection or a server restart continues by itself before the queue, and says what the provider lost. A Stop ends the continuation, a restart under a compaction holds nothing back, and a conversation that is too large or did not compact says so.

- Paths: `apps/server/src/orchestration-v2/SelfSentCompaction.ts`, `apps/server/src/orchestration-v2/ProviderContinuationService.ts`, `apps/server/src/orchestration-v2/RestartContinuation.ts`, `apps/server/src/orchestration-v2/RestartBackgroundNote.ts`, `apps/server/src/orchestration-v2/IdleCompaction.ts`, `apps/server/src/orchestration-v2/ProviderRuntimeRecoveryService.ts`, `packages/client-runtime/src/state/contextFailure.ts`, `**/ContextFailureBanner.tsx`, `**/ContextFailureCard.tsx`, `packages/shared/src/orchestrationV2PendingBackgroundWork.ts`, `packages/shared/src/orchestrationV2ThreadError.ts`
- Refs: introduced in `abd212346b`; main pull requests [#345](https://github.com/Mearman/MearCode/pull/345), [#429](https://github.com/Mearman/MearCode/pull/429), [#488](https://github.com/Mearman/MearCode/pull/488), [#577](https://github.com/Mearman/MearCode/pull/577)

### Stop, Force stop and settling a busy thread

A stored Stop never ends a run that began after it was pressed. A Force stop closes a hung agent, ends background work in every live session of the thread and records itself as a Stop. A busy thread can be settled when it finishes, or stopped and settled, and settling asks before it ends running work. A thread with unread output does not settle by itself.

- Paths: `apps/server/src/orchestration-v2/CommandRefusal.ts`, `apps/server/src/orchestration-v2/CommandReceiptStore.ts`, `apps/server/src/orchestration-v2/PendingRequestsRead.ts`, `apps/server/src/orchestration-v2/ThreadChanges.ts`, `packages/client-runtime/src/state/threadSettle.ts`, `packages/client-runtime/src/state/threadSettled.ts`
- Refs: introduced in `8019c1b3cc`; main pull requests [#345](https://github.com/Mearman/MearCode/pull/345), [#398](https://github.com/Mearman/MearCode/pull/398)

### Questions relayed from other threads

An agent in one thread can show the question another thread is waiting on, with its original text and options, so that it is answered in either place and leaves both once answered. A waiting request loads without its thread, says when it did not load and offers to retry. See [Subagents](../user/subagents.md#questions-from-other-threads).

- Paths: `apps/server/src/orchestration-v2/relayedQuestions.ts`, `apps/server/src/peer/remoteQuestion.ts`, `apps/server/src/orchestration-v2/DelegatedTaskQuestionReactor.ts`, `**/RelayedQuestions.tsx`, `**/relayed-questions.ts`, `**/relayedQuestions.ts`, `**/WaitingRequestCards.tsx`, `packages/client-runtime/src/state/pendingRequests.ts`, `packages/shared/src/waitingCards.ts`
- Refs: introduced in `68fa0e1a11`; main pull requests [#435](https://github.com/Mearman/MearCode/pull/435), [#489](https://github.com/Mearman/MearCode/pull/489)

### Every answer says who gave it

The server stamps each answer to a question with its author and ignores any author a client sends. An agent's answer is stored and delivered as an agent's message, never as the person's, and a held question's agent is told when the answer was not the person's where its provider has room for that. Clients name who answered, and show an answer stored without an author as unknown. See [Requests and items](exchange-items.md#who-answered).

- Paths: `packages/contracts/src/assistantCitations.ts`, `packages/client-runtime/src/work-log/userInput.ts`, `apps/server/src/orchestration-v2/RuntimeRequestService.ts`, `apps/server/src/mcp/linkOrigin.test.ts`
- Refs: introduced in [#622](https://github.com/Mearman/MearCode/pull/622)

### Agent outputs

Agents declare what they delivered (`declare_output`), and Outputs in a thread, and beside the thread list across connected threads, lists results newest first with read and done marks. A stock T3 Code server gets the same through `mearcode outputs-mcp`. See [Agent outputs](../user/agent-outputs.md). <!-- product-name: keep -->

- Paths: `apps/server/src/cli/agentOutputsMcp.ts`, `apps/server/src/mcp/AgentOutputsMcp.ts`, `apps/server/src/orchestration-v2/agentOutputStorage.ts`, `packages/contracts/src/agentOutput.ts`, `packages/shared/src/agentOutputContents.ts`, `**/AgentOutputs.tsx`, `**/agentOutputs.ts`, `docs/user/agent-outputs.md`
- Refs: introduced in `ee4704d0e5`

### Message links, replies and citations

A message has a link that opens its thread at that message, loading older history if needed, and can be replied to or cited in the composer. Agents take thread links and follow moved threads. See [Prompt links](../user/prompt-links.md#message-links).

- Paths: `apps/web/src/components/chat/MessageLinkButton.tsx`, `apps/web/src/components/chat/MessageReplyButton.tsx`, `apps/web/src/components/chat/useMessageLinkJump.ts`, `apps/web/src/components/chat/useTimelineEntryJump.ts`, `apps/web/src/components/chat/timelineEntryRow.ts`, `apps/web/src/components/chat/AssistantCitationChip.tsx`, `apps/web/src/components/chat/AssistantCitationSource.tsx`, `apps/web/src/components/chat/AssistantSelectionToolbar.tsx`, `apps/web/src/components/chat/MarkdownThreadLink.tsx`, `apps/web/src/components/promptLinks/**`, `apps/web/src/lib/assistantCitationNavigation.ts`, `apps/web/src/lib/assistantTextSelection.ts`, `apps/mobile/src/features/threads/MessageLinkButton.tsx`, `apps/mobile/src/lib/assistantCitationSelection.ts`, `apps/mobile-nitro/src/features/thread/MessageAgentSender.tsx`, `apps/mobile-nitro/src/features/thread/AssistantCitationSheet.tsx`, `packages/client-runtime/src/userMessage.ts`, `packages/client-runtime/src/threadMessageJump.ts`, `packages/client-runtime/src/linkedThread.ts`, `packages/client-runtime/src/linkRequest.ts`, `packages/shared/src/assistantCitations.ts`, `packages/shared/src/threadLinks.ts`, `packages/shared/src/promptLinks.ts`, `packages/shared/src/threadConversation.ts`, `packages/contracts/src/assistantCitations.ts`, `docs/user/prompt-links.md`
- Refs: introduced in `566e3aa3f8`; main pull requests [#27](https://github.com/Mearman/MearCode/pull/27), [#382](https://github.com/Mearman/MearCode/pull/382), [#401](https://github.com/Mearman/MearCode/pull/401), [#422](https://github.com/Mearman/MearCode/pull/422), [#429](https://github.com/Mearman/MearCode/pull/429)

### Delegated tasks know their siblings

A delegated subagent is told which other tasks its parent has running, and on which machine, and can message them. A child's failure reaches its parent as a failure, with the reset time of a usage limit. See [Subagents](../user/subagents.md).

- Paths: `apps/server/src/orchestration-v2/siblingTasks.ts`, `apps/server/src/orchestration-v2/DelegateLaunches.ts`, `apps/server/src/peer/RemoteDelegation.ts`, `packages/provider-core/src/server/listedTaskIds.ts`, `packages/provider-core/src/server/subagentProjection.ts`, `packages/provider-core/src/server/orchestrationInstructions.ts`, `packages/client-runtime/src/state/subagentDisplay.ts`, `packages/client-runtime/src/state/subagentRuntime.ts`
- Refs: introduced in `c35a2890be`; main pull requests [#382](https://github.com/Mearman/MearCode/pull/382), [#443](https://github.com/Mearman/MearCode/pull/443), [#487](https://github.com/Mearman/MearCode/pull/487)

### Pull request watches can mute comments

A pull request watch wakes its thread on reviews and checks, and a filter mutes comment events. See [Workflows](../user/workflows.md).

- Paths: `packages/shared/src/pullRequestWatchWake.ts`, `packages/client-runtime/src/pullRequestWatchFilter.ts`, `**/PullRequestWatchFilter.tsx`, `apps/server/src/pullRequest/PullRequestWatchService.ts`
- Refs: introduced in `345aed0249`

### Code fences in the composer pair up

In the composer, `Enter` keeps indentation inside a code block, `Tab` indents, a closing fence exits the block, and a fence added around existing text joins the text into one block, whichever fence is added last.

- Paths: `packages/client-runtime/src/composerEditor/**`, `apps/web/src/components/ComposerPromptEditorTiptap.tsx`
- Refs: introduced in `20ebf7d0dd`

## Saved copies, the outbox and the connection

### The outbox and saved copies

What a person does on a device is kept by that device until the machine has it, and takes effect at most once: one outbox holds sends, settles and snoozes. Recent, unread and waiting threads can be saved before they are opened, open at once on a slow connection, and say how old the copy is. See [Connectivity](connectivity/outbox.md).

- Paths: `packages/client-runtime/src/platform/**`, `packages/client-runtime/src/state/commandOutbox.ts`, `packages/client-runtime/src/state/outboxNotices.ts`, `packages/client-runtime/src/state/savedCopy.ts`, `packages/client-runtime/src/state/threadPageSaver.ts`, `packages/client-runtime/src/state/storedActionKinds.ts`, `packages/client-runtime/src/state/openingThread.ts`, `packages/client-runtime/src/state/provisionalRowHold.ts`, `packages/client-runtime/src/state/silentEnvironments.ts`, `packages/client-runtime/src/rpc/loadOrder.ts`, `**/commandOutboxStore.ts`, `**/command-outbox-*.ts`, `**/commandOutboxFiles.ts`, `**/syncStampStore.ts`, `**/threadCopyIndex.ts`, `**/outboxNotice*.ts`, `**/OutboxNoticeToasts.tsx`, `**/useProvisionalRowHold.*`, `**/useSavedCopyLabel.ts`, `**/savedDraftAttachment.ts`, `**/newChatStorage.ts`, `apps/web/src/connection/threadTriageOutboxStore.ts`, `apps/mobile/src/state/thread-outbox-*.ts`, `apps/mobile-nitro/src/state/threadOutbox.ts`, `docs/internals/connectivity/outbox.md`, `docs/internals/connectivity/load-priority.md`
- Refs: introduced in `e18c468b61`; main pull requests [#398](https://github.com/Mearman/MearCode/pull/398), [#401](https://github.com/Mearman/MearCode/pull/401), [#410](https://github.com/Mearman/MearCode/pull/410), [#449](https://github.com/Mearman/MearCode/pull/449), [#489](https://github.com/Mearman/MearCode/pull/489), [#497](https://github.com/Mearman/MearCode/pull/497)

### Routes, slow links and why a connection failed

Each route to a machine shows its source, last success and latest failure. A failed connection names the cause (local network, certificate, version, a blocked path) and how to fix it, a slow route is tried beside one that never answers, and a machine whose replies keep taking a second or more is marked Slow connection. See [Remote access](../user/remote-access.md#slow-connections).

- Paths: `packages/client-runtime/src/connection/**`, `packages/client-runtime/src/environmentsMap.ts`, `packages/client-runtime/src/environmentAccess.ts`, `packages/client-runtime/src/accessSettings.ts`, `packages/client-runtime/src/state/environmentServers.ts`, `packages/client-runtime/src/state/environmentShells.ts`, `apps/web/src/connection/**`, `apps/web/src/components/settings/ConnectionDiagnosisDetails.tsx`, `apps/web/src/components/settings/ConnectionsSettings.tsx`, `apps/web/src/components/settings/EnvironmentRoutesList.tsx`, `apps/web/src/components/settings/EnvironmentsMapDetails.tsx`, `apps/web/src/components/settings/SavedEnvironmentRows.tsx`, `apps/web/src/components/settings/AddEnvironmentDialog.tsx`, `apps/mobile/src/connection/**`, `apps/mobile/src/features/connection/**`, `apps/mobile-nitro/src/connection/**`, `apps/server/src/environment/DirectEndpoints.ts`, `docs/internals/connectivity/routes-and-health.md`, `docs/internals/connectivity/self-healing.md`, `docs/user/t3-connect-troubleshooting.md`
- Refs: introduced in `e18c468b61`; main pull requests [#27](https://github.com/Mearman/MearCode/pull/27), [#415](https://github.com/Mearman/MearCode/pull/415), [#422](https://github.com/Mearman/MearCode/pull/422), [#427](https://github.com/Mearman/MearCode/pull/427), [#449](https://github.com/Mearman/MearCode/pull/449), [#454](https://github.com/Mearman/MearCode/pull/454)

### Folders and disks that do not answer

When a project folder, disk or saved secret cannot be read, MearCode says so with the path and what to do. Lookups of user folders run in bounded lanes, so one stalled network drive no longer blocks the server or hides healthy projects, and a blocked path stays listed until it works or is gone. See [Diagnostics](../user/diagnostics.md#when-a-machine-cannot-read-a-folder).

- Paths: `apps/server/src/process/blockedPaths.ts`, `apps/server/src/process/probeSlots.ts`, `apps/server/src/process/startTurns.ts`, `apps/server/src/process/NonBlockingSpawner.ts`, `apps/server/src/process/ProcessLauncher.ts`, `apps/server/src/process/SpawnWorker.ts`, `apps/server/src/project/Scanner*`, `apps/server/src/project/scannerFilesWorker.ts`, `apps/server/src/project/sqliteRows.ts`, `apps/server/src/project/AgentSession*`, `apps/server/src/workspace/folderAccess.ts`, `apps/server/src/observability/blockingWork.ts`, `apps/server/src/commandReadiness.ts`, `packages/shared/src/processStartTrace.ts`, `**/BlockedPathNotices.tsx`, `**/requestBlock.ts`, `**/requestBlock*.ts`, `**/T3RequestBlock*`, `apps/desktop/src/ipc/methods/requestBlock*.ts`
- Refs: introduced in `26dd2c4c52`; main pull requests [#345](https://github.com/Mearman/MearCode/pull/345), [#370](https://github.com/Mearman/MearCode/pull/370), [#415](https://github.com/Mearman/MearCode/pull/415), [#427](https://github.com/Mearman/MearCode/pull/427)

### A machine's fingerprint and identity key

Every machine has an identity key and a fingerprint that stay the same when it is renamed, updated or moved, shown in Settings and printed by `mearcode environment fingerprint`. Only the server creates the key. See [Remote access](../user/remote-access.md).

- Paths: `apps/server/src/environment/MachineIdentity.ts`, `packages/shared/src/mesh/**`, `packages/client-runtime/src/machineFingerprint.ts`, `apps/web/src/components/settings/MachineFingerprintRow.tsx`, `docs/internals/connectivity/identity-and-channel.md`, `docs/internals/connectivity/discovery-and-introductions.md`, `docs/internals/connectivity/ownership-and-replication.md`
- Refs: introduced in `e18c468b61`; main pull requests [#439](https://github.com/Mearman/MearCode/pull/439), [#466](https://github.com/Mearman/MearCode/pull/466)

### Connectivity design

The intended behaviour when a machine is slow, unstable or offline, stated as guarantees with their limits, trust boundaries and compatibility rules, with an ordered plan. See [Connectivity](connectivity/README.md).

- Paths: `docs/internals/connectivity/**`
- Refs: introduced in `e18c468b61`; main pull requests [#382](https://github.com/Mearman/MearCode/pull/382), [#398](https://github.com/Mearman/MearCode/pull/398), [#401](https://github.com/Mearman/MearCode/pull/401), [#415](https://github.com/Mearman/MearCode/pull/415), [#443](https://github.com/Mearman/MearCode/pull/443), [#489](https://github.com/Mearman/MearCode/pull/489)

### Email sign-in for a fork's T3 Connect account

A fork signs in to T3 Connect with an email code, on web, desktop and both mobile apps, and offers only the sign-in methods it can finish.

- Paths: `packages/client-runtime/src/emailSignIn.ts`, `apps/web/src/components/clerk/**`, `apps/mobile/src/features/cloud/**`, `apps/web/src/components/onboarding/**`, `apps/web/src/onboarding/**`
- Refs: introduced in `c92085d233`; main pull requests [#27](https://github.com/Mearman/MearCode/pull/27), [#410](https://github.com/Mearman/MearCode/pull/410), [#424](https://github.com/Mearman/MearCode/pull/424)

### Keychain encryption is optional

The desktop app can store saved connections and tokens without the operating system keychain, and a setting turns keychain encryption on or off.

- Paths: `apps/desktop/src/app/DesktopKeychainEncryption.ts`, `apps/desktop/src/app/DesktopTokenStorage.ts`, `apps/desktop/src/ipc/methods/keychainEncryption.ts`, `apps/desktop/src/electron/ElectronSafeStorage.ts`, `apps/web/src/components/settings/KeychainEncryptionSetting.tsx`
- Refs: introduced in `00f661e3e5`

## Server behaviour

### Turn orchestration is stricter about holds, stops and refusals

The orchestrator records why a queue is held and what became of each command, refuses a late message written before a mode change or a Stop, keeps holds across rewinds and steers, releases them on every path that gives a turn up, and gives every refusal a reason. Background work holds only a message that restarts its session, and a lost background command leaves the roster of the task that awaited it. `/goal status` shows the goal instead of setting one. Antigravity, Claude and Codex adapters report their task and background-work state accordingly.

- Paths: `apps/server/src/orchestration-v2/**`, `packages/provider-core/src/server/**`, `packages/provider-testing/src/**`
- Refs: introduced in `8019c1b3cc`; main pull requests [#345](https://github.com/Mearman/MearCode/pull/345), [#382](https://github.com/Mearman/MearCode/pull/382), [#398](https://github.com/Mearman/MearCode/pull/398), [#439](https://github.com/Mearman/MearCode/pull/439), [#443](https://github.com/Mearman/MearCode/pull/443), [#488](https://github.com/Mearman/MearCode/pull/488), [#631](https://github.com/Mearman/MearCode/pull/631)

### Settings survive an invalid entry

One invalid entry in a settings file no longer discards the file: the entry is named, kept beside the valid ones, and loses no secret, restriction or repair. A secret of a wrong type is kept and named, a slow or blocked secret read neither overwrites nor hangs the server, and the name of an entry shows characters nobody can see.

- Paths: `apps/server/src/serverSettings.ts`, `apps/server/src/settingsFileEntries.ts`, `apps/server/src/settingsFileJson.ts`, `apps/server/src/settingsSecrets.ts`, `apps/server/src/secrets/**`, `apps/server/src/sourceControl/**`, `apps/server/src/auth/ServerSecretStore.ts`, `apps/server/src/provider/ProjectSettingsOverrideSweep.ts`, `apps/server/src/provider/ProviderInstanceRegistry.ts`, `packages/secret-provider-core/**`, `packages/secret-provider-onepassword/**`, `packages/shared/src/schemaJson.ts`, `packages/client-runtime/src/providerInstanceSettings.ts`, `packages/contracts/src/settings.ts`, `packages/contracts/src/providerInstance.ts`
- Refs: introduced in `4fadb0097a`; main pull requests [#345](https://github.com/Mearman/MearCode/pull/345), [#381](https://github.com/Mearman/MearCode/pull/381), [#415](https://github.com/Mearman/MearCode/pull/415), [#429](https://github.com/Mearman/MearCode/pull/429), [#489](https://github.com/Mearman/MearCode/pull/489)

### Agent tools answer in pages and follow moved threads

The tools an agent calls (MCP) return short, paged lists with chosen fields, refuse unknown arguments by name, withhold secrets in tool inputs, take thread links and follow threads that moved to another machine, and report the outcome of a repeated call with the same key. A thread's list row carries its newest finished message.

- Paths: `apps/server/src/mcp/**`, `apps/server/src/mcpApps/**`, `packages/shared/src/t3McpToolPresentation.ts`, `packages/contracts/src/orchestratorMcp.ts`, `docs/internals/connectivity/agent-tools.md`
- Refs: introduced in `e18c468b61`; main pull requests [#381](https://github.com/Mearman/MearCode/pull/381), [#382](https://github.com/Mearman/MearCode/pull/382), [#415](https://github.com/Mearman/MearCode/pull/415), [#429](https://github.com/Mearman/MearCode/pull/429), [#439](https://github.com/Mearman/MearCode/pull/439), [#487](https://github.com/Mearman/MearCode/pull/487)

### Linked machines, handoff and moved threads

Linking machines works against a busy or slow one, sends over a link are safe to retry, agents can send files to a thread on a linked machine, a managed policy limits what a full-access link can do, and a moved thread keeps its runs, stops and scheduled work. Claude sessions move with their threads, between machines and between accounts.

- Paths: `apps/server/src/peer/**`, `apps/server/src/policy/**`, `apps/server/src/provider/ClaudeSessionMove.ts`, `apps/server/src/orchestration-v2/movePrompt.ts`, `packages/client-runtime/src/state/peerLinks.ts`, `packages/client-runtime/src/handoff.ts`, `packages/client-runtime/src/handoffRequest.ts`, `packages/shared/src/managedPolicyFile.ts`, `**/peerLinks.ts`, `**/ThreadHandoff*`
- Refs: introduced in `3dc0499797`; main pull requests [#382](https://github.com/Mearman/MearCode/pull/382), [#422](https://github.com/Mearman/MearCode/pull/422), [#439](https://github.com/Mearman/MearCode/pull/439), [#443](https://github.com/Mearman/MearCode/pull/443), [#487](https://github.com/Mearman/MearCode/pull/487), [#577](https://github.com/Mearman/MearCode/pull/577)

### Scheduled tasks and webhooks

Webhook filters match short names as whole words and show agents only the keys that identify a thing, stored webhook values survive an agent's edit, and scheduled tasks and webhooks wait out a thread move.

- Paths: `apps/server/src/scheduledTasks/**`, `apps/server/src/workflows/**`
- Refs: introduced in `865bf947de`; main pull requests [#370](https://github.com/Mearman/MearCode/pull/370), [#381](https://github.com/Mearman/MearCode/pull/381), [#439](https://github.com/Mearman/MearCode/pull/439), [#466](https://github.com/Mearman/MearCode/pull/466)

### Usage is attributed and balanced by quota

Usage is read from transcripts and attributed per account, and new threads on interchangeable provider instances are balanced by measured remaining quota, workload demand and reset times, with a seven-day history. `mearcode usage` prints limits, tokens and cost. See [Usage](../user/usage.md).

- Paths: `apps/server/src/usage/**`, `apps/server/src/provider/Drivers/claudeUsage.ts`, `apps/server/src/provider/Drivers/codexUsage.ts`, `packages/shared/src/usageLimits.ts`, `packages/shared/src/usageMerge.ts`, `packages/contracts/src/usage.ts`, `packages/contracts/src/providerUsageLimits.ts`, `**/UsageLimits.tsx`, `**/UsageLimitRecoveryCard.tsx`, `docs/user/usage.md`
- Refs: introduced in `24505f6c7c`; main pull requests [#27](https://github.com/Mearman/MearCode/pull/27), [#370](https://github.com/Mearman/MearCode/pull/370), [#439](https://github.com/Mearman/MearCode/pull/439), [#443](https://github.com/Mearman/MearCode/pull/443)

### Claude

Claude Mythos and gateway model discovery, program badges and route variants on Claude models, hub accounts that show their subscription and organisation and keep separate Limits bars, a silent Claude process is replaced once its wakeup is overdue, and a Claude account can be added on its own config folder.

- Paths: `apps/server/src/provider/Claude*`, `apps/server/src/provider/claude*`, `apps/server/src/provider/model-manifest.json`, `apps/server/src/provider/Drivers/Claude*`, `apps/server/src/claudeModelOptions.ts`, `apps/server/src/provider/agentContextBudget.json`, `apps/server/src/provider/CodexProvider.ts`, `apps/server/src/provider/Drivers/Codex*`, `apps/server/src/provider/Drivers/Antigravity*`, `apps/server/src/provider/acp/**`, `apps/server/src/provider/AcpRegistrySessions.ts`, `apps/server/src/provider/DocumentText.ts`, `apps/server/src/provider/officeText.ts`, `packages/shared/src/model.ts`, `packages/shared/src/codexAuthHandoff.ts`, `packages/shared/src/providerAuthReturnUrl.ts`
- Refs: introduced in `2a97f37258`; main pull requests [#382](https://github.com/Mearman/MearCode/pull/382), [#429](https://github.com/Mearman/MearCode/pull/429), [#439](https://github.com/Mearman/MearCode/pull/439)

### Provider adapters fixed for reconnects and stops

OpenCode, Cursor, Pi, Copilot, Muse, ACP and the other adapters settle a turn only on the server's own answer after a reconnect, confirm a stop before completing, keep how a subagent ended across retries and name the work a restarted server took. An Antigravity goal stays shown when its turn is interrupted without a restart, and ACP agents, which have no switch for a skill, are told which skills the user turned off.

- Paths: `packages/provider-acp/**`, `packages/provider-acp-registry/**`, `packages/provider-copilot/**`, `packages/provider-cursor/**`, `packages/provider-fx/**`, `packages/provider-kiro/**`, `packages/provider-muse/**`, `packages/provider-opencode/**`, `packages/provider-pi/**`
- Refs: introduced in `732d408778`; main pull requests [#345](https://github.com/Mearman/MearCode/pull/345), [#382](https://github.com/Mearman/MearCode/pull/382), [#439](https://github.com/Mearman/MearCode/pull/439), [#488](https://github.com/Mearman/MearCode/pull/488), [#577](https://github.com/Mearman/MearCode/pull/577), [#633](https://github.com/Mearman/MearCode/pull/633), [#634](https://github.com/Mearman/MearCode/pull/634)

### The server stays responsive while it starts and works

A server that is starting answers early requests with its own router, refuses a badly signed token, keeps answering while busy and never blocks on a slow probe, the service launcher and self-update preflight check the fork's migration history, and feedback reports can name the fork's commands.

- Paths: `apps/server/src/server.ts`, `apps/server/src/serverRuntimeStartup.ts`, `apps/server/src/startupAccess.ts`, `apps/server/src/ws.ts`, `apps/server/src/http.ts`, `apps/server/src/bin*.ts`, `apps/server/src/serviceLauncher.ts`, `apps/server/src/cliCompileCache.ts`, `apps/server/src/os-jank.ts`, `apps/server/src/storageCleanup.ts`, `apps/server/src/attachmentPaths.ts`, `apps/server/src/environmentTheme.ts`, `apps/server/src/auth/**`, `apps/server/src/cloud/**`, `apps/server/src/cli/**`, `apps/server/src/observability/**`, `apps/server/src/environment/**`, `apps/server/src/feedback/**`, `apps/server/src/resourceTelemetry/**`, `apps/server/src/telemetry/**`, `apps/server/README.md`, `apps/server/vite.config.ts`
- Refs: introduced in `7fbf66f011`; main pull requests [#381](https://github.com/Mearman/MearCode/pull/381), [#398](https://github.com/Mearman/MearCode/pull/398), [#415](https://github.com/Mearman/MearCode/pull/415), [#429](https://github.com/Mearman/MearCode/pull/429), [#466](https://github.com/Mearman/MearCode/pull/466), [#472](https://github.com/Mearman/MearCode/pull/472)

### Other server changes

Speech models survive a refused save, terminals, browser preview streams, triage prompts, worktree restoration, the shared-checkout guard, project folders, checkpoint diffs, device setup over SSH and the Wrapped summary carry fixes that upstream does not have.

- Paths: `apps/server/src/speech/**`, `apps/server/src/terminal/**`, `apps/server/src/preview/**`, `apps/server/src/triage/**`, `apps/server/src/workspace/**`, `apps/server/src/git/**`, `apps/server/src/project/**`, `apps/server/src/checkpointing/**`, `apps/server/src/device/**`, `apps/server/src/wrapped/**`, `apps/server/src/relay/**`, `infra/relay/**`, `packages/source-control-github/**`, `packages/terminal-ghostty/**`, `packages/ssh/**`
- Refs: introduced in `13bf4a92a3`; main pull requests [#27](https://github.com/Mearman/MearCode/pull/27), [#345](https://github.com/Mearman/MearCode/pull/345), [#381](https://github.com/Mearman/MearCode/pull/381), [#415](https://github.com/Mearman/MearCode/pull/415), [#466](https://github.com/Mearman/MearCode/pull/466), [#472](https://github.com/Mearman/MearCode/pull/472)

### SSH environments survive slow machines

A server is found by the ID of its launch, a recorded PID counts only while it is that record's server, a slow or half-started launch leaves no server behind, and pairing succeeds with a machine that answers slowly.

- Paths: `apps/desktop/src/ssh/**`, `apps/desktop/src/ipc/methods/sshEnvironment.ts`, `apps/server/src/cli/sshHelper.ts`
- Refs: introduced in `b91c22da36`; main pull requests [#422](https://github.com/Mearman/MearCode/pull/422), [#472](https://github.com/Mearman/MearCode/pull/472)

## Clients

### Web client

Fixes and additions to the web client that upstream does not have: the chat and composer, the command palette, settings, pull request and file panels, onboarding, toasts, terminal drawers and the Wrapped slides, each written for the behaviours above and for the fork's own name.

- Paths: `apps/web/*`, `apps/web/src/*`, `apps/web/src/cloud/*`, `apps/web/src/components/*`, `apps/web/src/components/auth/*`, `apps/web/src/components/chat/*`, `apps/web/src/components/desktop/*`, `apps/web/src/components/device/*`, `apps/web/src/components/files/*`, `apps/web/src/components/files/office/*`, `apps/web/src/components/preview/*`, `apps/web/src/components/pullRequest/*`, `apps/web/src/components/recentThreads/*`, `apps/web/src/components/settings/*`, `apps/web/src/components/ui/*`, `apps/web/src/components/workflows/*`, `apps/web/src/components/wrapped/*`, `apps/web/src/hooks/*`, `apps/web/src/lib/*`, `apps/web/src/routes/*`, `apps/web/src/shortcuts/*`, `apps/web/src/state/*`, `apps/web/test/*`
- Refs: introduced in `401be443ef`; main pull requests [#401](https://github.com/Mearman/MearCode/pull/401), [#410](https://github.com/Mearman/MearCode/pull/410), [#415](https://github.com/Mearman/MearCode/pull/415), [#429](https://github.com/Mearman/MearCode/pull/429), [#443](https://github.com/Mearman/MearCode/pull/443), [#488](https://github.com/Mearman/MearCode/pull/488)

### Mobile apps

Both mobile apps carry the fork's identity, the behaviours above and their own fixes: the connection diagnosis rows, thread lists, settings, keyboard commands on iPad and Android, dialogs that survive a rotation, and the request-block native module.

- Paths: `apps/mobile-nitro/*`, `apps/mobile-nitro/Modules/T3Platform/android/src/main/java/com/margelo/nitro/app/t3platform/*`, `apps/mobile-nitro/Modules/T3Platform/ios/*`, `apps/mobile-nitro/Modules/T3Platform/src/*`, `apps/mobile-nitro/Modules/T3UIKit/android/src/main/java/com/margelo/nitro/app/t3uikit/*`, `apps/mobile-nitro/Modules/T3UIKit/ios/*`, `apps/mobile-nitro/Modules/T3UIKit/src/*`, `apps/mobile-nitro/android/app/*`, `apps/mobile-nitro/android/app/src/main/*`, `apps/mobile-nitro/android/app/src/main/java/com/t3tools/nitrotrial/*`, `apps/mobile-nitro/ios/ReactNitro/AppIcon.icon/Assets/*`, `apps/mobile-nitro/ios/ReactNitro/Assets.xcassets/T3Wordmark.imageset/*`, `apps/mobile-nitro/ios/ReactNitroWidgets/Assets.xcassets/T3Mark.imageset/*`, `apps/mobile-nitro/scripts/*`, `apps/mobile-nitro/src/*`, `apps/mobile-nitro/src/features/files/*`, `apps/mobile-nitro/src/features/home/*`, `apps/mobile-nitro/src/features/intents/*`, `apps/mobile-nitro/src/features/keyboard/*`, `apps/mobile-nitro/src/features/modelPicker/*`, `apps/mobile-nitro/src/features/review/*`, `apps/mobile-nitro/src/features/settings/*`, `apps/mobile-nitro/src/features/thread/*`, `apps/mobile-nitro/src/features/wrapped/*`, `apps/mobile-nitro/src/lib/*`, `apps/mobile-nitro/src/state/*`, `apps/mobile-nitro/src/ui/icons/*`, `apps/mobile-nitro/src/ui/icons/pierre-android/*`, `apps/mobile-nitro/src/ui/icons/pierre-custom/IconChevronsDown/*`, `apps/mobile/*`, `apps/mobile/deps/*`, `apps/mobile/modules/t3-agent-notifications/android/src/main/res/drawable/*`, `apps/mobile/modules/t3-native-controls/*`, `apps/mobile/modules/t3-native-controls/android/src/main/java/expo/modules/t3nativecontrols/*`, `apps/mobile/modules/t3-native-controls/ios/*`, `apps/mobile/modules/t3-source-text/*`, `apps/mobile/scripts/*`, `apps/mobile/src/*`, `apps/mobile/src/features/files/*`, `apps/mobile/src/features/home/*`, `apps/mobile/src/features/keyboard/*`, `apps/mobile/src/features/review/*`, `apps/mobile/src/features/settings/*`, `apps/mobile/src/features/settings/access/*`, `apps/mobile/src/features/settings/components/*`, `apps/mobile/src/features/threads/*`, `apps/mobile/src/features/threads/git/*`, `apps/mobile/src/features/wrapped/*`, `apps/mobile/src/lib/*`, `apps/mobile/src/native/*`, `apps/mobile/src/persistence/*`, `apps/mobile/src/state/*`
- Refs: introduced in `401be443ef`; main pull requests [#401](https://github.com/Mearman/MearCode/pull/401), [#427](https://github.com/Mearman/MearCode/pull/427), [#429](https://github.com/Mearman/MearCode/pull/429), [#443](https://github.com/Mearman/MearCode/pull/443), [#449](https://github.com/Mearman/MearCode/pull/449), [#497](https://github.com/Mearman/MearCode/pull/497)

### Desktop app

The desktop app carries the fork's identity, attaches to a server that already owns the home, recovers a page that crashes, installs in its own Windows folder, launches an AppImage that stops cleanly, and keeps its Linux screen capture setup and WSL backends in step.

- Paths: `apps/desktop/*`, `apps/desktop/scripts/*`, `apps/desktop/src/*`, `apps/desktop/src/app/*`, `apps/desktop/src/backend/*`, `apps/desktop/src/electron/*`, `apps/desktop/src/ipc/*`, `apps/desktop/src/permissions/*`, `apps/desktop/src/preview/*`, `apps/desktop/src/settings/*`, `apps/desktop/src/snapShot/*`, `apps/desktop/src/wsl/*`
- Refs: introduced in `ed191c2e60`; main pull requests [#27](https://github.com/Mearman/MearCode/pull/27), [#427](https://github.com/Mearman/MearCode/pull/427), [#472](https://github.com/Mearman/MearCode/pull/472), [#489](https://github.com/Mearman/MearCode/pull/489)

### Client runtime, contracts and shared code

The shared layers carry the wire and state the entries above need: threads, requests, the outbox, routes, presentation, settings, keybindings, providers and usage.

- Paths: `packages/client-runtime/*`, `packages/client-runtime/src/*`, `packages/client-runtime/src/authorization/*`, `packages/client-runtime/src/environment/*`, `packages/client-runtime/src/operations/*`, `packages/client-runtime/src/rpc/*`, `packages/client-runtime/src/state/*`, `packages/client-runtime/src/work-log/*`, `packages/contracts/src/*`, `packages/shared/src/*`, `packages/shared/src/testing/*`
- Refs: introduced in `401be443ef`; main pull requests [#345](https://github.com/Mearman/MearCode/pull/345), [#398](https://github.com/Mearman/MearCode/pull/398), [#410](https://github.com/Mearman/MearCode/pull/410), [#429](https://github.com/Mearman/MearCode/pull/429), [#449](https://github.com/Mearman/MearCode/pull/449), [#489](https://github.com/Mearman/MearCode/pull/489)

## Documentation and repository tooling

### Documentation describes MearCode

The user guides, internals and runbooks use MearCode's name and commands and describe the behaviours above.

- Paths: `.github/triage/*`, `AGENTS.md`, `CLAUDE.md`, `README.md`, `assets/*`, `docs/*`, `docs/internals/*`, `docs/operations/*`, `docs/user/*`
- Refs: introduced in `df38bbd683`; main pull requests [#345](https://github.com/Mearman/MearCode/pull/345), [#382](https://github.com/Mearman/MearCode/pull/382), [#397](https://github.com/Mearman/MearCode/pull/397), [#422](https://github.com/Mearman/MearCode/pull/422), [#454](https://github.com/Mearman/MearCode/pull/454), [#472](https://github.com/Mearman/MearCode/pull/472)

### Repository tooling

CI, lint rules, agent skills and the knip and ignore files are adjusted for the fork: CI jobs for the fork's checks, lint rules for Nitro scroll views, raw link levels, MCP registration and clipboard reads in browser tests, and the agent skills' names.

- Paths: `.agents/skills/contribution-triage/*`, `.agents/skills/launch-video/*`, `.agents/skills/record-feature-clip/*`, `.agents/skills/test-t3-app/*`, `.agents/skills/test-t3-mobile/*`, `.github/actions/ci-changes/*`, `.github/scripts/*`, `.github/workflows/*`, `.gitignore`, `knip.jsonc`, `oxlint-plugin-t3code/*`, `oxlint-plugin-t3code/rules/*`, `scripts/*`, `scripts/lib/*`, `scripts/mobile-behavior/*`, `skills/t3-workflows/*`, `vite.config.ts`
- Refs: introduced in `401be443ef`; main pull requests [#27](https://github.com/Mearman/MearCode/pull/27), [#397](https://github.com/Mearman/MearCode/pull/397), [#427](https://github.com/Mearman/MearCode/pull/427), [#429](https://github.com/Mearman/MearCode/pull/429), [#438](https://github.com/Mearman/MearCode/pull/438), [#577](https://github.com/Mearman/MearCode/pull/577)

## Not listed

Files that differ from upstream but that this ledger does not describe: their behaviour is described by the entries they support, or they are generated.

### Tests and their support code

- Paths: `**/*.test.*`, `**/*.spec.*`, `**/__tests__/**`, `**/testkit/**`, `**/fixtures/**`, `**/*.testing.ts`, `**/*.testkit.ts`, `**/testUtils/**`, `**/stories/**`, `**/benchmarks/**`, `scripts/scenarios/**`, `evals/**`

### Generated and mechanical files

- Paths: `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `**/package.json`, `**/*.generated.*`, `**/i18n/**`, `**/translations/**`
