import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  presentRunLiveness,
  type RunLivenessPresentation,
} from "@t3tools/client-runtime/state/run-liveness";
import {
  runRecoveryChoices,
  runRecoveryFailure,
  type RunRecoveryResult,
  selectRunRecovery,
  waitedOutRunsAtom,
} from "@t3tools/client-runtime/state/run-recovery";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { msg, useMessages } from "gt-react";
import { HourglassIcon } from "lucide-react";
import { useState } from "react";

import { useProject } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { runRecovery } from "../../state/runRecovery";
import { useEnvironmentScope } from "../../state/session";
import { canMoveThreadsAtom, openThreadHandoffDialog } from "../../state/threadHandoff";
import { environmentThreadDetails } from "../../state/threads";
import { formatShortTimestamp, formatUpcomingTimestamp } from "../../timestampFormat";
import { InlineButton } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

/** The notice above the composer for an active run that is quiet or has not started. */
export function useRunLivenessBannerItem(
  thread: EnvironmentThreadShell | null,
  timestampFormat: TimestampFormat,
): ComposerBannerStackItem | null {
  const m = useMessages();
  const waitedOut = useAtomValue(waitedOutRunsAtom);
  const setWaitedOut = useAtomSet(waitedOutRunsAtom);
  if (thread === null) return null;
  const notice = presentRunLiveness(
    thread,
    {
      time: (iso) => formatShortTimestamp(iso, timestampFormat),
      upcoming: (iso) => formatUpcomingTimestamp(iso, timestampFormat, undefined, undefined, m),
    },
    m,
  );
  if (notice === null || waitedOut.has(notice.key)) return null;
  return {
    id: `run-liveness:${notice.runId}`,
    variant: notice.kind === "quiet" || notice.kind === "not_started" ? "warning" : "info",
    icon: <HourglassIcon />,
    title: notice.title,
    description: notice.description,
    actions: (
      <RunRecoveryActions
        key={notice.runId}
        thread={thread}
        runId={notice.runId}
        kind={notice.kind}
        onKeepWaiting={() => setWaitedOut((current) => new Set(current).add(notice.key))}
      />
    ),
  };
}

/** The ways out of a run that is quiet, never started or is at its provider's limit. */
export function RunRecoveryActions({
  thread,
  runId,
  kind,
  onKeepWaiting,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly runId: RunId;
  readonly kind: RunLivenessPresentation["kind"] | "limited";
  readonly onKeepWaiting?: () => void;
}) {
  const m = useMessages();
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const [pending, setPending] = useState(false);
  const config = useAtomValue(environmentPresentations.serverConfigsAtom).get(thread.environmentId);
  const providers = useAtomValue(environmentPresentations.providersByEnvironmentAtom).get(
    thread.environmentId,
  );
  const linked = useLinkedEnvironments(thread.environmentId);
  const project = useProject(scopeProjectRef(thread.environmentId, thread.projectId));
  const choices = runRecoveryChoices({
    kind,
    thread,
    projectFolder: project?.workspaceRoot ?? null,
    recovery: useAtomValue(
      environmentThreadDetails.structureValueAtom(threadRef, selectRunRecovery),
    ),
    config: config === undefined || providers === undefined ? null : { ...config, providers },
    canOperate: useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
    canMoveThreads: useAtomValue(canMoveThreadsAtom(thread.environmentId)) && linked.size > 0,
  });
  const run = async (action: Promise<RunRecoveryResult>) => {
    setPending(true);
    const result = await action;
    setPending(false);
    if (result.status === "done") return;
    toastManager.add({
      type: "error",
      title: m(msg("Could not continue the thread")),
      description: runRecoveryFailure(result, m),
    });
  };
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1">
      {onKeepWaiting && kind !== "not_started" ? (
        <InlineButton touchTarget="padded" disabled={pending} onClick={onKeepWaiting}>
          {m(msg("Keep waiting"))}
        </InlineButton>
      ) : null}
      {choices.canRetry ? (
        <InlineButton
          touchTarget="padded"
          disabled={pending}
          onClick={() => void run(runRecovery.continueRun(threadRef, runId, null))}
        >
          {kind === "not_started" ? m(msg("Retry")) : m(msg("Stop and continue"))}
        </InlineButton>
      ) : null}
      {choices.providers.length > 0 ? (
        <Menu>
          <MenuTrigger render={<InlineButton touchTarget="padded" disabled={pending} />}>
            {m(msg("Switch provider"))}
          </MenuTrigger>
          <MenuPopup align="end">
            {choices.providers.map((provider) => (
              <MenuItem
                key={provider.instanceId}
                onClick={() =>
                  void run(runRecovery.continueRun(threadRef, runId, provider.modelSelection))
                }
              >
                {provider.label}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      ) : null}
      {choices.canMove ? (
        <InlineButton
          touchTarget="padded"
          disabled={pending}
          onClick={() => openThreadHandoffDialog(threadRef, kind === "limited" ? undefined : runId)}
        >
          {kind === "limited" ? m(msg("Move thread")) : m(msg("Stop and move"))}
        </InlineButton>
      ) : null}
    </span>
  );
}
