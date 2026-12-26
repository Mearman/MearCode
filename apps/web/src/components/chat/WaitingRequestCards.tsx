import { useAtomValue } from "@effect/atom-react";
import { msg, useMessages } from "gt-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { appAtomRegistry } from "../../rpc/atomRegistry";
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
    <button
      type="button"
      className="text-destructive text-xs underline"
      onClick={() => retryPendingRequests(appAtomRegistry, props.threadRef)}
    >
      {m(msg("Couldn't load work. Click to retry."))}
    </button>
  ) : null;
}

/** Secret and link cards the thread waits on, shown before its timeline has them. */
export function WaitingRequestCards(props: { readonly threadRef: ScopedThreadRef }) {
  const rows = useAtomValue(environmentThreadDetails.waitingCardsAtom(props.threadRef));
  const cards = rows.map(({ item, visibility }) =>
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
  return (
    <>
      <PendingLoadFailedNotice threadRef={props.threadRef} />
      {cards}
    </>
  );
}
