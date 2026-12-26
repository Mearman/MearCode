import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { hostedMessageLink } from "@t3tools/shared/threadLinks";
import { useGT } from "gt-react-native";

import { CopyTextButton } from "./CopyTextButton";

/** Copies a link that opens this thread at the message. */
export function MessageLinkButton(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly onBeforeCopy: () => void;
  readonly tintColor: import("react-native").ColorValue;
  readonly buttonSize: number;
  readonly iconSize: number;
}) {
  const gt = useGT();
  return (
    <CopyTextButton
      accessibilityLabel={gt`Copy message link`}
      icon="link"
      text={hostedMessageLink(scopeThreadRef(props.environmentId, props.threadId), props.messageId)}
      onBeforeCopy={props.onBeforeCopy}
      tintColor={props.tintColor}
      buttonSize={props.buttonSize}
      iconSize={props.iconSize}
    />
  );
}
