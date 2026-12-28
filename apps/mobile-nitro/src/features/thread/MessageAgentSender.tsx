import { useAtomValue } from "@effect/atom-react";
import { messageSenderReference, threadReferenceRef } from "@t3tools/client-runtime/thread-origin";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { Text } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { useTheme } from "../../ui/theme.ts";

const noShellAtom = Atom.make(null).pipe(Atom.keepAlive);

/** The thread whose agent sent a message, by its title where this device knows it. */
export function MessageAgentSender(props: {
  readonly environmentId: EnvironmentId;
  readonly message: Parameters<typeof messageSenderReference>[0];
}) {
  const theme = useTheme();
  const m = useMessages();
  const sender = messageSenderReference(props.message);
  const ref = sender === null ? null : threadReferenceRef(sender, props.environmentId);
  const shell = useAtomValue(
    ref === null ? noShellAtom : environmentThreadShells.threadShellAtom(ref),
  );
  return (
    <Text
      fontSize={11}
      fontWeight="medium"
      color={theme.muted}
      numberOfLines={1}
      iosRenderer="label"
    >
      {shell?.title.trim() || sender?.title?.trim() || m(msg("Agent"))}
    </Text>
  );
}
