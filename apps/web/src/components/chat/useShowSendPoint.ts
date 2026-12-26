import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { sendPointRequest } from "@t3tools/client-runtime/send-point";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import { MessageId, type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";

import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";

/**
 * Asks the sending thread where `message` was sent and has that thread's timeline scroll there.
 * Call it alongside opening the sender, which it does not do itself.
 */
export function useShowSendPoint() {
  const getSendPoint = useAtomCommand(orchestrationEnvironment.getSendPoint, {
    reportFailure: false,
  });
  const gt = useGT();
  return async (
    message: Parameters<typeof sendPointRequest>[0],
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => {
    const request = sendPointRequest(message, environmentId, threadId);
    if (request === null) return;
    const result = await getSendPoint({
      environmentId: request.sender.environmentId,
      input: request.input,
    });
    if (result._tag === "Success" && result.value.entryId !== null) {
      requestThreadMessageJump(
        scopedThreadKey(request.sender),
        MessageId.make(result.value.entryId),
      );
      return;
    }
    toastManager.add({
      type: "warning",
      title: gt`Could not find where this message was sent`,
    });
  };
}
