import type { LegendListRef } from "@legendapp/list/react";
import { PROVISIONAL_ROW_READ_MS } from "@t3tools/client-runtime/state/opening-thread";
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { observeResize } from "~/lib/observeResize";
import { useDelayedStatus } from "../../hooks/useDelayedStatus";
import { useStableCallback } from "../../hooks/useStableCallback";
import type { TimelineViewport } from "./timelineViewport";
import { measuredEndOffset, settleListScroll } from "./useTimelinePositionRestore";

// Less than a third of a line, such as a tool row being a little taller than the footer it replaces.
const UNNOTICED_MOVE_PX = 4;

const rowElement = (element: HTMLElement, id: string) =>
  element.querySelector(`[data-timeline-row-id="${CSS.escape(id)}"]`);

/** Where the message's text ends below the top of the viewport; its footer and what follows vary. */
function messageTextEnd(element: HTMLElement, messageId: MessageId): number | undefined {
  const row = rowElement(element, messageId);
  if (!row) return undefined;
  const text = row.querySelector("[data-thread-find-text]") ?? row;
  return text.getBoundingClientRect().bottom - element.getBoundingClientRect().top;
}

interface Hold {
  readonly identity: string;
  readonly id: MessageId;
  /**
   * `pinned`: the loaded rows were laid out at the list's end, as any thread opens. `moved`: that
   * put the message elsewhere, so the list's own end pinning is off while it is brought back.
   */
  readonly phase: "pinned" | "moved";
}

/**
 * Keeps a provisional message where it is when its thread's detail replaces it, once it has been
 * on screen long enough to be read. The list otherwise rests at its end, and whatever the detail
 * adds below the message would push it away. A faster load opens at the end like any other.
 */
export function useProvisionalRowHold(input: {
  readonly listRef: RefObject<LegendListRef | null>;
  readonly viewport: TimelineViewport | null;
  readonly identity: string;
  /** The message while the provisional row stands in for it, else null. */
  readonly provisionalId: MessageId | null;
  readonly rows: ReadonlyArray<{ readonly id: string }>;
  /** False where something else decides the position: a restore, a citation, a sent message. */
  readonly enabled: boolean;
  readonly onLeftEnd: () => void;
}) {
  const { listRef, viewport, identity, provisionalId, rows, enabled } = input;
  const shown = useDelayedStatus(identity, provisionalId, PROVISIONAL_ROW_READ_MS);
  const [read, setRead] = useState<{ identity: string; id: MessageId } | null>(null);
  const [holdState, setHold] = useState<Hold | null>(null);
  const [space, setSpace] = useState<{ identity: string; height: number } | null>(null);
  const textEndRef = useRef<number | undefined>(undefined);
  const headerEndRef = useRef<HTMLDivElement>(null);
  const onLeftEnd = useStableCallback(input.onLeftEnd);
  const firstRowId = rows[0]?.id;

  let hold = holdState;
  if (read !== null && read.identity !== identity) setRead(null);
  else if (provisionalId !== null && shown === provisionalId && read?.id !== provisionalId) {
    setRead({ identity, id: provisionalId });
  } else if (read !== null && provisionalId === null && rows.length > 0) {
    setRead(null);
    if (rows.some((row) => row.id === read.id)) {
      hold = { ...read, phase: "pinned" };
      setHold(hold);
    }
  }
  if (hold !== null && (hold.identity !== identity || !(enabled || hold.phase === "moved"))) {
    hold = null;
    setHold(null);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records where the provisional row is on screen, which its replacement no longer shows
  useLayoutEffect(() => {
    const element = viewport?.scrollNode;
    if (provisionalId === null || !element) return;
    const measure = () => {
      textEndRef.current = messageTextEnd(element, provisionalId) ?? textEndRef.current;
    };
    measure();
    const content = element.firstElementChild;
    const stopObserving = observeResize(
      content ? [element, content, ...content.children] : [element],
      measure,
    );
    element.addEventListener("scroll", measure, { passive: true });
    return () => {
      stopObserving();
      element.removeEventListener("scroll", measure);
    };
  }, [provisionalId, viewport]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the list so the loaded message sits where its provisional row was, once the list has laid it out
  useLayoutEffect(() => {
    const list = listRef.current;
    const textEnd = textEndRef.current;
    if (hold === null || !list || !viewport || textEnd === undefined) return;
    const element = viewport.scrollNode;
    if (hold.phase === "pinned") {
      // The list lays the new rows out in this frame, before it paints.
      const frame = requestAnimationFrame(() => {
        const current = messageTextEnd(element, hold.id);
        const moved = current === undefined ? 0 : textEnd - current;
        if (moved <= UNNOTICED_MOVE_PX) {
          setHold(null);
          return;
        }
        flushSync(() => {
          setHold({ ...hold, phase: "moved" });
          if (element.scrollTop < moved && firstRowId !== undefined && headerEndRef.current) {
            // Too little is above the message to scroll it back down. The space takes the place of
            // what the list left there to rest these rows at its end.
            const row = rowElement(element, firstRowId);
            const left = row
              ? row.getBoundingClientRect().top - headerEndRef.current.getBoundingClientRect().top
              : 0;
            setSpace({ identity, height: Math.ceil(left + moved - element.scrollTop) });
          }
        });
      });
      return () => cancelAnimationFrame(frame);
    }
    let cancelled = false;
    const target = () => {
      const current = messageTextEnd(element, hold.id);
      return current === undefined ? undefined : Math.max(0, element.scrollTop + current - textEnd);
    };
    viewport.navigate({ releasesFollow: true });
    onLeftEnd();
    const releaseScrollHold = viewport.holdProgrammaticScroll();
    const stop = () => {
      cancelled = true;
      releaseScrollHold();
      unsubscribe();
    };
    // The reader moved: their position stands.
    const unsubscribe = viewport.subscribe(() => {
      stop();
      setHold(null);
    });
    const offset = target();
    if (offset !== undefined) {
      void list.scrollToOffset({
        offset: Math.min(offset, measuredEndOffset(element)),
        animated: false,
      });
    }
    void settleListScroll(list, target, () => cancelled).then(() => {
      if (cancelled) return;
      stop();
      setHold(null);
    });
    return stop;
  }, [firstRowId, hold, identity, listRef, onLeftEnd, viewport]);

  return {
    /** Whether the provisional row on screen has been there long enough to be read. */
    state:
      provisionalId === null ? undefined : read?.id === provisionalId ? "read" : ("shown" as const),
    /** Turns the list's own end pinning off. */
    moving: hold?.phase === "moved",
    /** Kept mounted, however much was added below it. */
    heldId: hold?.id ?? null,
    /** Goes at the end of the list's header. */
    header: (
      <div
        ref={headerEndRef}
        aria-hidden
        style={{ height: space?.identity === identity ? space.height : 0 }}
      />
    ),
  };
}
