import type { ThreadHeadingState } from "@t3tools/client-runtime/state/thread-groups";
import { T } from "gt-react";
import { ChevronDownIcon, ChevronsDownIcon } from "lucide-react";

import { cn } from "../../lib/utils";

/** The direction an arrow key asked for, left on the heading by the sidebar tree. */
export function sidebarHeadingStep(value: string | undefined) {
  return value === "up" || value === "down" ? value : undefined;
}

/** Right when collapsed, down when open, doubled when settled threads are listed too. */
export function SidebarHeadingChevron(props: { state: ThreadHeadingState; className: string }) {
  const Icon = props.state === "expanded" ? ChevronsDownIcon : ChevronDownIcon;
  return (
    <>
      <Icon
        aria-hidden
        className={cn(props.className, props.state === "collapsed" && "-rotate-90")}
      />
      {props.state === "expanded" ? (
        <span className="sr-only">
          <T>Showing settled threads</T>
        </span>
      ) : null}
    </>
  );
}
