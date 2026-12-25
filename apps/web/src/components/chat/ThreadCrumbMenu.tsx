import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useAtomValue } from "@effect/atom-react";
import type { ReactNode } from "react";

import { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import { canShareWithGuestAtom } from "./guestShareAvailability";
import { contextMenuSourceOf } from "~/contextMenuSource";

/** Gives a breadcrumb entry the menu of the thread it names, not the header's. */
export function ThreadCrumbMenu(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly environmentId: EnvironmentId;
  readonly projectCwd: string | null;
  readonly children: ReactNode;
}) {
  const canShareWithGuest = useAtomValue(
    canShareWithGuestAtom(props.threadRef?.environmentId ?? props.environmentId),
  );
  const { openMenu } = useThreadActionMenu({
    threadRef: props.threadRef,
    projectCwd: props.projectCwd,
    canShareWithGuest,
  });
  return (
    <span
      className="flex min-w-0 max-w-full items-center"
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (props.threadRef === null) return;
        openMenu({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
      }}
    >
      {props.children}
    </span>
  );
}
