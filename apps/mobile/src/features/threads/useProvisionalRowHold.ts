import type { LegendListRef } from "@legendapp/list/react-native";
import {
  PROVISIONAL_ROW_READ_MS,
  provisionalRowShift,
} from "@t3tools/client-runtime/state/provisional-row-hold";
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import { type RefObject, useEffect, useEffectEvent, useRef, useState } from "react";

import { useDelayedStatus } from "../../lib/useDelayedStatus";

type HeldList = Pick<LegendListRef, "scrollToKey"> & {
  readonly getState: () => Pick<
    ReturnType<LegendListRef["getState"]>,
    "indexByKey" | "positionAtIndex" | "sizeAtIndex" | "scrollLength"
  >;
};

interface Hold {
  readonly key: string;
  readonly id: MessageId;
  /**
   * `pinned`: the loaded rows were laid out at the list's end, as any thread opens. `moved`: that
   * put the message elsewhere, so the list's own end pinning is off while it is brought back.
   */
  readonly phase: "pinned" | "moved";
}

/**
 * Keeps a provisional message where it is when its thread's detail replaces it, once it has been
 * on screen long enough to be read. The list rests at its end, so whatever renders below the
 * message, in rows or in the list's footer, would push it away. A card that waits on the person
 * moves from above the composer to below the message, so the list stays at its end to show it.
 */
export function useProvisionalRowHold(input: {
  readonly listRef: RefObject<HeldList | null>;
  readonly threadKey: string;
  /** The message while the provisional row stands in for it, else null. */
  readonly provisionalId: MessageId | null;
  readonly rows: ReadonlyArray<{ readonly id: string }>;
  /**
   * Whether the thread opens at its end. False where something else decides the position, such as
   * a jump, and undefined while that is still being worked out from the loaded rows.
   */
  readonly opensAtEnd: boolean | undefined;
  readonly restsAtEnd: boolean;
  readonly cardOpen: boolean;
  /** Read when it is needed: the list's lengths around its rows, without the blank space. */
  readonly readLengths: () => {
    readonly header: number;
    readonly footer: number;
    readonly insets: number;
  };
}) {
  const { listRef, threadKey, provisionalId, rows, opensAtEnd, restsAtEnd, cardOpen, readLengths } =
    input;
  const shown = useDelayedStatus(threadKey, provisionalId, PROVISIONAL_ROW_READ_MS);
  const [read, setRead] = useState<{ key: string; id: MessageId } | null>(null);
  const [holdState, setHold] = useState<Hold | null>(null);
  const [space, setSpace] = useState<{ key: string; height: number; leftEnd: boolean } | null>(
    null,
  );
  const belowBeforeRef = useRef(0);

  if (read !== null && read.key !== threadKey) setRead(null);
  else if (provisionalId !== null && shown === provisionalId && read?.id !== provisionalId) {
    setRead({ key: threadKey, id: provisionalId });
  } else if (
    read !== null &&
    provisionalId === null &&
    rows.length > 0 &&
    opensAtEnd !== undefined
  ) {
    setRead(null);
    if (opensAtEnd && restsAtEnd && !cardOpen && rows.some((row) => row.id === read.id)) {
      setHold({ ...read, phase: "pinned" });
    }
  }
  const hold = holdState?.key === threadKey ? holdState : null;
  if (holdState !== null && hold === null) setHold(null);
  if (space !== null) {
    // At its end the list pads short content itself, so the space has nothing left to do there.
    if (space.key !== threadKey || (space.leftEnd && restsAtEnd && hold === null)) setSpace(null);
    else if (!space.leftEnd && !restsAtEnd) setSpace({ ...space, leftEnd: true });
  }

  const measureBelow = (id: MessageId): number | undefined => {
    const state = listRef.current?.getState();
    const index = state?.indexByKey(id);
    if (!state || index === undefined) return undefined;
    let below = readLengths().footer;
    for (let after = index + 1; after < rows.length; after += 1) below += state.sizeAtIndex(after);
    return below;
  };
  const place = (held: Hold): { readonly shift: number; readonly space: number } => {
    const state = listRef.current?.getState();
    const belowNow = measureBelow(held.id);
    if (!state || belowNow === undefined) return { shift: 0, space: 0 };
    const lengths = readLengths();
    const last = rows.length - 1;
    return provisionalRowShift({
      belowBefore: belowBeforeRef.current,
      belowNow,
      contentLength:
        lengths.header + state.positionAtIndex(last) + state.sizeAtIndex(last) + lengths.footer,
      viewportLength: state.scrollLength - lengths.insets,
    });
  };

  const settle = useEffectEvent((held: Hold, isCancelled: () => boolean) => {
    const placed = place(held);
    if (placed.shift === 0) {
      setHold(null);
      return;
    }
    if (held.phase === "pinned" || (space?.height ?? 0) !== placed.space) {
      if (placed.space > 0 || space !== null) {
        setSpace({ key: threadKey, height: placed.space, leftEnd: space?.leftEnd ?? false });
      }
      // Runs this again with the space in place and end pinning off.
      setHold({ ...held, phase: "moved" });
      return;
    }
    void listRef.current
      ?.scrollToKey({
        key: held.id,
        viewPosition: 1,
        viewOffset: -belowBeforeRef.current,
        animated: false,
      })
      .then(() => {
        // Rows and the footer can still measure in, which moves the message again.
        requestAnimationFrame(() => {
          if (isCancelled()) return;
          const again = place(held);
          setHold(
            again.shift === placed.shift && again.space === placed.space ? null : { ...held },
          );
        });
      });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the native list to the loaded message after the commit that laid out its row
  useEffect(() => {
    if (hold === null) return;
    let cancelled = false;
    const isCancelled = () => cancelled;
    const frame = requestAnimationFrame(() => settle(hold, isCancelled));
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [hold]);

  return {
    /** Turns the list's own end pinning off. */
    moving: hold?.phase === "moved",
    /** Blank space above the first row, in points. */
    space: space?.key === threadKey ? space.height : 0,
    /** Call when the list measured something, to know where the provisional row is. */
    measured: () => {
      if (provisionalId === null) return;
      belowBeforeRef.current = measureBelow(provisionalId) ?? belowBeforeRef.current;
    },
    /** The reader took the list: their position stands. */
    release: () => setHold(null),
  };
}
