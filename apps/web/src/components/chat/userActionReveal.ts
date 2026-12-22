import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { create } from "zustand";

/** Names one thread's "Waiting on you" line. */
export function userActionRevealKey(environmentId: EnvironmentId, threadId: ThreadId): string {
  return scopedThreadKey(scopeThreadRef(environmentId, threadId));
}

/**
 * A request to bring one thread's "Waiting on you" line into view and flash it. Held until the
 * line renders, since the thread it belongs to may not be open yet.
 */
export const useUserActionReveal = create<{
  readonly key: string | null;
  readonly reveal: (key: string) => void;
  readonly done: () => void;
}>((set) => ({
  key: null,
  reveal: (key) => set({ key }),
  done: () => set({ key: null }),
}));
