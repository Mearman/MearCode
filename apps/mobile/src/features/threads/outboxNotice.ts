import { presentOutboxNotices } from "@t3tools/client-runtime/state/outbox-notices";
import { getMessages } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import { threadEnvironment } from "../../state/threads";
import { showOutboxNoticeAlert } from "./outboxNoticeAlert";

/** Tells the user about each change stored on this device that will not be sent. App-lifetime. */
export const installOutboxNotice = () =>
  presentOutboxNotices({
    registry: appAtomRegistry,
    noticesAtom: threadEnvironment.outboxNoticesAtom,
    close: threadEnvironment.closeOutboxNotice,
    show: async (notice) =>
      showOutboxNoticeAlert(notice, await getMessages(), Dialog.alertWhenFree),
  });
