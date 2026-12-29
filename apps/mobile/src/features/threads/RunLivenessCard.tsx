import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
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
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { useProject } from "../../state/entities";
import { runRecovery } from "../../state/runRecovery";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { environmentServerConfigsAtom } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useCanMoveThreads } from "../../state/threadHandoff";
import { environmentThreadDetails } from "../../state/threads";
import { RecoveryAction } from "./RecoveryAction";

const formatTime = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

const formatUpcoming = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

/** Above the composer: an active run that is quiet or has not started, and the ways out of it. */
export function RunLivenessCard({ thread }: { readonly thread: EnvironmentThreadShell }) {
  const m = useMessages();
  const waitedOut = useAtomValue(waitedOutRunsAtom);
  const setWaitedOut = useAtomSet(waitedOutRunsAtom);
  const notice = presentRunLiveness(thread, { time: formatTime, upcoming: formatUpcoming }, m);
  if (notice === null || waitedOut.has(notice.key)) return null;
  return (
    <View className="mx-3 mb-2 gap-1 rounded-xl border border-warning-foreground/25 bg-screen p-3">
      <Text
        className={
          notice.kind !== "quiet" && notice.kind !== "not_started"
            ? "text-sm font-t3-medium text-foreground"
            : "text-sm font-t3-medium text-warning-foreground"
        }
      >
        {notice.title}
      </Text>
      <Text className="text-sm text-foreground-muted">{notice.description}</Text>
      <RunRecoveryActions
        thread={thread}
        runId={notice.runId}
        kind={notice.kind}
        onKeepWaiting={() => setWaitedOut((current) => new Set(current).add(notice.key))}
      />
    </View>
  );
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
  const navigation = useNavigation();
  const threadRef = { environmentId: thread.environmentId, threadId: thread.id };
  const [pending, setPending] = useState(false);
  const [switching, setSwitching] = useState(false);
  const config = useAtomValue(environmentServerConfigsAtom).get(thread.environmentId);
  const linked = useLinkedEnvironments(thread.environmentId);
  const project = useProject({
    environmentId: thread.environmentId,
    projectId: thread.projectId,
  });
  const choices = runRecoveryChoices({
    kind,
    thread,
    projectFolder: project?.workspaceRoot ?? null,
    recovery: useAtomValue(
      environmentThreadDetails.structureValueAtom(threadRef, selectRunRecovery),
    ),
    config,
    canOperate: useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
    canMoveThreads: useCanMoveThreads(thread.environmentId) && linked.size > 0,
  });
  const run = async (action: Promise<RunRecoveryResult>) => {
    setPending(true);
    const result = await action;
    setPending(false);
    // The card is gone once the turn has stopped, so a failure after that is told outside it.
    if (result.status !== "done") {
      Dialog.alert(m(msg("Could not continue the thread")), runRecoveryFailure(result, m));
    }
  };
  if (!choices.canRetry && choices.providers.length === 0 && !choices.canMove && !onKeepWaiting) {
    return null;
  }
  return (
    <>
      <View className="-mb-3 -mt-2 flex-row flex-wrap gap-x-4">
        {onKeepWaiting && kind !== "not_started" ? (
          <RecoveryAction
            label={m(msg("Keep waiting"))}
            disabled={pending}
            onPress={onKeepWaiting}
          />
        ) : null}
        {choices.canRetry ? (
          <RecoveryAction
            label={kind === "not_started" ? m(msg("Retry")) : m(msg("Stop and continue"))}
            disabled={pending}
            onPress={() => void run(runRecovery.continueRun(threadRef, runId, null))}
          />
        ) : null}
        {choices.providers.length > 0 ? (
          <RecoveryAction
            label={m(msg("Switch provider"))}
            disabled={pending}
            onPress={() => setSwitching((current) => !current)}
          />
        ) : null}
        {choices.canMove ? (
          <RecoveryAction
            label={kind === "limited" ? m(msg("Move thread")) : m(msg("Stop and move"))}
            disabled={pending}
            onPress={() =>
              navigation.navigate("ThreadHandoff", {
                ...threadRef,
                ...(kind === "limited" ? {} : { stopRunId: runId }),
              })
            }
          />
        ) : null}
      </View>
      {switching ? (
        <View className="flex-row flex-wrap gap-x-4">
          {choices.providers.map((provider) => (
            <RecoveryAction
              key={provider.instanceId}
              label={m(msg`Continue with ${{ provider: provider.label }}`)}
              disabled={pending}
              onPress={() =>
                void run(runRecovery.continueRun(threadRef, runId, provider.modelSelection))
              }
            />
          ))}
        </View>
      ) : null}
    </>
  );
}
