import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { cancelHeldRuns, heldRunIdsStartedBySend } from "@t3tools/client-runtime/state/queue-hold";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { msg, useMessages } from "gt-react";
import { useState } from "react";

import { useServerConfigs, useThreadStructureValue } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import { heldRunsBannerItem } from "./ComposerHeldRunsBanner";

const NO_RUNS: ReadonlyArray<RunId> = [];

export function useHeldRunsBanner(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly enabled: boolean;
}): ComposerBannerStackItem | null {
  const { environmentId, threadId, providers } = input;
  const messages = useMessages();
  const cancel = useAtomCommand(threadEnvironment.cancelQueuedRun, { reportFailure: false });
  const [cancelling, setCancelling] = useState(false);
  const serverConfig = useServerConfigs().get(environmentId) ?? null;
  const select = (structure: ThreadStructure | null) =>
    structure === null
      ? NO_RUNS
      : heldRunIdsStartedBySend(structure, serverConfig && { ...serverConfig, providers });
  const runIds = useThreadStructureValue(
    threadId === null ? null : scopeThreadRef(environmentId, threadId),
    select,
  );
  if (threadId === null || runIds.length === 0) return null;

  const cancelAll = async () => {
    setCancelling(true);
    const failure = await cancelHeldRuns({ environmentId, threadId, runIds, cancel });
    setCancelling(false);
    if (failure?._tag !== "Failure" || isAtomCommandInterrupted(failure)) return;
    toastManager.add({
      type: "error",
      title: messages(msg("Could not cancel held messages")),
      description:
        thrownErrorMessage(squashAtomCommandFailure(failure), messages) ??
        messages(msg("An error occurred.")),
    });
  };
  return heldRunsBannerItem(
    {
      count: runIds.length,
      disabled: !input.enabled || cancelling,
      onCancel: () => void cancelAll(),
    },
    messages,
  );
}
