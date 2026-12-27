import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { cancelHeldRuns, heldRunIdsReleasedBySend } from "@t3tools/client-runtime/state/queue-hold";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ThreadOutline } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg, useMessages } from "gt-react";
import { useState } from "react";

import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import { heldRunsBannerItem } from "./ComposerHeldRunsBanner";

export function useHeldRunsBanner(input: {
  readonly environmentId: EnvironmentId;
  readonly projection: ThreadOutline | null;
  readonly enabled: boolean;
}): ComposerBannerStackItem | null {
  const messages = useMessages();
  const cancel = useAtomCommand(threadEnvironment.cancelQueuedRun, { reportFailure: false });
  const [cancelling, setCancelling] = useState(false);
  const { environmentId, projection } = input;
  const runIds = projection === null ? [] : heldRunIdsReleasedBySend(projection);
  if (projection === null || runIds.length === 0) return null;

  const cancelAll = async () => {
    setCancelling(true);
    const failure = await cancelHeldRuns({
      environmentId,
      threadId: projection.thread.id,
      runIds,
      cancel,
    });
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
