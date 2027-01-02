import { openIntentOf } from "@t3tools/client-runtime/activation";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import { useGT } from "gt-react";
import { createContext, use, type KeyboardEvent, type MouseEvent } from "react";

import { activationIntentOf } from "../activation/activation";
import { contextMenuSourceOf } from "../contextMenuSource";
import { useOwnerWindow } from "../lib/ownerWindow";
import { readLocalApi } from "../localApi";

/**
 * False where the threads a view names cannot be opened from it, such as a read-only timeline
 * with no environment behind it. Nothing that would open one is offered there.
 */
export const SideThreadsOpenContext = createContext(true);

/** The side thread intent of a click or key press, or undefined where it opens nothing. */
const intentOf = (event: MouseEvent | KeyboardEvent): SideThreadOpenIntent | undefined => {
  const intent = openIntentOf(activationIntentOf(event));
  return intent === "open" || intent === "window" ? "primary" : intent;
};

/**
 * The pointer and key handlers of anything that opens a side thread: a plain click or Enter opens it
 * where the setting says, the modifier or a middle click in a background tab, and the modifier with
 * Shift in a split.
 */
export function sideThreadHandlers(open: (intent: SideThreadOpenIntent) => void) {
  const openAs = (event: MouseEvent | KeyboardEvent) => {
    const intent = intentOf(event);
    if (intent === undefined) return;
    event.preventDefault();
    open(intent);
  };
  return {
    onClick: openAs,
    // Middle button: keeps the browser's autoscroll from starting under the click.
    onMouseDown: (event: MouseEvent) => {
      if (event.button === 1) event.preventDefault();
    },
    onAuxClick: (event: MouseEvent) => {
      if (event.button === 1) openAs(event);
    },
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key !== "Enter") return;
      const intent = intentOf(event);
      if (intent === undefined || intent === "primary") return;
      event.preventDefault();
      event.stopPropagation();
      open(intent);
    },
  };
}

/**
 * The handlers every row, card and chip that opens a subagent, a side chat or a linked thread
 * shares, with a context menu that names the panel or the main view. Pass `panel: false` to hide the panel action outside pop-outs too.
 * Where threads cannot be opened (`SideThreadsOpenContext`) it gives no handlers at all.
 */
export function useSideThreadTrigger() {
  const gt = useGT();
  const canOpen = use(SideThreadsOpenContext);
  const view = useOwnerWindow();
  return (open: (intent: SideThreadOpenIntent) => void, options?: { readonly panel?: boolean }) => {
    if (!canOpen) return {};
    // Named one by one so the type keeps each handler optional where there are none.
    const { onClick, onMouseDown, onAuxClick, onKeyDown } = sideThreadHandlers(open);
    return {
      onClick,
      onMouseDown,
      onAuxClick,
      onKeyDown,
      onContextMenu: (event: MouseEvent) => {
        const api = readLocalApi();
        if (!api) return;
        event.preventDefault();
        event.stopPropagation();
        const items = [
          ...(view !== window || options?.panel === false
            ? []
            : ([{ id: "panel", label: gt`Open in side panel` }] as const)),
          { id: "main", label: gt`Open in main view` },
          { id: "background", label: gt`Open in new tab` },
          { id: "beside", label: gt`Open in split pane` },
        ] as const;
        void api.contextMenu
          .show(items, { x: event.clientX, y: event.clientY }, contextMenuSourceOf(event))
          .then(
            (clicked) => {
              if (clicked !== null) open(clicked);
            },
            () => undefined,
          );
      },
    };
  };
}
