import type { CitedMessageAuthor } from "@t3tools/contracts/assistantCitations";
import type { MessageId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { ReplyIcon } from "lucide-react";
import { use } from "react";

import { captureAssistantMessageOpening } from "~/lib/assistantTextSelection";
import { responseContextRecord } from "~/lib/composerContextRecords";
import { readResponseSubagents } from "../../state/entities";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { TimelineRowCtx } from "./timelineRowContext";

/** Starts a reply to a message. `author` names who sent it when it is not an assistant response. */
export function MessageReplyButton({
  messageId,
  text,
  itemId,
  author,
}: {
  messageId: MessageId;
  text: string;
  itemId: TurnItemId;
  author?: CitedMessageAuthor | undefined;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const { threadRef, onReplyToResponse } = ctx;
  if (!threadRef || !onReplyToResponse || !text.trim()) return null;

  const reply = (ownerDocument: Document) => {
    // The meta row can sit below trailing tool rows, so the message may be virtualized away.
    const source = [
      ...ownerDocument.querySelectorAll<HTMLElement>("[data-assistant-citation-source]"),
    ].find(
      (element) =>
        element.dataset.assistantCitationSource === messageId &&
        element.dataset.assistantCitationThread === threadRef.threadId &&
        element.dataset.assistantCitationEnvironment === threadRef.environmentId,
    );
    const opening = captureAssistantMessageOpening(source ?? null, text);
    if (!opening) return;
    onReplyToResponse(
      responseContextRecord({
        citation: {
          version: 1,
          ...threadRef,
          messageId,
          ...(author !== undefined && { author }),
          ...opening,
        },
        itemId,
        subagents: author === undefined ? readResponseSubagents(threadRef, itemId) : [],
      }),
    );
  };

  const label = author === undefined ? gt`Reply to this response` : gt`Reply to this message`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          onClick={(event) => reply(event.currentTarget.ownerDocument)}
          aria-label={label}
        />
      }
      label={label}
    >
      <ReplyIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}
