import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { Text } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import {
  childLoadFailedAtom,
  environmentThreadDetails,
  pendingLoadFailedAtom,
  retryPendingRequests,
} from "../../state/threads.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { AgentRequestCard } from "./AgentRequestCards.tsx";

/** Says that something the thread waits on did not load, and asks for it again. */
export function PendingLoadFailedNotice(props: {
  readonly threadRef: ScopedThreadRef;
  /** For a thread that is not the open one. */
  readonly child?: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const failed = useAtomValue(
    (props.child ? childLoadFailedAtom : pendingLoadFailedAtom)(props.threadRef),
  );
  return failed ? (
    <Pressable onPress={() => retryPendingRequests(appAtomRegistry, props.threadRef)}>
      <Text fontSize={13} color={theme.warningForeground}>
        {m(msg("Couldn't load work. Tap to retry."))}
      </Text>
    </Pressable>
  ) : null;
}

/** Secret and link cards the thread waits on, shown before its timeline has them. */
export function WaitingRequestCards(props: { readonly threadRef: ScopedThreadRef }) {
  const rows = useAtomValue(environmentThreadDetails.waitingCardsAtom(props.threadRef));
  const cards = rows.map((row) => (
    <AgentRequestCard
      key={row.item.id}
      environmentId={props.threadRef.environmentId}
      projectedItem={row}
    />
  ));
  return (
    <>
      <PendingLoadFailedNotice threadRef={props.threadRef} />
      {cards}
    </>
  );
}
