import { presentOutboxNotices } from "@t3tools/client-runtime/state/outbox-notices";
import { msg } from "gt-i18n";

import { m } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { threadEnvironment } from "../../state/threads.ts";
import { showAlert } from "../../ui/uikit.ts";

/** Tells the user about each change stored on this device that will not be sent. App-lifetime. */
export const installOutboxNotice = () =>
  presentOutboxNotices({
    registry: appAtomRegistry,
    noticesAtom: threadEnvironment.outboxNoticesAtom,
    discard: threadEnvironment.discardStored,
    show: async ({ title, description }) => {
      await showAlert(m(title), m(description), [{ title: m(msg("Got it")) }]);
    },
  });
