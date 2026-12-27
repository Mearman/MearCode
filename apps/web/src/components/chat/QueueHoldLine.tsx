import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { queueHoldNotice, releaseQueueHold } from "@t3tools/client-runtime/state/queue-hold";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { msg, useMessages } from "gt-react";
import { CirclePauseIcon } from "lucide-react";
import { useState } from "react";

import { useQuietThreadProjection, useServerConfigs } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { InlineButton } from "../ui/button";
import { toastManager } from "../ui/toast";
import { ThreadNowLine } from "./ThreadNow";

/** Why the queue of a thread with nothing running does not go on, above its queued messages. */
export function QueueHoldLine(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly canOperateThread: boolean;
  readonly disabled: boolean;
  readonly workspaceMissing: boolean;
  /** Continues the limited run with the composer's settings, then releases the queue. */
  readonly onContinueThread: () => Promise<void>;
}) {
  const { environmentId, threadId } = props;
  const messages = useMessages();
  const navigate = useNavigate();
  const projection = useQuietThreadProjection(scopeThreadRef(environmentId, threadId))?.projection;
  const serverConfig = useServerConfigs().get(environmentId) ?? null;
  const resumeQueue = useAtomCommand(threadEnvironment.resumeThreadQueue, {
    reportFailure: false,
  });
  const retryWorkspacePreparation = useAtomCommand(threadEnvironment.retryWorkspacePreparation, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const notice = projection
    ? queueHoldNotice(projection, serverConfig, props.workspaceMissing, messages)
    : null;
  if (notice === null) return null;
  const { action } = notice;

  const press = async () => {
    if (action === null || busy) return;
    if (action.kind === "open_provider_settings") {
      void navigate({ to: "/settings/providers", search: { environmentId } });
      return;
    }
    setBusy(true);
    const result = await releaseQueueHold({
      environmentId,
      threadId,
      action,
      resumeQueue,
      retryWorkspacePreparation,
      continueThread: props.onContinueThread,
    });
    setBusy(false);
    if (result?._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    toastManager.add({
      type: "error",
      title: messages(msg("Could not resume queue")),
      description:
        thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
        messages(msg("An error occurred.")),
    });
  };

  return (
    <ThreadNowLine
      item={{
        id: `queue-hold:${threadId}`,
        icon: <CirclePauseIcon />,
        title: notice.title,
        description: notice.hint ?? undefined,
        actions:
          action !== null && props.canOperateThread ? (
            <InlineButton disabled={busy || props.disabled} onClick={() => void press()}>
              {action.label}
            </InlineButton>
          ) : undefined,
      }}
    />
  );
}
