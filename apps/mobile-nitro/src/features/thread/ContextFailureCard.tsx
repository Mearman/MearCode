import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  contextFailureChoices,
  dismissedContextFailuresAtom,
  presentContextFailure,
  selectContextFailure,
} from "@t3tools/client-runtime/state/context-failure";
import { runRecoveryFailure } from "@t3tools/client-runtime/state/run-recovery";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { openNewChatWithDraft } from "../../navigation/rootNavigation.ts";
import { freshSessionAtom, setFreshSessionPending } from "../../state/composerDrafts.ts";
import { beginNewChat, selectNewChatProject } from "../../state/newChat.ts";
import { readNewThreadProject } from "../../state/newThreadProject.ts";
import { runRecovery } from "../../state/runRecovery.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { environmentServerConfigsAtom } from "../../state/threadList.ts";
import { environmentProjects, environmentThreadDetails } from "../../state/threads.ts";
import { colorWithAlpha, useTheme } from "../../ui/theme.ts";
import { showAlert } from "../../ui/uikit.ts";
import { RecoveryAction } from "./RecoveryAction.tsx";

/** apps/mobile's ContextFailureCard: a context that is too large or did not compact. */
export function ContextFailureCard({ thread }: { readonly thread: EnvironmentThreadShell }) {
  const theme = useTheme();
  // The composer's own key for the thread's draft.
  const draftKey = `${thread.environmentId}:${thread.id}`;
  const m = useMessages();
  // Once a fresh session is armed, that notice says what the next message does.
  const armed = useAtomValue(freshSessionAtom(draftKey));
  const threadRef = { environmentId: thread.environmentId, threadId: thread.id };
  const [pending, setPending] = useState(false);
  const dismissed = useAtomValue(dismissedContextFailuresAtom);
  const setDismissed = useAtomSet(dismissedContextFailuresAtom);
  const failure = useAtomValue(
    environmentThreadDetails.structureValueAtom(threadRef, selectContextFailure),
  );
  const config = useAtomValue(environmentServerConfigsAtom).get(thread.environmentId);
  const project = useAtomValue(
    environmentProjects.projectAtom({
      environmentId: thread.environmentId,
      projectId: thread.projectId,
    }),
  );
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
      void showAlert(m(msg("Could not continue the thread")), runRecoveryFailure(result, m));
    }
  };
  return (
    <View
      layout={{ gap: 4, padding: 12, borderWidth: 1 }}
      style={{
        background: theme.screen,
        borderColor: colorWithAlpha(theme.warningForeground, 0x40 / 255),
        cornerRadius: 12,
      }}
    >
      <Text fontSize={14} fontWeight="medium" color={theme.warningForeground}>
        {notice.title}
      </Text>
      <Text fontSize={14} color={theme.muted}>
        {notice.description}
      </Text>
      <View
        layout={{
          flexDirection: "row",
          flexWrap: "wrap",
          columnGap: 16,
          marginTop: -8,
          marginBottom: -12,
        }}
      >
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
              beginNewChat();
              selectNewChatProject(target.environmentId, target.id);
              openNewChatWithDraft();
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
