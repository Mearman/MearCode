import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { environmentThreadDetails } from "../../state/threads";
import { LinkRequestCard } from "./LinkRequestCard";
import { SecretRequestCard } from "./SecretRequestCard";

/** Secret and link cards the thread waits on, shown before its timeline has them. */
export function WaitingRequestCards(props: { readonly threadRef: ScopedThreadRef }) {
  const rows = useAtomValue(environmentThreadDetails.waitingCardsAtom(props.threadRef));
  return rows.map(({ item, visibility }) =>
    item.type === "secret_request" ? (
      <SecretRequestCard
        key={item.id}
        environmentId={props.threadRef.environmentId}
        item={item}
        visibility={visibility}
      />
    ) : item.type === "link_request" ? (
      <LinkRequestCard
        key={item.id}
        environmentId={props.threadRef.environmentId}
        item={item}
        visibility={visibility}
      />
    ) : null,
  );
}
