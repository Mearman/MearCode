import type { LegendListRef } from "@legendapp/list/react";
import {
  PROVISIONAL_ROW_READ_MS,
  UNNOTICED_MOVE,
} from "@t3tools/client-runtime/state/provisional-row-hold";
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";

import { observeResize } from "~/lib/observeResize";
import { useDelayedStatus } from "../../hooks/useDelayedStatus";
import { useStableCallback } from "../../hooks/useStableCallback";
import type { TimelineViewport } from "./timelineViewport";
import { measuredEndOffset, settleListScroll } from "./useTimelinePositionRestore";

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
  /** False where something else decides the position: a restore, a citation, a sent message, an open card. */
  readonly enabled: boolean;
  /** The list follows its end, or does again once the reader went back there. */
  readonly following: boolean;
  readonly onLeftEnd: () => void;
}) {
  const { listRef, viewport, identity, provisionalId, rows, enabled, following } = input;
  const shown = useDelayedStatus(identity, provisionalId, PROVISIONAL_ROW_READ_MS);
  const [read, setRead] = useState<{ identity: string; id: MessageId } | null>(null);
  const [holdState, setHold] = useState<Hold | null>(null);
  const [space, setSpace] = useState<{ identity: string; height: number } | null>(null);
  /** Set from a hold until the reader next moves the list. */
  const [restingIdentity, setResting] = useState<string | null>(null);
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

  const resting = restingIdentity === identity;
  if (restingIdentity !== null && !resting) setResting(null);
  // At its end the list pads short content itself, so the space has nothing left to do there.
  if (space !== null && (space.identity !== identity || (following && hold === null && !resting))) {
    setSpace(null);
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
      // Resizes arrive after the list laid the new rows out and before that frame paints, which a
      // frame callback is not: one asked for during a frame runs in the next.
      const content = element.firstElementChild;
      const stopObserving = observeResize(
        content ? [element, content, ...content.children] : [element],
        () => {
          const current = messageTextEnd(element, hold.id);
          const moved = current === undefined ? 0 : textEnd - current;
          // Down as well: a list that has only just mounted can show its rows before it is at its end.
          if (Math.abs(moved) <= UNNOTICED_MOVE) return;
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
        },
      );
      // Nothing moved it in the frame that shows the loaded rows.
      let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => setHold(null));
      });
      return () => {
        stopObserving();
        cancelAnimationFrame(frame);
      };
    }
    let cancelled = false;
    const target = () => {
      const current = messageTextEnd(element, hold.id);
      if (current === undefined) return undefined;
      const offset = Math.max(0, element.scrollTop + current - textEnd);
      const end = measuredEndOffset(element);
      return Math.abs(end - offset) <= UNNOTICED_MOVE ? end : offset;
    };
    const releaseScrollHold = viewport.holdProgrammaticScroll();
    // Each offset once: two that undo each other would otherwise never let the frame paint.
    const tried = new Set<number>();
    const putBack = () => {
      const offset = target();
      if (offset === undefined) return;
      const reachable = Math.round(Math.min(offset, measuredEndOffset(element)));
      if (Math.abs(reachable - element.scrollTop) <= UNNOTICED_MOVE || tried.has(reachable)) return;
      tried.add(reachable);
      void list.scrollToOffset({ offset: reachable, animated: false });
    };
    // Scrolling mounts rows above the message at estimated heights. The list moves everything once
    // they are measured, which this hears of before that frame paints.
    const relaid = new MutationObserver(putBack);
    const stop = () => {
      cancelled = true;
      relaid.disconnect();
      releaseScrollHold();
      unsubscribe();
    };
    // The reader moved: their position stands.
    const unsubscribe = viewport.subscribe(() => {
      stop();
      setHold(null);
    });
    relaid.observe(element, {
      attributeFilter: ["style"],
      childList: true,
      subtree: true,
    });
    putBack();
    void settleListScroll(list, target, () => cancelled).then(() => {
      if (cancelled) return;
      stop();
      setHold(null);
      // The list still follows its end if that is where the message belongs.
      if (measuredEndOffset(element) - element.scrollTop <= UNNOTICED_MOVE) return;
      setResting(identity);
      viewport.navigate({ releasesFollow: true });
      onLeftEnd();
    });
    return stop;
  }, [firstRowId, hold, identity, listRef, onLeftEnd, viewport]);

  // After the effect above, whose own navigation is not the reader's.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for the reader moving the list
  useLayoutEffect(
    () => (resting && viewport ? viewport.subscribe(() => setResting(null)) : undefined),
    [resting, viewport],
  );

  return {
    /** `read`: on screen long enough. `settling`: loaded, and being put back in its place. */
    state:
      provisionalId !== null
        ? read?.id === provisionalId
          ? ("read" as const)
          : ("shown" as const)
        : hold !== null
          ? ("settling" as const)
          : undefined,
    /**
     * The message holds its place, so the list is not at its end even when that is close enough
     * for it to start following again.
     */
    resting,
    /** Turns the list's own end pinning off. */
    moving: hold?.phase === "moved",
    /** Kept mounted, however much was added below it. */
    heldId: hold?.id ?? null,
    /** Goes at the end of the list's header. */
    header: (
      <div
        ref={headerEndRef}
        aria-hidden
        data-provisional-space
        style={{ height: space?.identity === identity ? space.height : 0 }}
      />
    ),
  };
}
