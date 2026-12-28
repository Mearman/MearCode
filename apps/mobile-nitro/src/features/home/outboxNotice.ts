import {
  outboxNoticeAnswer,
  outboxNoticeButtons,
  presentOutboxNotices,
} from "@t3tools/client-runtime/state/outbox-notices";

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
    show: async ({ title, description, about }) =>
      outboxNoticeAnswer(
        about,
        await showAlert(
          m(title),
          m(description),
          outboxNoticeButtons(about).map((button) => ({ ...button, title: m(button.title) })),
        ),
      ),
    onForeground: (listener) =>
      onAppStateChange((state) => {
        if (state === "active") listener();
      }),
  });
