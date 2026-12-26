import type { LegendListRef } from "@legendapp/list/react";
import {
  finishThreadMessageJump,
  pendingThreadMessageJump,
  subscribeThreadMessageJump,
} from "@t3tools/client-runtime/thread-message-jump";
import { useGT } from "gt-react";
import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";

import { toastManager } from "../ui/toast";

const JUMP_VIEW_MARGIN = 96;

/**
 * The entry this thread was asked to show (`requestThreadMessageJump`). `entryId` stays after the
 * jump lands, so what was unfolded for it stays unfolded; `pending` ends then.
 */
export function useTimelineEntryJumpTarget(threadKey: string) {
  const requested = useSyncExternalStore(subscribeThreadMessageJump, () =>
    pendingThreadMessageJump(threadKey),
  );
  const [target, setTarget] = useState<{ threadKey: string; entryId: string } | null>(null);
  if (requested !== null && (target?.threadKey !== threadKey || target.entryId !== requested)) {
    setTarget({ threadKey, entryId: requested });
  }
  return {
    entryId: target?.threadKey === threadKey ? target.entryId : null,
    pending: requested !== null,
  };
}

/**
 * Scrolls the timeline to a pending jump's entry, first paging in history the entry is above.
 * `rowIndex` is -1 until a row shows it.
 */
export function useTimelineEntryJump({
  threadKey,
  entryId,
  pending,
  ready,
  loaded,
  rowIndex,
  firstEntryId,
  listRef,
  container,
  historyControls,
  onLand,
}: {
  threadKey: string;
  entryId: string | null;
  pending: boolean;
  ready: boolean;
  loaded: boolean;
  rowIndex: number;
  firstEntryId: string | undefined;
  listRef: RefObject<LegendListRef | null>;
  container: HTMLElement | null;
  historyControls:
    | {
        readonly hasMoreHistory: boolean;
        readonly gaps?: ReadonlyArray<unknown>;
        readonly loading: boolean;
        readonly error: string | null;
        readonly onLoadEarlier: (throughEntryId?: string) => void;
      }
    | undefined;
  /** Releases the timeline's follow of its end before the jump moves it. */
  onLand: () => void;
}) {
  const gt = useGT();
  const requestedPage = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pages history in until the jump's entry is loaded, then scrolls the list to it
  useEffect(() => {
    if (!pending || entryId === null || !ready) return;
    if (!loaded) {
      if (historyControls?.loading) return;
      const unloaded =
        historyControls !== undefined &&
        historyControls.error === null &&
        (historyControls.hasMoreHistory || (historyControls.gaps?.length ?? 0) > 0);
      // A page that changed nothing means the entry is not there to be reached.
      const page = `${entryId}:${firstEntryId ?? ""}`;
      if (unloaded && requestedPage.current !== page) {
        requestedPage.current = page;
        historyControls.onLoadEarlier(entryId);
        return;
      }
      finishThreadMessageJump(threadKey);
      toastManager.add({ type: "warning", title: gt`Could not find where this message was sent` });
      return;
    }
    const list = listRef.current;
    if (rowIndex < 0 || !list) return;
    requestedPage.current = null;
    onLand();
    void list
      .scrollToIndex({ index: rowIndex, animated: false, viewOffset: JUMP_VIEW_MARGIN })
      .then(() => {
        // An unfolded group is one tall row, so the call itself is brought into view within it.
        container
          ?.querySelector(`[data-work-entry-id="${CSS.escape(entryId)}"]`)
          ?.scrollIntoView({ block: "center" });
        finishThreadMessageJump(threadKey);
      });
  }, [
    container,
    entryId,
    firstEntryId,
    gt,
    historyControls,
    listRef,
    loaded,
    onLand,
    pending,
    ready,
    rowIndex,
    threadKey,
  ]);
}
