import {
  DELETE_UNREADABLE,
  KEEP_UNREADABLE,
  type OutboxNoticeAnswer,
  presentOutboxNotices,
} from "@t3tools/client-runtime/state/outbox-notices";
import { getMessages, msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import { threadEnvironment } from "../../state/threads";

/** Tells the user about each change stored on this device that will not be sent. App-lifetime. */
export const installOutboxNotice = () =>
  presentOutboxNotices({
    registry: appAtomRegistry,
    noticesAtom: threadEnvironment.outboxNoticesAtom,
    close: threadEnvironment.closeOutboxNotice,
    show: async ({ title, description, about }) => {
      const m = await getMessages();
      return new Promise<OutboxNoticeAnswer>((resolve) =>
        Dialog.alert(
          m(title),
          m(description),
          about.type === "failed"
            ? [{ text: m(msg("Got it")), onPress: () => resolve("dismiss") }]
            : [
                { text: m(KEEP_UNREADABLE), style: "cancel", onPress: () => resolve("dismiss") },
                {
                  text: m(DELETE_UNREADABLE),
                  style: "destructive",
                  onPress: () => resolve("delete"),
                },
              ],
          { cancelable: false },
        ),
      );
    },
  });
