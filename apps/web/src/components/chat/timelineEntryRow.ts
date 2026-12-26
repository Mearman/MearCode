import type { TimelineEntry } from "../../session-logic";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

/** The row that shows `entry`: its own, or the summary of the tool group it is folded into. */
export function timelineEntryRow(
  rows: ReadonlyArray<MessagesTimelineRow>,
  entries: ReadonlyArray<TimelineEntry>,
  entry: TimelineEntry,
): { readonly index: number; readonly row: MessagesTimelineRow } | null {
  const own = rows.findIndex((row) => row.id === entry.id);
  if (own >= 0) return { index: own, row: rows[own]! };
  // A group's rows are named after its first entry, which may be any work entry before this one.
  for (let at = entries.indexOf(entry); at >= 0 && entries[at]!.kind === "work"; at -= 1) {
    const toggle = `work-toggle:${entries[at]!.id}`;
    const index = rows.findIndex((row) => row.id === toggle);
    if (index >= 0) return { index, row: rows[index]! };
  }
  return null;
}
