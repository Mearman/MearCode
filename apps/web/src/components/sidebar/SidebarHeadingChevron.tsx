import type { ThreadHeadingState } from "@t3tools/client-runtime/state/thread-groups";
import { T } from "gt-react";
import { ChevronDownIcon, ChevronsDownIcon } from "lucide-react";

import { cn } from "../../lib/utils";

/** The direction an arrow key asked for, left on the heading by the sidebar tree. */
export function sidebarHeadingStep(value: string | undefined) {
  return value === "up" || value === "down" ? value : undefined;
}

/** Right when collapsed, down when open, dotted with working threads listed, doubled with all. */
export function SidebarHeadingChevron(props: { state: ThreadHeadingState; className: string }) {
  const Icon = props.state === "expanded" ? ChevronsDownIcon : ChevronDownIcon;
  return (
    <>
      <span className="relative inline-flex shrink-0">
        <Icon
          aria-hidden
          className={cn(props.className, props.state === "collapsed" && "-rotate-90")}
        />
        {props.state === "working" ? (
          <span
            aria-hidden
            data-heading-working-dot=""
            className="absolute -right-0.5 -bottom-0.5 size-1 rounded-full bg-info"
          />
        ) : null}
      </span>
      {props.state === "working" ? (
        <span className="sr-only">
          <T>Showing working threads</T>
        </span>
      ) : null}
      {props.state === "expanded" ? (
        <span className="sr-only">
          <T>Showing settled threads</T>
        </span>
      ) : null}
    </>
  );
}
