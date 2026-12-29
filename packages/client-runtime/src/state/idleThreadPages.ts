import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { isThreadRunWorking } from "./threadInbox.ts";
import { effectiveSnoozed } from "./threadSettled.ts";

// A reconnect after a long absence can report many finished threads at once.
const MAX_IDLE_PAGES_PER_UPDATE = 8;

type ListedThread = Pick<EnvironmentThreadShell, "environmentId" | "id" | "settledOverride"> &
  Parameters<typeof isThreadRunWorking>[0] &
  Parameters<typeof effectiveSnoozed>[0];

export interface SeenThread {
  readonly environmentId: EnvironmentId;
  readonly working: boolean;
  readonly runId: string | null;
  readonly finished: boolean;
}

/**
 * The listed threads that stopped working since `seen`, and the next `seen`. `idle` are those to
 * save when nothing is saved ahead: the newest few, without settled and snoozed ones.
 * An environment's first rows are never returned: at launch that is every row. A finished row that
 * joins them later started and finished since, and one that leaves the list keeps its last state.
 */
export function threadsThatWentIdle(
  seen: ReadonlyMap<string, SeenThread>,
  threads: ReadonlyArray<ListedThread>,
  now: string,
): {
  readonly seen: ReadonlyMap<string, SeenThread>;
  readonly stopped: ReadonlyArray<ScopedThreadRef>;
  readonly idle: ReadonlyArray<ScopedThreadRef>;
} {
  const next = new Map(seen);
  const listed = new Set(Array.from(seen.values(), (thread) => thread.environmentId));
  const stopped: ListedThread[] = [];
  for (const thread of threads) {
    const key = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
    // A guest request leaves the run going, so its finish must still save the page.
    const working = isThreadRunWorking(thread);
    const runId = thread.latestRun?.runId ?? null;
    const finished = (thread.latestRun?.completedAt ?? null) !== null;
    const previous = seen.get(key);
    next.set(key, { environmentId: thread.environmentId, working, runId, finished });
    if (working) continue;
    // A run can start, or resume from a pause, and finish between two updates.
    const unchanged =
      previous === undefined
        ? !finished || !listed.has(thread.environmentId)
        : !previous.working && previous.runId === runId && previous.finished === finished;
    if (unchanged) continue;
    stopped.push(thread);
  }
  const finishedAt = (thread: ListedThread) => thread.latestRun?.completedAt ?? "";
  const refOf = (thread: ListedThread) => ({
    environmentId: thread.environmentId,
    threadId: thread.id,
  });
  return {
    seen: next,
    stopped: stopped.map(refOf),
    idle: stopped
      .filter(
        (thread) => thread.settledOverride !== "settled" && !effectiveSnoozed(thread, { now }),
      )
      .sort((left, right) => finishedAt(right).localeCompare(finishedAt(left)))
      .slice(0, MAX_IDLE_PAGES_PER_UPDATE)
      .map(refOf),
  };
}
