import { heldSendNotice } from "@t3tools/client-runtime/state/queue-hold";
import { mSource } from "gt-react";
import { ListPlusIcon } from "lucide-react";

import type { MessageResolver } from "../../i18n/messages";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

/** Says that the next send also runs the messages a hold keeps back, and offers to cancel them. */
export function heldRunsBannerItem(
  input: {
    readonly count: number;
    readonly disabled: boolean;
    readonly onCancel: () => void;
  },
  resolve: MessageResolver = mSource,
): ComposerBannerStackItem {
  const notice = heldSendNotice(input.count, resolve);
  return {
    id: "held-queued-messages",
    variant: "info",
    icon: <ListPlusIcon aria-hidden="true" />,
    title: notice.text,
    actions: (
      <Button
        size="xs"
        variant="ghost"
        disabled={input.disabled}
        onPointerDown={(event) => event.preventDefault()}
        onClick={input.onCancel}
      >
        {notice.cancelLabel}
      </Button>
    ),
  };
}
