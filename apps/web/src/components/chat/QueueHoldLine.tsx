import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { type HeldProviderSettings, queueHoldCard } from "@t3tools/client-runtime/state/queue-hold";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import { msg, useMessages } from "gt-react";
import { CirclePauseIcon } from "lucide-react";
import { useState } from "react";

import { useQuietThreadProjection } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { InlineButton } from "../ui/button";
import { toastManager } from "../ui/toast";
import { ThreadNowLine } from "./ThreadNow";

/** Why the queue of a thread with nothing running does not go on, above its queued messages. */
export function QueueHoldLine(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly serverConfig: Pick<ServerConfig, "environment" | "providers" | "settings"> | null;
  readonly canOperateThread: boolean;
  readonly disabled: boolean;
  readonly workspaceMissing: boolean;
  /** Continues the limited run with the composer's settings, then releases the queue. */
  readonly onContinueThread: () => Promise<void>;
  readonly onOpenProviderSettings: (settings: HeldProviderSettings) => void;
}) {
  const { environmentId, threadId } = props;
  const messages = useMessages();
  const projection = useQuietThreadProjection(scopeThreadRef(environmentId, threadId))?.projection;
  const resumeQueue = useAtomCommand(threadEnvironment.resumeThreadQueue, {
    reportFailure: false,
  });
  const retryWorkspacePreparation = useAtomCommand(threadEnvironment.retryWorkspacePreparation, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const card =
    projection === undefined
      ? null
      : queueHoldCard({
          environmentId,
          projection,
          config: props.serverConfig,
          workspaceMissing: props.workspaceMissing,
          canOperate: props.canOperateThread,
          commands: {
            resumeQueue,
            retryWorkspacePreparation,
            continueThread: props.onContinueThread,
            openProviderSettings: props.onOpenProviderSettings,
          },
          resolve: messages,
        });
  if (card === null) return null;
  const { title, hint, button } = card;

  const press = async () => {
    if (button === null || busy) return;
    setBusy(true);
    const result = await button.press();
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
        title,
        description: hint ?? undefined,
        wraps: true,
        actions:
          button === null ? undefined : (
            <InlineButton disabled={busy || props.disabled} onClick={() => void press()}>
              {button.label}
            </InlineButton>
          ),
      }}
    />
  );
}
