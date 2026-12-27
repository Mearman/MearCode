import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  cancelHeldRuns,
  heldRunIdsReleasedBySend,
  heldSendNotice,
  queueHoldNotice,
  releaseQueueHold,
} from "@t3tools/client-runtime/state/queue-hold";
import { resumeThread } from "@t3tools/client-runtime/state/resume-thread";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_PROVIDER_INTERACTION_MODE } from "@t3tools/contracts/providerPolicy";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironmentServerConfig, useQuietThreadShell } from "../../state/entities";
import { environmentServerConfigsAtom } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useComposerDraftSettings } from "../../state/use-composer-drafts";
import { armAgentAwarenessLiveActivityForLocalWork } from "../agent-awareness/remoteRegistration";
import { useMissingWorkspace } from "./useThreadWorkspace";

type HoldTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

/** Why the queue of a thread with nothing running does not go on, and the way on. */
export function QueueHoldCard(props: { readonly target: HoldTarget }) {
  const { target } = props;
  const { environmentId, threadId } = target;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const shell = useQuietThreadShell(target);
  const workspaceMissing = useMissingWorkspace(shell) !== null;
  const projection = useAtomValue(environmentThreadDetails.quietThreadAtom(target))?.projection;
  const serverConfig = useEnvironmentServerConfig(environmentId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const resumeQueue = useAtomCommand(threadEnvironment.resumeThreadQueue, { reportFailure: false });
  const retryWorkspacePreparation = useAtomCommand(threadEnvironment.retryWorkspacePreparation, {
    reportFailure: false,
  });
  const setRuntimeMode = useAtomCommand(threadEnvironment.setRuntimeMode, { reportFailure: false });
  const setInteractionMode = useAtomCommand(threadEnvironment.setInteractionMode, {
    reportFailure: false,
  });
  const startTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  const draftSettings = useComposerDraftSettings(scopedThreadKey(environmentId, threadId));
  const [busy, setBusy] = useState(false);
  const notice = projection ? queueHoldNotice(projection, serverConfig, workspaceMissing, m) : null;
  if (notice === null || projection === undefined) return null;
  const { action } = notice;

  const press = async () => {
    if (action === null || busy) return;
    if (action.kind === "open_provider_settings") {
      navigation.navigate("SettingsProviderAccounts");
      return;
    }
    setBusy(true);
    const result = await releaseQueueHold({
      environmentId,
      threadId,
      action,
      resumeQueue,
      retryWorkspacePreparation,
      continueThread: () =>
        resumeThread({
          thread: {
            environmentId,
            id: threadId,
            runtimeMode: projection.thread.runtimeMode,
            interactionMode: projection.thread.interactionMode,
          },
          resumableRunId: action.kind === "continue_limited_run" ? action.runId : null,
          queueHeld: projection.runs.some(
            (run) => run.status === "queued" && run.queueHeld === true,
          ),
          // As the composer's Resume: with what is picked there.
          runtimeMode: draftSettings.runtimeMode ?? projection.thread.runtimeMode,
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          modelSelection: draftSettings.modelSelection ?? null,
          messageId: MessageId.make(uuidv4()),
          createdAt: new Date().toISOString(),
          setRuntimeMode,
          setInteractionMode,
          startTurn,
          resumeQueue,
        }),
    });
    setBusy(false);
    if (result?._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      Dialog.alert(
        gt`Could not resume queue`,
        errorDisplayMessage(squashAtomCommandFailure(result), m) ?? gt`Try again.`,
      );
      return;
    }
    armAgentAwarenessLiveActivityForLocalWork({
      environmentId,
      threadTitle: shell?.title ?? "",
      projectTitle:
        appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.environment.label ??
        "T3 Code",
    });
  };

  return (
    <View className="mx-3 mb-2 gap-2 rounded-xl border border-border-subtle bg-screen p-3">
      <Text className="text-sm font-t3-medium text-foreground">{notice.title}</Text>
      {notice.hint === null ? null : (
        <Text className="text-sm text-foreground-secondary">{notice.hint}</Text>
      )}
      {action !== null && canOperate ? (
        <Button
          label={action.label}
          size="compact"
          loading={busy}
          disabled={busy}
          onPress={() => void press()}
        />
      ) : null}
    </View>
  );
}

/** Says that the draft's send also runs the messages a hold keeps back, and offers to cancel them. */
export function HeldSendNotice(props: { readonly target: HoldTarget }) {
  const { environmentId, threadId } = props.target;
  const gt = useGT();
  const m = useMessages();
  const projection = useAtomValue(
    environmentThreadDetails.threadOutlineAtom(props.target),
  )?.projection;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const cancel = useAtomCommand(threadEnvironment.cancelQueuedRun, { reportFailure: false });
  const [cancelling, setCancelling] = useState(false);
  const runIds = projection ? heldRunIdsReleasedBySend(projection) : [];
  if (runIds.length === 0) return null;
  const notice = heldSendNotice(runIds.length, m);
  const cancelAll = async () => {
    setCancelling(true);
    const failure = await cancelHeldRuns({ environmentId, threadId, runIds, cancel });
    setCancelling(false);
    if (failure?._tag !== "Failure" || isAtomCommandInterrupted(failure)) return;
    Dialog.alert(
      gt`Could not cancel held messages`,
      errorDisplayMessage(squashAtomCommandFailure(failure), m) ?? gt`Try again.`,
    );
  };
  return (
    <View className="flex-row items-center gap-2 px-3 pb-1.5">
      <Text className="min-w-0 flex-1 text-xs text-foreground-muted">{notice.text}</Text>
      {canOperate ? (
        <Button
          label={notice.cancelLabel}
          size="compact"
          tone="text"
          disabled={cancelling}
          onPress={() => void cancelAll()}
        />
      ) : null}
    </View>
  );
}
