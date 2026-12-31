/**
 * What each optional feature looks like on the wire when it is off and when it is on.
 *
 * A new capability, server flag, optional config field or server setting needs an entry here or
 * in `notFeatures.ts`: the check fails until it has one. Each is encoded by itself with every other
 * feature off.
 */

import { ServerSelfUpdateCapability } from "@t3tools/contracts/environment";

import { NOT_FEATURES } from "./notFeatures.ts";

/** The key is not sent at all. */
export const ABSENT = Symbol("absent");

export interface Feature {
  readonly off: unknown;
  /** Every value that means on. */
  readonly on: ReadonlyArray<unknown>;
}

const advertised = (...on: ReadonlyArray<unknown>): Feature => ({ off: ABSENT, on });
/** A capability or config flag that a server leaves out while it is off. */
const flag = advertised(true);
/** A server setting, which is always sent. */
const setting: Feature = { off: false, on: [true] };
/** A capability that older clients read even when it is off. */
const required: Feature = { off: false, on: [true] };

/** A setting with an off value of its own. */
const mode = (off: unknown, ...on: ReadonlyArray<unknown>): Feature => ({ off, on });

export const FEATURES: Readonly<Record<string, Feature>> = {
  "capabilities.repositoryIdentity": required,
  "capabilities.connectionProbe": flag,
  "capabilities.accessTokenRenewal": flag,
  "capabilities.sessionKeyPairing": flag,
  "capabilities.attachmentUploads": flag,
  "capabilities.questionAttachments": flag,
  "capabilities.fileAttachments": advertised(
    { maxUploadBytes: 1 },
    { maxUploadBytes: 1, tailscalePeer: true },
  ),
  "capabilities.pullRequests": flag,
  "capabilities.pullRequestChecks": flag,
  "capabilities.issues": flag,
  "capabilities.sideChats": flag,
  "capabilities.userMessageCitations": flag,
  "capabilities.vcsBranchStatus": flag,
  "capabilities.inlineMessageContext": flag,
  "capabilities.requiredWorktreeBootstrap": flag,
  "capabilities.worktreeLaunchWithoutBaseRef": flag,
  "capabilities.threadSettlement": flag,
  "capabilities.threadAutoSettlement": flag,
  "capabilities.storageCleanup": flag,
  "capabilities.storageCleanupRun": flag,
  "capabilities.deleteOldToolCalls": flag,
  "capabilities.databaseStorage": flag,
  "capabilities.otlpEndpointCheck": flag,
  "capabilities.textGeneratorUpdates": flag,
  "capabilities.agentMcpServerUpdates": flag,
  "capabilities.projectMcpServerEdits": flag,
  "capabilities.secretSourceCheck": flag,
  "capabilities.projectWorktreeCleanup": flag,
  "capabilities.settledWorktreeCleanup": flag,
  "capabilities.worktreesDirectory": flag,
  "capabilities.fastWorktreeCheckout": flag,
  "capabilities.createWorktreeAhead": flag,
  "capabilities.base64FileTransfer": flag,
  "capabilities.wrappedHistory": flag,
  "capabilities.threadAutoSettlementScope": flag,
  "capabilities.threadRestartContinuation": flag,
  "capabilities.projectSettingsOverrides": flag,
  "capabilities.projectProviderInstanceOverrides": flag,
  "capabilities.threadSnooze": flag,
  "capabilities.threadForceStop": flag,
  "capabilities.threadSettleWhenFinished": flag,
  "capabilities.pendingRequestsRead": flag,
  "capabilities.storedCommands": flag,
  "capabilities.hostPressure": flag,
  "capabilities.environmentThemes": flag,
  "capabilities.usageLimitSources": flag,
  "capabilities.providerWorkspaceSnapshotsOnDemand": flag,
  "capabilities.modelCatalogRefresh": flag,
  "capabilities.usagePriceOverrides": flag,
  "capabilities.usageModelAliases": flag,
  "capabilities.threadPinning": flag,
  "capabilities.threadPinReorder": flag,
  "capabilities.threadActiveReorder": flag,
  "capabilities.threadAutoSettleOptOut": flag,
  "capabilities.threadProjectFromScratch": flag,
  "capabilities.threadTitleRegeneration": flag,
  "capabilities.threadVisitedTracking": flag,
  "capabilities.threadPullRequestLinking": flag,
  "capabilities.serverResolvedCommandContext": flag,
  "capabilities.threadStop": flag,
  "capabilities.queueWaitReasons": flag,
  "capabilities.localServerStop": flag,
  "capabilities.previewTunnelSetting": flag,
  "capabilities.threadMoveApprovalSetting": flag,
  "capabilities.threadPullRequests": flag,
  "capabilities.threadPullRequestWatch": flag,
  "capabilities.threadPullRequestWatchMute": flag,
  "capabilities.pullRequestStackActions": flag,
  "capabilities.serverSelfUpdate": advertised(...ServerSelfUpdateCapability.literals),
  "capabilities.serverReleaseRepository": advertised("owner/name"),
  "capabilities.npmReleaseLookup": flag,
  "capabilities.serverInstallation": advertised(
    { kind: "npx" },
    { kind: "npm-global", prefix: "/usr/local" },
    { kind: "t3-launcher", launcher: "/usr/local/bin/t3", baseDir: "/var/lib/t3" },
  ),
  "capabilities.serverSelfUpdateProgress": flag,
  "capabilities.serverUpdateStaging": flag,
  "capabilities.serverUpdateThreadContinuation": flag,
  "capabilities.agentActivityPublishing": flag,
  "capabilities.agentOutputs": flag,
  "capabilities.projectCloneTracking": flag,
  "capabilities.projectOrganization": flag,
  "capabilities.threadWorkspaceMoves": flag,
  "capabilities.ignoredFileListing": flag,
  "capabilities.ignoredFileSearch": flag,
  "capabilities.windowsDrivePaths": flag,
  "capabilities.environmentIcon": flag,
  "capabilities.environmentName": flag,
  "capabilities.desktopAppUpdate": flag,
  "capabilities.desktopAppChannelSwitch": flag,
  "capabilities.commandOutputStreaming": flag,
  "capabilities.serverBrowser": flag,
  "capabilities.peerLinks": flag,
  "capabilities.threadHandoffBlocked": flag,
  "capabilities.threadGroups": flag,
  "capabilities.mcpModeLimitHeader": flag,
  "capabilities.linkFence": flag,
  "capabilities.linkThreadStream": flag,
  "capabilities.linkClientPairing": flag,
  "capabilities.linkPairingForLink": flag,
  "capabilities.runScopedThreadWait": flag,
  "capabilities.threadImport": flag,
  "capabilities.threadSessionImport": flag,
  "capabilities.mcpApprovalCodes": flag,
  "capabilities.peerLinkPairingCodes": flag,
  "capabilities.mcpHostedApproval": flag,
  "capabilities.triage": flag,
  "capabilities.oneTimeSchedules": flag,
  "capabilities.freshContext": flag,
  "capabilities.scheduledTaskThreadModes": flag,
  "capabilities.scheduledTaskSendMode": flag,
  "capabilities.scheduledTaskGateScripts": flag,
  "capabilities.voiceTranscription": flag,
  "capabilities.cloudVoiceTranscription": flag,
  "capabilities.voicePcm16": flag,
  "capabilities.voiceM4a": advertised("passthrough", "decode"),
  "capabilities.shellThreadFamilies": flag,
  "capabilities.shellOlderSettled": flag,
  "capabilities.threadSnapshotPagination": flag,
  "capabilities.htmlPreviewTheme": flag,
  "capabilities.linkedThreadRefreshes": flag,
  "capabilities.agentFeedback": flag,
  "capabilities.telemetryTiers": flag,
  "capabilities.issueLinkedThreads": flag,
  "capabilities.reviewFileGroups": flag,
  "capabilities.gitLabIssueSummaries": flag,
  "capabilities.issueTrackerAccounts": flag,
  "capabilities.cloudMintKeyManifests": flag,
  "capabilities.runIdsNeverReused": flag,
  "capabilities.machineIdentity": flag,
  "capabilities.connectSessionRenewal": flag,
  "capabilities.scratchHandoffGzip": flag,
  "capabilities.guestShareList": flag,
  "capabilities.gitHubIssueSummaries": flag,
  "capabilities.wsAckWindow": advertised(1),
  "featureFlags.secretProviders": flag,
  "config.shellResumeCompletionMarker": flag,
  "config.shellThreadFamilies": flag,
  "config.threadLinkMetadata": flag,
  "config.shellOlderSettled": flag,
  "config.shellRevealInFileManager": flag,
  "config.refusedUpdates": advertised([{ targetVersion: "1.0.0", reason: "refused" }]),
  "config.blockedPaths": advertised(
    [
      {
        path: "/srv/share/project",
        operation: "read-folder",
        cause: "stalled",
        since: "2026-01-01T00:00:00.000Z",
      },
    ],
    [
      {
        path: "/Users/me/Documents",
        operation: "read-folder",
        cause: "privacy",
        startedBy: "service",
        program: "/Users/me/.t3/runtime/mearcode",
        since: "2026-01-01T00:00:00.000Z",
      },
      { more: 2, since: "2026-01-01T00:00:00.000Z" },
    ],
    [{ since: "2026-01-01T00:00:00.000Z" }],
  ),
  "config.threadResumeCompletionMarker": flag,
  "config.threadSnapshotPagination": flag,
  "config.threadFind": flag,
  "config.threadFindProgressive": flag,
  "config.threadFindServerSkills": flag,
  "config.secretProviderSettings": flag,
  "config.secretReferences": flag,
  "config.secretRequestReferences": flag,
  "config.pastedSecretFiles": flag,
  "config.pastedSecretReferences": flag,
  "settings.storageCleanup.worktreeOnMerge": setting,
  "settings.storageCleanup.worktreeOnDelete": setting,
  "settings.storageCleanup.worktreeUnchanged": setting,
  "settings.fastWorktreeCheckout": setting,
  "settings.deleteOldToolCalls": setting,
  "settings.enableProviderUpdateChecks": setting,
  "settings.autoUpdateProviders": setting,
  "settings.continueThreadsAfterServerUpdate": setting,
  "settings.keepAwakeWhileAgentsWork": setting,
  "settings.requireConnectDeviceApproval": setting,
  "settings.moveThreadsWithoutApproval": setting,
  "settings.enableAgentBrowserAccess": setting,
  "settings.enablePreviewTunnel": setting,
  "settings.defaultAutoPull": setting,
  "settings.projectSettingsFolded": setting,
  "settings.providerDisplayNamesMigrated": setting,
  "settings.enableAgentDeviceAccess": setting,
  "settings.enableDeviceSupport": setting,
  "settings.deviceOnboardingCompleted": setting,
  "settings.githubStarPromptDismissed": setting,
  "settings.snoozeLimitedThreads": setting,
  "settings.autoResumeLimitedThreads": setting,
  "settings.hideTaggedThreads": setting,
  "settings.guestSharingEnabled": setting,
  "settings.threadGroupsEnabled": setting,
  "settings.workflowsEnabled": setting,
  "settings.promptSuggestionsEnabled": setting,
  "settings.backgroundCompactionEnabled": setting,
  "settings.sidebarAutoSettleKeepPullRequests": setting,
  "settings.sidebarAutoSettleOnMerge": setting,
  "settings.backgroundActivity.overrides.pauseWhenHostLocked": setting,
  "settings.backgroundActivity.overrides.pauseWhenHostLowPower": setting,
  "settings.backgroundActivity.overrides.pauseWhenClientLowPower": setting,
  "settings.backgroundActivity.overrides.pauseWhenOnBattery": setting,
  "settings.newWorktreesStartFromOrigin": setting,
  "settings.ghqCloneLayout": setting,
  "settings.removeAgentCreditsOnMerge": setting,
  "settings.reviewGuidesEnabled": setting,
  "settings.agentFeedback.mode": mode("off", "on-request", "auto"),
  "settings.telemetryTier": mode("off", "minimal", "full"),
  "settings.idleCompaction": mode("off", "onReturn", "beforeCacheExpires"),
  "settings.sidebarAutoSettleAfterDays": mode(null, 3),
  "settings.storageCleanup.worktreeAfterDays": mode(null, 30),
  "settings.storageCleanup.worktreeSettledAfterDays": mode(null, 30),
  "settings.storageCleanup.browserArtifactsAfterDays": mode(null, 30),
  "settings.storageCleanup.logsAfterDays": mode(null, 30),
};

/** Names with no decision, with two, or decided on but no longer defined. */
export function coverageProblems(
  names: ReadonlyArray<string>,
  features: Readonly<Record<string, Feature>> = FEATURES,
  notFeatures: ReadonlyArray<string> = NOT_FEATURES,
): string[] {
  const known = new Set(names);
  const excluded = new Set(notFeatures);
  return [
    ...names
      .filter((name) => !Object.hasOwn(features, name) && !excluded.has(name))
      .map(
        (name) =>
          `${name} is undecided: state its off and on cases in features.ts, or why it is no feature in notFeatures.ts.`,
      ),
    ...Object.keys(features)
      .filter((name) => excluded.has(name))
      .map((name) => `${name} is listed both as a feature and as no feature.`),
    ...[...Object.keys(features), ...notFeatures]
      .filter((name) => !known.has(name))
      .map((name) => `${name} is listed but the contracts no longer define it.`),
  ];
}
