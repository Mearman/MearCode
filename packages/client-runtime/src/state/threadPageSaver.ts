import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Atom from "effect/reactivity/Atom";

import type { SavedThreadCopy } from "../platform/savedThreadCopy.ts";
import { THREAD_CACHE_MAX_JSON_LENGTH } from "../platform/threadCacheEncoding.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import * as EnvironmentThreads from "./environmentThreads.ts";
import { MAX_IDLE_PAGES, threadsThatWentIdle, type SeenThread } from "./idleThreadPages.ts";
import { lowDataAtom, syncRequestsAtom } from "./lowData.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import type { EnvironmentShellStatus } from "./shell.ts";
import { threadHasUnseenCompletion } from "./threadListLayout.ts";
import { effectiveSnoozed } from "./threadSettled.ts";

const MIB = 1024 * 1024;

/** What saving ahead may use of each machine's link, and of the device. */
export interface ThreadPageLimits {
  /** Decompressed bytes that one machine is asked for in each window, urgent pages aside. */
  readonly linkBytes: number;
  readonly linkWindowMs: number;
  /**
   * Kept free for a page that is asked for, since its size is known only once it is here. A page
   * larger than this cannot be saved anyway.
   */
  readonly pageBytes: number;
  /**
   * What failed tries for one state of a thread may use beyond a spent budget. Above what an error
   * answer takes, and far below a page.
   */
  readonly failedBytes: number;
  /** What the saved copies of all machines may take, as they are stored. */
  readonly storedBytes: number;
}

export const THREAD_PAGE_LIMITS: ThreadPageLimits = {
  linkBytes: 32 * MIB,
  linkWindowMs: 60 * 60_000,
  pageBytes: THREAD_CACHE_MAX_JSON_LENGTH,
  failedBytes: 16 * 1024,
  storedBytes: 64 * MIB,
};

const UNAVAILABLE_RETRY_MS = 30_000;
const UNAVAILABLE_TRIES = 3;

type ThreadPageAccess = Pick<
  EnvironmentThreads.EnvironmentThreads["Service"],
  "isHeld" | "saveLatestPage" | "savedCopies" | "dropSavedCopy"
>;

/** What the saver goes by, read together. */
export interface ThreadPageView {
  /** The rows a thread list can show: no archived rows and no subagents shown under a parent. */
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  /** The device's setting, false until read. Off, only a thread seen to stop working is saved. */
  readonly ahead: boolean;
  /** Machines whose list is current. */
  readonly live: ReadonlySet<EnvironmentId>;
  /** Machines that are still being asked what a waiting thread asks. That goes first. */
  readonly reading: ReadonlySet<EnvironmentId>;
  /** Keys of the threads whose copies stay, whatever they are worth. */
  readonly kept: ReadonlySet<string>;
  /** Machines that are asked for nothing now. What there is to save waits. */
  readonly paused: ReadonlySet<EnvironmentId>;
  /** How often a person asked to sync, which lets a paused machine finish what waits. */
  readonly syncs: number;
}

/** Lower tiers go first, and within one the newest. */
type Rank = readonly [tier: number, at: number];

const Tier = { Waiting: 0, Unread: 1, Recent: 2, PutAway: 3, Unlisted: 4 } as const;

const before = (left: Rank, right: Rank) => left[0] - right[0] || right[1] - left[1];

const keyOf = (thread: EnvironmentThreadShell) =>
  threadKey({ environmentId: thread.environmentId, threadId: thread.id });

const waitsForPerson = (thread: EnvironmentThreadShell) =>
  thread.waitingRequestId !== undefined ||
  thread.hasPendingApprovals ||
  thread.hasPendingUserInput ||
  thread.pendingSubagentRequest != null;

const msOf = (time: string | null | undefined) => (time == null ? 0 : Date.parse(time) || 0);

function rankOf(thread: EnvironmentThreadShell, now: string): Rank {
  const at = Math.max(msOf(thread.latestUserMessageAt), msOf(thread.latestRun?.completedAt));
  if (waitsForPerson(thread)) return [Tier.Waiting, at];
  if (thread.settledOverride === "settled" || effectiveSnoozed(thread, { now })) {
    return [Tier.PutAway, at];
  }
  return [threadHasUnseenCompletion(thread) ? Tier.Unread : Tier.Recent, at];
}

/**
 * What a row says of the thread's newest page. A running thread keeps one version through all it
 * streams, so its page is fetched once for each run and request and not with every change.
 */
const versionOf = (thread: EnvironmentThreadShell) =>
  JSON.stringify([
    thread.latestRun?.runId ?? null,
    (thread.latestRun?.completedAt ?? null) !== null,
    thread.waitingRequestIds ?? thread.waitingRequestId ?? null,
  ]);

/** Whether a saved copy holds the run and the request that the row names. */
function savedCopyIsCurrent(
  copy: Pick<SavedThreadCopy, "runs" | "asks">,
  thread: Pick<EnvironmentThreadShell, "latestRun" | "waitingRequestId">,
): boolean {
  const run = thread.latestRun;
  if (run !== null) {
    const saved = copy.runs.find(({ id }) => id === run.runId);
    if (saved === undefined || (run.completedAt !== null && !saved.finished)) return false;
  }
  return thread.waitingRequestId === undefined || copy.asks.includes(thread.waitingRequestId);
}

const isEmpty = (thread: EnvironmentThreadShell) =>
  thread.latestRun === null && thread.itemCount === 0;

/**
 * Saves the listed threads' newest pages in the order of their rank, one at a time per machine, and
 * removes copies in the opposite order once they take too much room. A thread that would be the
 * next to go is not fetched, or it would be removed and fetched in turns.
 */
export const runThreadPageSaver = Effect.fn("ThreadPageSaver.run")(function* <E, R>(
  threads: ThreadPageAccess,
  views: Stream.Stream<ThreadPageView, E, R>,
  limits: ThreadPageLimits = THREAD_PAGE_LIMITS,
) {
  const scope = yield* Effect.scope;

  let view: ThreadPageView | undefined;
  let indexed: ThreadPageView["threads"] = [];
  let rowIndex: ReadonlyMap<string, EnvironmentThreadShell> = new Map();
  /** The rows by key, built only when asked for: streaming replaces a row many times a second. */
  const rows = () => {
    if (view !== undefined && view.threads !== indexed) {
      indexed = view.threads;
      rowIndex = new Map(indexed.map((thread) => [keyOf(thread), thread]));
    }
    return rowIndex;
  };
  /** Ends every wait when the setting changes. */
  let switched = Deferred.makeUnsafe<void>();
  const pause = (until: Effect.Effect<void>) =>
    Effect.suspend(() => Effect.raceFirst(until, Deferred.await(switched)));
  /** Ends a machine's wait for its budget when one of its threads changed. */
  const nudges = new Map<EnvironmentId, Deferred.Deferred<void>>();
  let seen: ReadonlyMap<string, SeenThread> = new Map();
  const versions = new Map<string, string>();
  /** The version of each row that was dealt with, also where nothing could be saved. */
  const done = new Map<string, string>();
  /** When each thread stopped working since its page was saved, though its row may look the same. */
  const stopped = new Map<string, number>();
  /** Those that stopped while `ahead` was on and would have been saved with it off as well. */
  const justFinished = new Set<string>();
  /** The version of each thread whose page was asked for in vain, and what that used of the link. */
  const wasted = new Map<string, { readonly version: string; readonly bytes: number }>();
  /** With `ahead` off, the pages still to save. */
  const idle = new Map<EnvironmentId, ScopedThreadRef[]>();
  const copies = new Map<EnvironmentId, Map<string, SavedThreadCopy>>();
  /**
   * When each copy that was fetched here was asked for, and when the store wrote it. It is as old
   * as the request, since the thread may have stopped again while that was answered.
   */
  const fetched = new Map<string, { readonly askedAt: number; readonly writtenAt: number }>();
  const spent = new Map<EnvironmentId, { from: number; bytes: number }>();
  /** Tries that got no answer. Forgotten when the machine comes back. */
  const failures = new Map<string, number>();
  const pending = new Set<EnvironmentId>();
  const working = new Set<EnvironmentId>();
  /** Paused machines that finish what waits, since a person asked to sync. */
  const synced = new Set<EnvironmentId>();

  const listCopies = Effect.fn("ThreadPageSaver.listCopies")(function* (
    environmentId: EnvironmentId,
  ) {
    const listed = yield* threads.savedCopies(environmentId);
    copies.set(
      environmentId,
      new Map(
        listed.map((copy) => {
          const fetch = fetched.get(threadKey({ environmentId, threadId: copy.threadId }));
          const savedAt = fetch?.writtenAt === copy.savedAt ? fetch.askedAt : copy.savedAt;
          return [copy.threadId, { ...copy, savedAt }];
        }),
      ),
    );
  });

  /** Every stored copy with its thread's place in the order; undefined for one that must stay. */
  const rankedCopies = (now: string) =>
    [...copies].flatMap(([environmentId, saved]) => {
      const isListed = view?.threads.some((thread) => thread.environmentId === environmentId);
      return [...saved.values()].map((copy) => {
        const ref = { environmentId, threadId: copy.threadId };
        const key = threadKey(ref);
        const thread = rows().get(key);
        const stays =
          // Without its machine's list, nothing says what the copy is worth.
          !isListed ||
          view?.kept.has(key) === true ||
          threads.isHeld(ref) ||
          (thread !== undefined && waitsForPerson(thread));
        const rank: Rank =
          thread === undefined ? [Tier.Unlisted, copy.savedAt] : rankOf(thread, now);
        return { ref, key, bytes: copy.bytes, rank: stays ? undefined : rank };
      });
    });

  /** Returns whether the copy of `added` had to go again. */
  const makeRoom = Effect.fn("ThreadPageSaver.makeRoom")(function* (added: ScopedThreadRef) {
    let droppedAdded = false;
    const now = DateTime.formatIso(yield* DateTime.now);
    const ranked = rankedCopies(now);
    let total = ranked.reduce((sum, copy) => sum + copy.bytes, 0);
    const worstFirst = ranked
      .flatMap((copy) => (copy.rank === undefined ? [] : [{ ...copy, rank: copy.rank }]))
      .sort((left, right) => before(right.rank, left.rank));
    for (const { ref, key, bytes } of worstFirst) {
      if (total <= limits.storedBytes) break;
      const dropped = yield* threads.dropSavedCopy(ref, () => {
        const thread = rows().get(key);
        return (
          view?.ahead === true &&
          !view.kept.has(key) &&
          (thread === undefined || !waitsForPerson(thread))
        );
      });
      if (!dropped) continue;
      copies.get(ref.environmentId)?.delete(ref.threadId);
      total -= bytes;
      if (key === threadKey(added)) droppedAdded = true;
    }
    return droppedAdded;
  });

  /**
   * Whether a spent budget does not hold the thread up: it waits for the person, or has just
   * finished. Once failed tries have used `failedBytes` it is held up like the rest, or a page that
   * keeps failing would have no limit.
   */
  const isUrgent = (key: string, [tier]: Rank) => {
    if (tier !== Tier.Waiting && (tier === Tier.PutAway || !justFinished.has(key))) return false;
    const tries = wasted.get(key);
    return (
      tries === undefined || tries.version !== versions.get(key) || tries.bytes < limits.failedBytes
    );
  };

  /** The next thread to fetch. */
  const nextAhead = (
    environmentId: EnvironmentId,
    held: ReadonlyMap<string, string>,
    now: string,
    urgentOnly: boolean,
  ): EnvironmentThreadShell | undefined => {
    const saved = copies.get(environmentId);
    const [next] = [...rows()]
      .filter(([key, thread]) => {
        if (thread.environmentId !== environmentId || isEmpty(thread)) return false;
        if (held.get(key) === versions.get(key)) return false;
        if (threads.isHeld({ environmentId, threadId: thread.id })) return false;
        const copy = saved?.get(thread.id);
        const isCurrent = copy !== undefined && savedCopyIsCurrent(copy, thread);
        const stoppedAt = stopped.get(key);
        // Its reader may have saved it since.
        if (stoppedAt !== undefined) return !isCurrent || copy.savedAt < stoppedAt;
        return done.get(key) !== versions.get(key) && !isCurrent;
      })
      .map(([key, thread]) => ({ key, thread, rank: rankOf(thread, now) }))
      .filter(({ key, rank }) => !urgentOnly || isUrgent(key, rank))
      .sort((left, right) => before(left.rank, right.rank));
    if (next === undefined) return undefined;
    const ranked = rankedCopies(now);
    const own = ranked.find(({ key }) => key === next.key);
    const typical = ranked.reduce((sum, { bytes }) => sum + bytes, 0) / Math.max(1, ranked.length);
    const kept = ranked.reduce(
      (sum, copy) =>
        copy.key !== next.key && (copy.rank === undefined || before(copy.rank, next.rank) <= 0)
          ? sum + copy.bytes
          : sum,
      0,
    );
    // The rest rank lower still, so none of them has room either.
    return kept + (own?.bytes ?? typical) <= limits.storedBytes ? next.thread : undefined;
  };

  /** The time until the machine may be asked for another page; 0 when it may be now. */
  const budgetWait = (environmentId: EnvironmentId, nowMs: number) => {
    const window = spent.get(environmentId);
    if (window === undefined || nowMs - window.from >= limits.linkWindowMs) {
      spent.set(environmentId, { from: nowMs, bytes: 0 });
      return 0;
    }
    return window.bytes + limits.pageBytes <= limits.linkBytes
      ? 0
      : window.from + limits.linkWindowMs - nowMs;
  };

  const isPaused = (environmentId: EnvironmentId) =>
    view?.paused.has(environmentId) === true && !synced.has(environmentId);

  const hasWork = (environmentId: EnvironmentId) =>
    view?.ahead === true ? pending.has(environmentId) : (idle.get(environmentId)?.length ?? 0) > 0;

  const mayStart = (environmentId: EnvironmentId) =>
    hasWork(environmentId) &&
    !isPaused(environmentId) &&
    (view?.ahead !== true || (view.live.has(environmentId) && !view.reading.has(environmentId)));

  /** With `ahead` off: the pages of threads seen to stop working, and nothing else. */
  const saveIdle = Effect.fn("ThreadPageSaver.saveIdle")(function* (environmentId: EnvironmentId) {
    while (view?.ahead !== true && !isPaused(environmentId)) {
      const ref = idle.get(environmentId)?.shift();
      if (ref === undefined) return;
      stopped.delete(threadKey(ref));
      yield* threads.saveLatestPage(ref);
    }
  });

  const saveAhead = Effect.fn("ThreadPageSaver.saveAhead")(function* (
    environmentId: EnvironmentId,
  ) {
    yield* listCopies(environmentId);
    const machines = new Set(view?.threads.map((thread) => thread.environmentId));
    // The copies of a machine that was removed are gone, and no longer take any room.
    for (const other of copies.keys()) if (!machines.has(other)) copies.delete(other);
    yield* Effect.forEach(
      machines,
      (other) => (copies.has(other) ? Effect.void : listCopies(other)),
      { discard: true },
    );
    /** The version of each thread that someone turned out to have open. */
    const held = new Map<string, string>();
    while (view?.ahead === true && mayStart(environmentId)) {
      const nowMs = yield* Clock.currentTimeMillis;
      const now = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
      const wait = budgetWait(environmentId, nowMs);
      const thread = nextAhead(environmentId, held, now, wait > 0);
      if (thread === undefined) {
        if (wait === 0 || nextAhead(environmentId, held, now, false) === undefined) {
          pending.delete(environmentId);
          break;
        }
        const nudge = Deferred.makeUnsafe<void>();
        nudges.set(environmentId, nudge);
        yield* pause(Deferred.await(nudge).pipe(Effect.timeoutOption(wait), Effect.asVoid));
        // Readers have left, and saved pages of their own, meanwhile.
        held.clear();
        yield* listCopies(environmentId);
        continue;
      }
      const ref = { environmentId, threadId: thread.id };
      const key = threadKey(ref);
      const version = versionOf(thread);
      const stoppedAt = stopped.get(key);
      stopped.delete(key);
      const hadJustFinished = justFinished.delete(key);
      const fetchLater = () => {
        if (stoppedAt !== undefined && !stopped.has(key)) stopped.set(key, stoppedAt);
        // A run that began meanwhile is not the one that finished.
        const isSame = versions.get(key) === version;
        if (hadJustFinished && isSame && view?.ahead === true) justFinished.add(key);
      };
      const window = spent.get(environmentId);
      let unfinished = 0;
      let received = 0;
      const result = yield* threads
        .saveLatestPage(ref, {
          ahead: true,
          onResponse: () => {
            unfinished += 1;
          },
          onBytes: (bytes) => {
            unfinished -= 1;
            received += bytes;
            if (window !== undefined) window.bytes += bytes;
          },
        })
        .pipe(
          Effect.catchDefect((defect) =>
            Effect.logWarning("Could not save a thread ahead.", defect).pipe(
              Effect.as({ _tag: "unavailable" } as const),
            ),
          ),
        );
      if (result._tag === "held" || result._tag === "unavailable") {
        // A page that broke off used the link, and nothing says how much of it.
        const lost = unfinished * limits.pageBytes;
        if (window !== undefined) window.bytes += lost;
        const earlier = wasted.get(key);
        const bytes = received + lost + (earlier?.version === version ? earlier.bytes : 0);
        if (bytes > 0) wasted.set(key, { version, bytes });
      }
      if (result._tag === "held") {
        held.set(key, version);
        fetchLater();
        continue;
      }
      if (result._tag === "unavailable") {
        const failed = (failures.get(key) ?? 0) + 1;
        failures.set(key, failed);
        if (failed >= UNAVAILABLE_TRIES) done.set(key, version);
        else fetchLater();
        yield* pause(Effect.sleep(UNAVAILABLE_RETRY_MS));
        continue;
      }
      failures.delete(key);
      wasted.delete(key);
      done.set(key, version);
      // Switched off meanwhile, nothing makes room any more.
      if (view?.ahead !== true) break;
      if (result._tag === "saved") {
        fetched.set(key, { askedAt: nowMs, writtenAt: result.copy.savedAt });
        copies.get(environmentId)?.set(thread.id, { ...result.copy, savedAt: nowMs });
        // It was larger than most. What comes after it is worth less and would go as well.
        if (yield* makeRoom(ref)) {
          pending.delete(environmentId);
          break;
        }
      }
    }
  });

  const start = (environmentId: EnvironmentId): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (working.has(environmentId) || !mayStart(environmentId)) return Effect.void;
      working.add(environmentId);
      return (view?.ahead === true ? saveAhead : saveIdle)(environmentId).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Stopped saving a machine's threads ahead.", cause).pipe(
            Effect.andThen(Effect.sync(() => pending.delete(environmentId))),
          ),
        ),
        Effect.ensuring(Effect.sync(() => working.delete(environmentId))),
        // What changed as it ended found it still working.
        Effect.andThen(
          Effect.suspend(() => {
            if (!hasWork(environmentId)) synced.delete(environmentId);
            return start(environmentId);
          }),
        ),
        Effect.forkIn(scope),
        Effect.asVoid,
      );
    });

  yield* Stream.runForEach(views, (next) =>
    Effect.gen(function* () {
      const previous = view;
      view = next;
      const changedMachines = new Set<EnvironmentId>();
      if (next.threads !== previous?.threads) {
        // Streaming changes one row at a time, and one that kept its object was looked at before.
        const changed = next.threads.filter((thread, index) => thread !== previous?.threads[index]);
        const nowMs = yield* Clock.currentTimeMillis;
        const now = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
        const went = threadsThatWentIdle(seen, changed, now);
        seen = went.seen;
        // Whatever finished before has moved on.
        for (const thread of changed) {
          if (versions.get(keyOf(thread)) !== versionOf(thread)) justFinished.delete(keyOf(thread));
        }
        // Those that finish while their machine is paused add up, so they keep to the budget.
        for (const ref of next.ahead ? went.idle : []) {
          if (!next.paused.has(ref.environmentId)) justFinished.add(threadKey(ref));
        }
        for (const ref of went.stopped) {
          stopped.set(threadKey(ref), nowMs);
          pending.add(ref.environmentId);
          changedMachines.add(ref.environmentId);
        }
        if (!next.ahead) {
          for (const ref of went.idle) {
            const queued = idle.get(ref.environmentId) ?? [];
            idle.set(
              ref.environmentId,
              next.paused.has(ref.environmentId)
                ? [...queued.filter(({ threadId }) => threadId !== ref.threadId), ref].slice(
                    -MAX_IDLE_PAGES,
                  )
                : [...queued, ref],
            );
          }
        }
        for (const thread of changed) {
          const key = keyOf(thread);
          const version = versionOf(thread);
          if (versions.get(key) === version) continue;
          versions.set(key, version);
          failures.delete(key);
          pending.add(thread.environmentId);
          changedMachines.add(thread.environmentId);
        }
      }
      if (next.ahead) idle.clear();
      else justFinished.clear();
      if (previous !== undefined && next.ahead !== previous.ahead) {
        const waits = switched;
        switched = Deferred.makeUnsafe<void>();
        yield* Deferred.succeed(waits, undefined);
      }
      if (previous !== undefined && next.syncs !== previous.syncs) {
        for (const environmentId of next.paused) synced.add(environmentId);
      }
      for (const environmentId of new Set(next.threads.map((thread) => thread.environmentId))) {
        const joined = next.live.has(environmentId) && previous?.live.has(environmentId) !== true;
        if (joined) {
          for (const key of failures.keys()) {
            if (parseThreadKey(key).environmentId !== environmentId) continue;
            failures.delete(key);
            done.delete(key);
          }
        }
        if (joined || (next.ahead && previous?.ahead !== true)) {
          pending.add(environmentId);
        }
        const nudge = nudges.get(environmentId);
        if (nudge !== undefined && (joined || changedMachines.has(environmentId))) {
          nudges.delete(environmentId);
          yield* Deferred.succeed(nudge, undefined);
        }
        if (!next.paused.has(environmentId) || !hasWork(environmentId)) {
          synced.delete(environmentId);
        }
        yield* start(environmentId);
      }
    }),
  );
});

const sameSet = <A>(left: ReadonlySet<A>, right: ReadonlySet<A>) =>
  left.size === right.size && [...left].every((value) => right.has(value));

/** An atom that runs the saver while it is mounted. */
export function createThreadPageSaverAtom<R, E>(input: {
  readonly runtime: Atom.AtomRuntime<EnvironmentThreads.EnvironmentThreads | R, E>;
  readonly threadsAtom: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  readonly aheadAtom: Atom.Atom<boolean>;
  readonly shellStatusAtom: (environmentId: EnvironmentId) => Atom.Atom<EnvironmentShellStatus>;
  readonly requestLoadingAtom: (ref: ScopedThreadRef) => Atom.Atom<boolean>;
  /** Keys of the threads with something on the device that was not delivered. */
  readonly unsentThreadsAtom: Atom.Atom<ReadonlySet<string>>;
  /** Every thread, for those that wait for the person without a row of their own in a list. */
  readonly allThreadsAtom: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  readonly limits?: ThreadPageLimits;
}) {
  const environmentIdsAtom = Atom.make(
    (get): ReadonlySet<EnvironmentId> =>
      new Set(get(input.threadsAtom).map((thread) => thread.environmentId)),
  ).pipe(Atom.withEquality<ReadonlySet<EnvironmentId>>(sameSet));
  const liveAtom = Atom.make(
    (get): ReadonlySet<EnvironmentId> =>
      new Set(
        [...get(environmentIdsAtom)].filter(
          (environmentId) => get(input.shellStatusAtom(environmentId)) === "live",
        ),
      ),
  ).pipe(Atom.withEquality<ReadonlySet<EnvironmentId>>(sameSet));
  const readingAtom = Atom.make(
    (get): ReadonlySet<EnvironmentId> =>
      new Set(
        get(input.threadsAtom).flatMap((thread) =>
          thread.waitingRequestKey !== undefined &&
          get(
            input.requestLoadingAtom({
              environmentId: thread.environmentId,
              threadId: thread.id,
            }),
          )
            ? [thread.environmentId]
            : [],
        ),
      ),
  ).pipe(Atom.withEquality<ReadonlySet<EnvironmentId>>(sameSet));
  const keptAtom = Atom.make(
    (get): ReadonlySet<string> =>
      new Set([
        ...get(input.unsentThreadsAtom),
        ...get(input.allThreadsAtom).filter(waitsForPerson).map(keyOf),
      ]),
  ).pipe(Atom.withEquality<ReadonlySet<string>>(sameSet));
  const pausedAtom = Atom.make(
    (get): ReadonlySet<EnvironmentId> =>
      new Set(
        [...get(environmentIdsAtom)].filter((environmentId) => get(lowDataAtom(environmentId))),
      ),
  ).pipe(Atom.withEquality<ReadonlySet<EnvironmentId>>(sameSet));
  const viewAtom = Atom.make((get): ThreadPageView => ({
    threads: get(input.threadsAtom),
    ahead: get(input.aheadAtom),
    live: get(liveAtom),
    reading: get(readingAtom),
    kept: get(keptAtom),
    paused: get(pausedAtom),
    syncs: get(syncRequestsAtom),
  }));
  return input.runtime
    .atom((get) =>
      Effect.flatMap(EnvironmentThreads.EnvironmentThreads, (threads) =>
        runThreadPageSaver(threads, get.stream(viewAtom), input.limits),
      ),
    )
    .pipe(Atom.withLabel("environment-thread-page-saver"));
}
