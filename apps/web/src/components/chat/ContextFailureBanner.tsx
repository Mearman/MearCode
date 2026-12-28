import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  contextFailureChoices,
  dismissedContextFailuresAtom,
  presentContextFailure,
  selectContextFailure,
} from "@t3tools/client-runtime/state/context-failure";
import { runRecoveryFailure } from "@t3tools/client-runtime/state/run-recovery";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { msg, useMessages } from "gt-react";
import { Minimize2Icon } from "lucide-react";
import { useState } from "react";

import { environmentPresentations } from "../../state/presentation";
import { runRecovery } from "../../state/runRecovery";
import { useEnvironmentScope } from "../../state/session";
import { useThreadStructureValue } from "../../state/entities";
import { InlineButton } from "../ui/button";
import { toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

/** The notice above the composer for a thread whose context is too large or did not compact. */
export function useContextFailureBannerItem(input: {
  readonly thread: EnvironmentThreadShell | null;
  /** Undefined where a fresh session cannot be armed. */
  readonly onStartFresh: (() => void) | undefined;
  /** Undefined where the window is pinned to its thread. */
  readonly onStartThread: (() => void) | undefined;
}): ComposerBannerStackItem | null {
  const { thread, onStartFresh, onStartThread } = input;
  const m = useMessages();
  const [pending, setPending] = useState(false);
  const dismissed = useAtomValue(dismissedContextFailuresAtom);
  const setDismissed = useAtomSet(dismissedContextFailuresAtom);
  const threadRef = thread === null ? null : scopeThreadRef(thread.environmentId, thread.id);
  const failure = useThreadStructureValue(threadRef, selectContextFailure);
  const providers = useAtomValue(environmentPresentations.providersByEnvironmentAtom);
  const canOperate = useEnvironmentScope(
    thread?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  if (thread === null || threadRef === null || failure === null || dismissed.has(failure.runId)) {
    return null;
  }
  const choices = contextFailureChoices({
    failure,
    slashCommands: providers
      .get(thread.environmentId)
      ?.find((provider) => provider.instanceId === thread.modelSelection.instanceId)?.slashCommands,
    freshContext: onStartFresh !== undefined,
    canOperate,
  });
  const compact = async () => {
    setPending(true);
    const result = await runRecovery.compact(threadRef);
    setPending(false);
    if (result.status === "done") return;
    toastManager.add({
      type: "error",
      title: m(msg("Could not continue the thread")),
      description: runRecoveryFailure(result, m),
    });
  };
  return {
    id: `context-failure:${failure.runId}`,
    variant: "warning",
    icon: <Minimize2Icon />,
    ...presentContextFailure(failure, choices, m),
    dismissLabel: m(msg("Dismiss")),
    onDismiss: () => setDismissed((current) => new Set(current).add(failure.runId)),
    actions: (
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1">
        {choices.canCompact ? (
          <InlineButton touchTarget="padded" disabled={pending} onClick={() => void compact()}>
            {m(msg("Compact context"))}
          </InlineButton>
        ) : null}
        {choices.canStartFresh ? (
          <InlineButton touchTarget="padded" disabled={pending} onClick={onStartFresh}>
            {m(msg("Fresh session"))}
          </InlineButton>
        ) : null}
        {choices.canStartThread && onStartThread !== undefined ? (
          <InlineButton touchTarget="padded" disabled={pending} onClick={onStartThread}>
            {m(msg("New thread"))}
          </InlineButton>
        ) : null}
      </span>
    ),
  };
}
