import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import { hostedMessageLink } from "@t3tools/shared/threadLinks";
import { useGT } from "gt-react";
import { LinkIcon } from "lucide-react";
import { use } from "react";

import { configuredHostedAppUrl } from "../../hostedPairing";
import { MessageCopyButton } from "./MessageCopyButton";
import { SideThreadsOpenContext } from "../../hooks/useSideThreadTrigger";
import { TimelineRowCtx } from "./timelineRowContext";

/** Copies a link that opens this thread at the message. */
export function MessageLinkButton({ messageId }: { messageId: MessageId }) {
  const gt = useGT();
  const { routeThreadKey } = use(TimelineRowCtx);
  // A read-only view has no thread of its own to link to.
  const canOpenThreads = use(SideThreadsOpenContext);
  const ref = parseScopedThreadKey(routeThreadKey);
  if (ref === null || !canOpenThreads) return null;
  return (
    <MessageCopyButton
      text={hostedMessageLink(ref, messageId, configuredHostedAppUrl())}
      label={gt`Copy message link`}
      icon={LinkIcon}
      variant="ghost"
    />
  );
}
