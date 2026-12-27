import { presentOutboxNotices } from "@t3tools/client-runtime/state/outbox-notices";
import { getMessages, msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import { threadEnvironment } from "../../state/threads";

/** Tells the user about each change stored on this device that will not be sent. App-lifetime. */
export const installOutboxNotice = () =>
  presentOutboxNotices({
    registry: appAtomRegistry,
    noticesAtom: threadEnvironment.outboxNoticesAtom,
    discard: threadEnvironment.discardStored,
    show: async ({ title, description }) => {
      const m = await getMessages();
      await new Promise<void>((resolve) =>
        Dialog.alert(
          m(title),
          m(description),
          [{ text: m(msg("Got it")), onPress: () => resolve() }],
          { cancelable: false },
        ),
      );
    },
  });
