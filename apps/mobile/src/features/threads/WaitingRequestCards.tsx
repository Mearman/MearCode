import { useAtomValue } from "@effect/atom-react";
import { msg, useMessages } from "gt-react-native";
import { Pressable } from "react-native";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { appAtomRegistry } from "../../state/atom-registry";
import { AppText } from "../../components/ui/AppText";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import {
  childLoadFailedAtom,
  environmentThreadDetails,
  pendingLoadFailedAtom,
  retryPendingRequests,
} from "../../state/threads";
import { LinkRequestCard } from "./LinkRequestCard";
import { SecretRequestCard } from "./SecretRequestCard";

/** Says that something the thread waits on did not load, and asks for it again. */
export function PendingLoadFailedNotice(props: {
  readonly threadRef: ScopedThreadRef;
  /** For a thread that is not the open one. */
  readonly child?: boolean;
}) {
  const m = useMessages();
  const failed = useAtomValue(
    (props.child ? childLoadFailedAtom : pendingLoadFailedAtom)(props.threadRef),
  );
  return failed ? (
    <Pressable
      accessibilityRole="button"
      onPress={() => retryPendingRequests(appAtomRegistry, props.threadRef)}
    >
      <AppText className="px-4 py-2 font-sans text-sm text-danger-foreground">
        {m(msg("Couldn't load work. Tap to retry."))}
      </AppText>
    </Pressable>
  ) : null;
}

/** Secret and link cards the thread waits on, shown before its feed has them. */
export function WaitingRequestCards(props: { readonly threadRef: ScopedThreadRef }) {
  const rows = useAtomValue(environmentThreadDetails.waitingCardsAtom(props.threadRef));
  const iconColor = useUniwindTheme()["--color-icon-subtle"];
  const cards = rows.map((row) =>
    row.item.type === "secret_request" ? (
      <SecretRequestCard
        key={row.item.id}
        environmentId={props.threadRef.environmentId}
        projectedItem={row}
        iconColor={iconColor}
      />
    ) : (
      <LinkRequestCard
        key={row.item.id}
        environmentId={props.threadRef.environmentId}
        projectedItem={row}
        iconColor={iconColor}
      />
    ),
  );
  return (
    <>
      <PendingLoadFailedNotice threadRef={props.threadRef} />
      {cards}
    </>
  );
}
