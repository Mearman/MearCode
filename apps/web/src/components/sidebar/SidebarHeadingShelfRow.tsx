import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  headingShelfKey,
  type HeadingShelf,
  type ThreadListHeadingRow,
} from "@t3tools/client-runtime/state/thread-groups";
import { useGT } from "gt-react";

import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";

export function sidebarHeadingRowId(row: ThreadListHeadingRow) {
  return row.kind === "older"
    ? `${row.headingKey}:older`
    : headingShelfKey(row.headingKey, row.shelf);
}

const LOCKED = { draggable: true, droppable: true };

/** The row that opens and closes one shelf under a group or folder heading. */
export function SidebarHeadingShelfRow(props: {
  rowId: string;
  parentRow: string;
  shelf: HeadingShelf;
  count: number;
  open: boolean;
  onToggle: () => void;
}) {
  const gt = useGT();
  // Registered with the list so a drag measures and moves it, though it is never dragged.
  const { setNodeRef, transform, transition } = useSortable({ id: props.rowId, disabled: LOCKED });
  const label =
    props.shelf === "working" ? gt`Working` : props.shelf === "snoozed" ? gt`Snoozed` : gt`Settled`;
  const Chevron = props.open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <li
      ref={setNodeRef}
      data-heading-row={props.rowId}
      className="list-none"
      style={{ transform: CSS.Translate.toString(transform), transition }}
    >
      <button
        type="button"
        data-sidebar-row={props.rowId}
        data-sidebar-parent={props.parentRow}
        aria-expanded={props.open}
        onClick={props.onToggle}
        className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-md ps-6 pe-2.5 text-left text-xs text-sidebar-foreground/60 outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <Chevron aria-hidden className="size-3 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {props.count > 0 ? <span className="tabular-nums">{props.count}</span> : null}
      </button>
    </li>
  );
}
