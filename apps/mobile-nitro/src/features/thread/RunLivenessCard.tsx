import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  presentRunLiveness,
  type RunLivenessPresentation,
} from "@t3tools/client-runtime/state/run-liveness";
import {
  runRecoveryChoices,
  type RunRecoveryResult,
  selectRunRecovery,
  waitedOutRunsAtom,
} from "@t3tools/client-runtime/state/run-recovery";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { runRecovery } from "../../state/runRecovery.ts";
import { useCanMoveThreads, useLinkedEnvironmentCount } from "../../state/peerLinks.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { environmentServerConfigsAtom } from "../../state/threadList.ts";
import { environmentThreadDetails } from "../../state/threads.ts";
import { colorWithAlpha, useTheme } from "../../ui/theme.ts";
import { RecoveryAction } from "./RecoveryAction.tsx";
import type { DetailRoutes } from "../../routes.ts";

const formatTime = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** Above the composer: an active run that is quiet or has not started, and the ways out of it. */
export function RunLivenessCard({ thread }: { readonly thread: EnvironmentThreadShell }) {
  const theme = useTheme();
  const m = useMessages();
  const waitedOut = useAtomValue(waitedOutRunsAtom);
  const setWaitedOut = useAtomSet(waitedOutRunsAtom);
  const notice = presentRunLiveness(thread, formatTime, m);
  if (notice === null || waitedOut.has(notice.key)) return null;
  return (
    <View
      layout={{ gap: 4, padding: 12, borderWidth: 1 }}
      style={{
        background: theme.screen,
        borderColor: colorWithAlpha(theme.warningForeground, 0x40 / 255),
        cornerRadius: 12,
      }}
    >
      <Text
        fontSize={14}
        fontWeight="medium"
        color={notice.kind === "running_work" ? theme.foreground : theme.warningForeground}
      >
        {notice.title}
      </Text>
      <Text fontSize={14} color={theme.muted}>
        {notice.description}
      </Text>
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
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const threadRef = { environmentId: thread.environmentId, threadId: thread.id };
  const [pending, setPending] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const config = useAtomValue(environmentServerConfigsAtom).get(thread.environmentId);
  const linkCount = useLinkedEnvironmentCount(thread.environmentId);
  const choices = runRecoveryChoices({
    thread,
    recovery: useAtomValue(
      environmentThreadDetails.structureValueAtom(threadRef, selectRunRecovery),
    ),
    config,
    canOperate: useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
    canMoveThreads: useCanMoveThreads(thread.environmentId) && linkCount > 0,
  });
  const run = async (action: Promise<RunRecoveryResult>, onDone?: () => void) => {
    setPending(true);
    setError(null);
    const result = await action;
    setPending(false);
    if (result.status === "done") return onDone?.();
    setError(
      result.status === "not_stopped"
        ? m(msg("The provider has not ended the turn yet. Try again once it has stopped."))
        : (errorDisplayMessage(result.error, m) ?? m(msg("Could not continue the thread."))),
    );
  };
  if (!choices.canRetry && choices.providers.length === 0 && !choices.canMove && !onKeepWaiting) {
    return null;
  }
  return (
    <>
      <View
        layout={{
          flexDirection: "row",
          flexWrap: "wrap",
          columnGap: 16,
          marginTop: -8,
          marginBottom: -12,
        }}
      >
        {onKeepWaiting && kind !== "not_started" ? (
          <RecoveryAction
            label={m(msg("Keep waiting"))}
            disabled={pending}
            onPress={onKeepWaiting}
          />
        ) : null}
        {kind !== "limited" && choices.canRetry ? (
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
              void run(runRecovery.stop(threadRef, runId), () =>
                navigation.push("ThreadHandoff", threadRef),
              )
            }
          />
        ) : null}
      </View>
      {switching ? (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", columnGap: 16 }}>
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
      {error ? (
        <Text fontSize={14} color={theme.danger}>
          {error}
        </Text>
      ) : null}
    </>
  );
}
