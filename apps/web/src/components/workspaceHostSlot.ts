import { type ComponentType, createElement, useSyncExternalStore } from "react";

// The chat's code is not in the app's first chunks, while what draws chats has to outlive every page.

let host: ComponentType | null = null;
const listeners = new Set<() => void>();

/** Sets what draws the chats of all windows, once the code of one is there. */
export function provideWorkspaceHost(next: ComponentType): void {
  host = next;
  for (const listener of listeners) listener();
}

/** Where what draws the chats is, as soon as there is any. */
export function WorkspaceHostSlot() {
  const current = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => host,
    () => null,
  );
  return current === null ? null : createElement(current);
}
