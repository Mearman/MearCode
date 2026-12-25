import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { environmentThreadDetails } from "../../state/threads.ts";
import { AgentRequestCard } from "./AgentRequestCards.tsx";

/** Secret and link cards the thread waits on, shown before its timeline has them. */
export function WaitingRequestCards(props: { readonly threadRef: ScopedThreadRef }) {
  const rows = useAtomValue(environmentThreadDetails.waitingCardsAtom(props.threadRef));
  return rows.map((row) => (
    <AgentRequestCard
      key={row.item.id}
      environmentId={props.threadRef.environmentId}
      projectedItem={row}
    />
  ));
}
