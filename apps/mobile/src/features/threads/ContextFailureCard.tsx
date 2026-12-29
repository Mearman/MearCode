import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  contextFailureChoices,
  dismissedContextFailuresAtom,
  presentContextFailure,
  selectContextFailure,
} from "@t3tools/client-runtime/state/context-failure";
import { runRecoveryFailure } from "@t3tools/client-runtime/state/run-recovery";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { uuidv4 } from "../../lib/uuid";
import { readNewThreadProject } from "../../state/new-thread-project";
import { useProject } from "../../state/entities";
import { runRecovery } from "../../state/runRecovery";
import { environmentServerConfigsAtom } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails } from "../../state/threads";
import { setFreshSessionPending, useComposerDraftSettings } from "../../state/use-composer-drafts";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { RecoveryAction } from "./RecoveryAction";

/** Above the composer: a thread whose context is too large or did not compact, and what helps. */
export function ContextFailureCard({
  thread,
  draftKey,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly draftKey: string;
}) {
  const m = useMessages();
  const selectDetail = useSelectWorkspaceDetail();
  // Once a fresh session is armed, that notice says what the next message does.
  const armed = useComposerDraftSettings(draftKey).freshContext === true;
  const threadRef = { environmentId: thread.environmentId, threadId: thread.id };
  const [pending, setPending] = useState(false);
  const dismissed = useAtomValue(dismissedContextFailuresAtom);
  const setDismissed = useAtomSet(dismissedContextFailuresAtom);
  const failure = useAtomValue(
    environmentThreadDetails.structureValueAtom(threadRef, selectContextFailure),
  );
  const config = useAtomValue(environmentServerConfigsAtom).get(thread.environmentId);
  const project = useProject(scopeProjectRef(thread.environmentId, thread.projectId));
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  if (failure === null || armed || dismissed.has(failure.runId)) return null;
  const choices = contextFailureChoices({
    failure,
    slashCommands: config?.providers.find(
      (provider) => provider.instanceId === thread.modelSelection.instanceId,
    )?.slashCommands,
    freshContext: config?.environment.capabilities.freshContext === true,
    canOperate,
  });
  const notice = presentContextFailure(failure, choices, m);
  const compact = async () => {
    setPending(true);
    const result = await runRecovery.compact(threadRef);
    setPending(false);
    if (result.status !== "done") {
      Dialog.alert(m(msg("Could not continue the thread")), runRecoveryFailure(result, m));
    }
  };
  return (
    <View
      accessibilityRole="alert"
      className="mx-3 mb-2 gap-1 rounded-xl border border-warning-foreground/25 bg-screen p-3"
    >
      <Text className="text-sm font-t3-medium text-warning-foreground">{notice.title}</Text>
      <Text className="text-sm text-foreground-muted">{notice.description}</Text>
      <View className="-mb-3 -mt-2 flex-row flex-wrap gap-x-4">
        {choices.canCompact ? (
          <RecoveryAction
            label={m(msg("Compact context"))}
            disabled={pending}
            onPress={() => void compact()}
          />
        ) : null}
        {choices.canStartFresh ? (
          <RecoveryAction
            label={m(msg("Fresh session"))}
            disabled={pending}
            onPress={() => setFreshSessionPending(draftKey, true)}
          />
        ) : null}
        {choices.canStartThread && project !== null ? (
          <RecoveryAction
            label={m(msg("New thread"))}
            disabled={pending}
            onPress={() => {
              const target = readNewThreadProject(project);
              selectDetail({
                name: "Thread",
                params: {
                  draft: {
                    requestId: uuidv4(),
                    environmentId: target.environmentId,
                    projectId: target.id,
                    title: target.title,
                  },
                },
              });
            }}
          />
        ) : null}
        <RecoveryAction
          label={m(msg("Dismiss"))}
          disabled={pending}
          onPress={() => setDismissed((current) => new Set(current).add(failure.runId))}
        />
      </View>
    </View>
  );
}
