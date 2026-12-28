import {
  type OutboxNotice,
  type OutboxNoticeAnswer,
  outboxNoticeButtons,
} from "@t3tools/client-runtime/state/outbox-notices";
import type { Alert } from "react-native";

import type { MessageResolver } from "../../i18n/messages";

/** Shows the notice with `alert` and ends with the answer, or when another dialog took its place. */
export const showOutboxNoticeAlert = (
  { title, description, about }: OutboxNotice,
  m: MessageResolver,
  alert: typeof Alert.alert,
) =>
  new Promise<OutboxNoticeAnswer | "replaced">((resolve) =>
    alert(
      m(title),
      m(description),
      outboxNoticeButtons(about).map((button) => ({
        text: m(button.title),
        style: button.style,
        onPress: () => resolve(button.answer),
      })),
      { cancelable: false, onDismiss: () => resolve("replaced") },
    ),
  );
