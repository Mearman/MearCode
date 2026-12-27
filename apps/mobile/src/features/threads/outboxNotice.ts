import {
  type OutboxNoticeAnswer,
  outboxNoticeButtons,
  presentOutboxNotices,
} from "@t3tools/client-runtime/state/outbox-notices";
import { getMessages } from "gt-react-native";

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
          outboxNoticeButtons(about).map((button) => ({
            text: m(button.title),
            style: button.style,
            onPress: () => resolve(button.answer),
          })),
          { cancelable: false },
        ),
      );
    },
  });
