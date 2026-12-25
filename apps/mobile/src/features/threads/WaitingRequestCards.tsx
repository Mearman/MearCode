import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { environmentThreadDetails } from "../../state/threads";
import { LinkRequestCard } from "./LinkRequestCard";
import { SecretRequestCard } from "./SecretRequestCard";

/** Secret and link cards the thread waits on, shown before its feed has them. */
export function WaitingRequestCards(props: { readonly threadRef: ScopedThreadRef }) {
  const rows = useAtomValue(environmentThreadDetails.waitingCardsAtom(props.threadRef));
  const iconColor = useUniwindTheme()["--color-icon-subtle"];
  return rows.map((row) =>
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
}
