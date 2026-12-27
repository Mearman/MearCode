import {
  DELETE_UNREADABLE,
  KEEP_UNREADABLE,
  presentOutboxNotices,
} from "@t3tools/client-runtime/state/outbox-notices";
import { msg } from "gt-i18n";

import { m } from "../../i18n/messages.ts";
import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { threadEnvironment } from "../../state/threads.ts";
import { showAlert } from "../../ui/uikit.ts";

/** Tells the user about each change stored on this device that will not be sent. App-lifetime. */
export const installOutboxNotice = () =>
  presentOutboxNotices({
    registry: appAtomRegistry,
    noticesAtom: threadEnvironment.outboxNoticesAtom,
    close: threadEnvironment.closeOutboxNotice,
    show: async ({ title, description, about }) => {
      const index = await showAlert(
        m(title),
        m(description),
        about.type === "failed"
          ? [{ title: m(msg("Got it")) }]
          : [
              { title: m(KEEP_UNREADABLE), style: "cancel" },
              { title: m(DELETE_UNREADABLE), style: "destructive" },
            ],
      );
      // -1 when there was no screen to show it on, or it was closed without an answer.
      if (index < 0) return "not-shown";
      return index === 1 ? "delete" : "dismiss";
    },
    onForeground: (listener) =>
      onAppStateChange((state) => {
        if (state === "active") listener();
      }),
  });
