import { EnvironmentId, RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import type { SavedThreadCopy } from "../platform/savedThreadCopy.ts";
import { threadKey } from "./entities.ts";
import { presentThreadShell, type EnvironmentThreadShell } from "./models.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import {
  runThreadPageSaver,
  THREAD_PAGE_LIMITS,
  type ThreadPageLimits,
  type ThreadPageView,
} from "./threadPageSaver.ts";

const machineA = EnvironmentId.make("machine-a");
const machineB = EnvironmentId.make("machine-b");
const at = (minute: number) =>
  DateTime.makeUnsafe(Date.UTC(2026, 5, 20, 1 + Math.floor(minute / 60), minute % 60));

interface RowOptions {
  readonly machine?: EnvironmentId;
  readonly running?: boolean;
  readonly unread?: boolean;
  readonly asks?: RuntimeRequestId;
  readonly change?: Partial<OrchestrationV2ThreadShell>;
}

/** A listed row whose newest message is from `minute`. */
const row = (id: string, minute: number, options: RowOptions = {}): EnvironmentThreadShell => {
  const active = options.running === true || options.asks !== undefined;
  const runId = RunId.make(`run-${id}`);
  return presentThreadShell(options.machine ?? machineA, {
    ...v2ThreadShell,
    id: ThreadId.make(id),
    status: active ? "running" : "completed",
    latestRunId: runId,
    activeRunId: active ? runId : null,
    activityRunStatus: active ? "running" : null,
    latestRunCompletedAt: active ? null : at(minute),
    latestUserMessageAt: at(minute),
    itemCount: 1,
    lastVisitedAt: options.unread === true ? at(0) : at(600),
    pendingRuntimeRequest:
      options.asks === undefined
        ? null
        : { id: options.asks, kind: "command", createdAt: at(minute) },
    ...options.change,
  });
};

const settled = { change: { settledOverride: "settled" } } as const;
const PAGE_BYTES = 100;

/** Machines and a store that answer at once; `asked` is each page that was fetched, in order. */
const makeSaver = Effect.fn("makeSaver")(function* (options: {
  readonly limits?: Partial<ThreadPageLimits>;
  readonly stored?: ReadonlyArray<ScopedThreadRef & Partial<SavedThreadCopy>>;
  readonly open?: ReadonlyArray<ScopedThreadRef>;
  /** Threads whose page cannot be had, and those whose page breaks off once it has begun. */
  readonly unavailable?: ReadonlySet<string>;
  readonly cutShort?: ReadonlySet<string>;
  /** Threads whose page arrives whole and is then lost, as when the store refuses it. */
  readonly lostOnArrival?: ReadonlySet<string>;
  /** Threads whose request ends in a defect. */
  readonly broken?: ReadonlySet<string>;
  /** Threads that someone opens while their page is on its way. */
  readonly openedMeanwhile?: ReadonlySet<string>;
  /** Pages arrive once this is done. */
  readonly arrival?: Deferred.Deferred<void>;
  /** The store takes until then to remove a copy. */
  readonly removal?: Deferred.Deferred<void>;
  /** Pages of another size than `PAGE_BYTES`. */
  readonly bytes?: Readonly<Record<string, number>>;
}) {
  let views = yield* Queue.unbounded<ThreadPageView>();
  const asked: Array<string> = [];
  const dropped: Array<string> = [];
  const storeReads: Array<string> = [];
  /** Pages asked for as saving ahead does, with more time and also of a thread at work. */
  const aheadRequests: Array<string> = [];
  const rows = new Map<string, EnvironmentThreadShell>();
  const open = new Set(options.open?.map(threadKey));
  const closed = new Set<string>();
  const store = new Map(
    options.stored?.map(({ environmentId, threadId, ...note }) => [
      threadKey({ environmentId, threadId }),
      {
        environmentId,
        copy: { threadId, bytes: PAGE_BYTES, savedAt: 0, runs: [], asks: [], ...note },
      },
    ]),
  );
  const threads: Parameters<typeof runThreadPageSaver>[0] = {
    saveLatestPage: (ref, saveOptions) =>
      Effect.gen(function* () {
        // The answer comes after a turn, as over a link.
        yield* Effect.yieldNow;
        const key = threadKey(ref);
        if (open.has(key)) return { _tag: "held" } as const;
        const thread = rows.get(key);
        asked.push(ref.threadId);
        if (saveOptions !== undefined) aheadRequests.push(ref.threadId);
        if (options.broken?.has(ref.threadId)) return yield* Effect.die("broken");
        if (options.arrival !== undefined) yield* Deferred.await(options.arrival);
        if (options.openedMeanwhile?.has(ref.threadId) && !closed.has(key)) {
          open.add(key);
          return { _tag: "held" } as const;
        }
        if (options.cutShort?.has(ref.threadId)) {
          saveOptions?.onResponse?.();
          return { _tag: "unavailable" } as const;
        }
        if (thread === undefined || options.unavailable?.has(ref.threadId)) {
          return { _tag: "unavailable" } as const;
        }
        const bytes = options.bytes?.[ref.threadId] ?? PAGE_BYTES;
        saveOptions?.onResponse?.();
        saveOptions?.onBytes?.(bytes);
        if (options.lostOnArrival?.has(ref.threadId)) return { _tag: "unavailable" } as const;
        const run = thread.latestRun;
        if (run?.completedAt === null && saveOptions?.ahead !== true) {
          return { _tag: "unchanged" } as const;
        }
        const copy = {
          threadId: ref.threadId,
          bytes,
          savedAt: yield* Clock.currentTimeMillis,
          runs: run === null ? [] : [{ id: run.runId, finished: run.completedAt !== null }],
          asks: thread.waitingRequestId === undefined ? [] : [thread.waitingRequestId],
        };
        store.set(key, { environmentId: ref.environmentId, copy });
        return { _tag: "saved", copy } as const;
      }),
    savedCopies: (environmentId) =>
      Effect.sync(() => {
        storeReads.push(environmentId);
        return [...store.values()].flatMap((entry) =>
          entry.environmentId === environmentId ? [entry.copy] : [],
        );
      }),
    isHeld: (ref) => open.has(threadKey(ref)),
    dropSavedCopy: (ref, wanted) =>
      Effect.gen(function* () {
        if (options.removal !== undefined) yield* Deferred.await(options.removal);
        const key = threadKey(ref);
        if (open.has(key) || !wanted()) return false;
        dropped.push(ref.threadId);
        return store.delete(key);
      }),
  };
  const run = () =>
    runThreadPageSaver(threads, Stream.fromQueue(views), {
      ...THREAD_PAGE_LIMITS,
      failedBytes: PAGE_BYTES / 2,
      ...options.limits,
    }).pipe(
      // Its workers end with it.
      Effect.scoped,
      Effect.forkScoped,
    );
  let running = yield* run();
  return {
    dropped,
    /** Closes a thread for good, which its reader saved as it stands. */
    closeSaved: Effect.fn("closeSaved")(function* (thread: EnvironmentThreadShell) {
      const { environmentId, id: threadId, latestRun } = thread;
      const key = threadKey({ environmentId, threadId });
      open.delete(key);
      closed.add(key);
      const runs = latestRun === null ? [] : [{ id: latestRun.runId, finished: true }];
      const savedAt = yield* Clock.currentTimeMillis;
      store.set(key, {
        environmentId,
        copy: { threadId, bytes: PAGE_BYTES, savedAt, runs, asks: [] },
      });
    }),
    /** Closes a thread for good. */
    close: (ref: ScopedThreadRef) => {
      open.delete(threadKey(ref));
      closed.add(threadKey(ref));
    },
    storeReads,
    aheadRequests,
    stored: () => [...store.values()].map(({ copy }) => copy.threadId),
    /** Starts another run over the same store, as opening the app again does. */
    restart: Effect.fn("restart")(function* () {
      yield* Fiber.interrupt(running);
      views = yield* Queue.unbounded<ThreadPageView>();
      running = yield* run();
    }),
    /** Shows the list and lets the saver finish what it can do now; returns what it fetched. */
    show: Effect.fn("show")(function* (
      listed: ReadonlyArray<EnvironmentThreadShell>,
      change: Partial<ThreadPageView> = {},
    ) {
      for (const thread of listed) {
        rows.set(threadKey({ environmentId: thread.environmentId, threadId: thread.id }), thread);
      }
      asked.length = 0;
      const view: ThreadPageView = {
        threads: listed,
        ahead: true,
        live: new Set(listed.map((thread) => thread.environmentId)),
        reading: new Set(),
        kept: new Set(),
        paused: new Set(),
        syncs: 0,
        ...change,
      };
      // The test clock waits for all that follows from a timer it lets go off.
      yield* Effect.sleep(1).pipe(
        Effect.andThen(Queue.offer(views, view)),
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* TestClock.adjust(1);
      return [...asked];
    }),
    later: Effect.fn("later")(function* (ms: number) {
      asked.length = 0;
      yield* TestClock.adjust(ms);
      return [...asked];
    }),
  };
});

const many = (count: number, make: (index: number) => EnvironmentThreadShell) =>
  Array.from({ length: count }, (_, index) => make(index));

describe("runThreadPageSaver", () => {
  it.effect("saves threads that wait first and those put away last, each newest first", () =>
    Effect.gen(function* () {
      const saver = yield* makeSaver({});
      const asks = RuntimeRequestId.make("request");
      const listed = [
        row("settled", 50, settled),
        row("recent-old", 10),
        row("snoozed", 55, { change: { snoozedUntil: at(60 * 24 * 365), snoozedAt: at(56) } }),
        row("unread-old", 5, { unread: true }),
        row("running", 20, { running: true }),
        row("waiting", 1, { asks }),
        row("unread-new", 6, { unread: true }),
        row("empty", 59, { change: { latestRunId: null, status: "idle", itemCount: 0 } }),
      ];
      expect(yield* saver.show(listed)).toEqual([
        "waiting",
        "unread-new",
        "unread-old",
        "running",
        "recent-old",
        "snoozed",
        "settled",
      ]);

      // A running thread streams, and its page is fetched again only once it asks or ends.
      const streamed = row("running", 20, { running: true, change: { itemCount: 9 } });
      expect(yield* saver.show([streamed])).toEqual([]);
      expect(yield* saver.show([row("running", 21, { asks })])).toEqual(["running"]);
      expect(yield* saver.show([row("running", 22)])).toEqual(["running"]);

      yield* saver.restart();
      expect(yield* saver.show([...listed.slice(0, 4), row("running", 22)])).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("saves every thread that stops at once, on each machine by itself", () =>
    Effect.gen(function* () {
      const saver = yield* makeSaver({});
      const rows = (running: boolean) => [
        ...many(20, (index) => row(`a${index}`, index, { running })),
        row("a-settled", 90, { running, ...settled }),
        ...many(3, (index) => row(`b${index}`, index, { running, machine: machineB })),
      ];
      yield* saver.show(rows(true));
      const stopped = yield* saver.show(rows(false));
      expect(stopped.filter((id) => id.startsWith("a"))).toEqual([
        ...many(20, (index) => row(`a${19 - index}`, 0)).map(({ id }) => id),
        "a-settled",
      ]);
      expect(stopped.filter((id) => id.startsWith("b"))).toEqual(["b2", "b1", "b0"]);
    }).pipe(Effect.scoped),
  );

  it.effect("starts a page only while the link's budget has room for the largest one", () =>
    Effect.gen(function* () {
      const saver = yield* makeSaver({
        limits: { linkBytes: 5 * PAGE_BYTES, pageBytes: 2 * PAGE_BYTES, linkWindowMs: 60_000 },
      });
      const listed = [
        ...many(6, (index) => row(`a${index}`, index)),
        row("b", 1, { machine: machineB }),
      ];
      expect((yield* saver.show(listed)).toSorted()).toEqual(["a2", "a3", "a4", "a5", "b"]);
      expect(yield* saver.later(59_999)).toEqual([]);
      expect(yield* saver.later(1)).toEqual(["a1", "a0"]);
    }).pipe(Effect.scoped),
  );

  it.effect("counts a page that breaks off as the largest one, and no page that never began", () =>
    Effect.gen(function* () {
      const limits = { linkBytes: 5 * PAGE_BYTES, pageBytes: 2 * PAGE_BYTES };
      const listed = [row("lost", 2), row("next", 1)];
      const cut = yield* makeSaver({ limits, cutShort: new Set(["lost"]) });
      expect(yield* cut.show(listed)).toEqual(["lost"]);
      expect(yield* cut.later(30 * 60_000)).toEqual(["lost"]);

      const refused = yield* makeSaver({ limits, unavailable: new Set(["lost"]) });
      expect(yield* refused.show(listed)).toEqual(["lost"]);
      expect(yield* refused.later(30 * 60_000)).toEqual(["lost", "lost", "next"]);
    }).pipe(Effect.scoped),
  );

  it.effect("a paused machine is asked for nothing, and goes on in order within its budget", () =>
    Effect.gen(function* () {
      const saver = yield* makeSaver({
        limits: { linkBytes: 3 * PAGE_BYTES, pageBytes: PAGE_BYTES, linkWindowMs: 60_000 },
      });
      const asks = RuntimeRequestId.make("request");
      const paused = { paused: new Set([machineA]) };
      const rows = (running: boolean) => [
        ...many(4, (index) => row(`stops${index}`, 10 + index, { running })),
        row("old", 1),
        row("b", 1, { machine: machineB }),
      ];
      expect(yield* saver.show(rows(true), paused)).toEqual(["b"]);
      const listed = [...rows(false), row("waits", 2, { asks })];
      expect(yield* saver.show(listed, paused)).toEqual([]);
      expect(yield* saver.later(60 * 60_000)).toEqual([]);

      expect(yield* saver.show(listed)).toEqual(["waits", "stops3", "stops2"]);
      expect(yield* saver.later(60_000)).toEqual(["stops1", "stops0", "old"]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "with saving ahead off, a paused machine keeps the newest few that stop for later",
    () =>
      Effect.gen(function* () {
        const saver = yield* makeSaver({});
        const paused = { ahead: false, paused: new Set([machineA]) };
        const rows = (running: number) =>
          many(12, (index) => row(`a${index}`, index, { running: index >= running }));
        yield* saver.show(rows(0), paused);
        // They stop one after the other, so no update holds more than one.
        for (let stopped = 1; stopped <= 12; stopped += 1) {
          expect(yield* saver.show(rows(stopped), paused)).toEqual([]);
        }
        expect(yield* saver.show(rows(12), { ahead: false })).toEqual(
          many(8, (index) => row(`a${index + 4}`, 0)).map(({ id }) => id),
        );
      }).pipe(Effect.scoped),
  );

  it.effect("asking to sync lets a paused machine finish what waited, and no more", () =>
    Effect.gen(function* () {
      const saver = yield* makeSaver({});
      const paused = { paused: new Set([machineA]) };
      const listed = [row("new", 2), row("old", 1)];
      expect(yield* saver.show(listed, paused)).toEqual([]);
      expect(yield* saver.show(listed, { ...paused, syncs: 1 })).toEqual(["new", "old"]);
      const later = [row("later", 3), ...listed];
      expect(yield* saver.show(later, { ...paused, syncs: 1 })).toEqual([]);
      expect(yield* saver.show(later, { ...paused, syncs: 2 })).toEqual(["later"]);
    }).pipe(Effect.scoped),
  );

  it.effect("a spent budget holds up neither a thread that just finished nor one that waits", () =>
    Effect.gen(function* () {
      const saver = yield* makeSaver({
        limits: { linkBytes: 2 * PAGE_BYTES, pageBytes: PAGE_BYTES },
      });
      const old = many(4, (index) => row(`old${index}`, index));
      const busy = (running: boolean) => [
        row("finishes", 20, { running }),
        row("put-away", 21, { running, ...settled }),
      ];
      yield* saver.show([...busy(true), ...old]);
      expect(yield* saver.show([...busy(false), ...old])).toEqual(["finishes"]);
      const asks = RuntimeRequestId.make("request");
      // Neither does one that starts to wait.
      expect(yield* saver.show([row("waits", 1, { asks }), ...busy(false), ...old])).toEqual([
        "waits",
      ]);
      expect(yield* saver.later(60 * 60_000)).toEqual(["old2", "old1"]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "saves a thread that finishes after someone had it open while its page was fetched",
    () =>
      Effect.gen(function* () {
        const saver = yield* makeSaver({
          limits: { linkBytes: 2 * PAGE_BYTES, pageBytes: PAGE_BYTES },
          openedMeanwhile: new Set(["opened"]),
        });
        const old = many(3, (index) => row(`old${index}`, index));
        expect(yield* saver.show([row("opened", 20, { running: true }), ...old])).toEqual([
          "opened",
          "old2",
          "old1",
        ]);
        saver.close({ environmentId: machineA, threadId: ThreadId.make("opened") });
        expect(yield* saver.show([row("opened", 21), ...old])).toEqual(["opened"]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "asks again for a thread that waits once its machine is back, on a spent budget too",
    () =>
      Effect.gen(function* () {
        const saver = yield* makeSaver({
          limits: { linkBytes: 2 * PAGE_BYTES, pageBytes: PAGE_BYTES },
          unavailable: new Set(["waits"]),
        });
        const listed = [
          row("waits", 1, { asks: RuntimeRequestId.make("request") }),
          ...many(3, (index) => row(`old${index}`, index)),
        ];
        expect(yield* saver.show(listed)).toEqual(["waits"]);
        expect(yield* saver.later(2 * 60_000)).toEqual(["waits", "waits", "old2", "old1"]);
        expect(yield* saver.show(listed, { live: new Set() })).toEqual([]);
        expect(yield* saver.show(listed)).toEqual(["waits"]);
      }).pipe(Effect.scoped),
  );

  it.effect("a page that keeps breaking off goes past the budget once for each request", () =>
    Effect.gen(function* () {
      const saver = yield* makeSaver({
        limits: { linkBytes: 2 * PAGE_BYTES, pageBytes: PAGE_BYTES },
        cutShort: new Set(["waits"]),
      });
      const listed = (request: string) => [
        row("waits", 1, { asks: RuntimeRequestId.make(request) }),
        ...many(3, (index) => row(`old${index}`, index)),
      ];
      const first = listed("first");
      expect(yield* saver.show(first)).toEqual(["waits"]);
      expect(yield* saver.later(5 * 60_000)).toEqual(["waits"]);
      for (let reconnect = 0; reconnect < 3; reconnect += 1) {
        expect(yield* saver.show(first, { live: new Set() })).toEqual([]);
        expect(yield* saver.show(first)).toEqual([]);
        expect(yield* saver.later(60_000)).toEqual([]);
      }
      const second = listed("second");
      expect(yield* saver.show(second)).toEqual(["waits"]);
      expect(yield* saver.later(5 * 60_000)).toEqual([]);
      yield* saver.show(second, { live: new Set() });
      expect(yield* saver.show(second)).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("a page that arrives whole and is then lost goes past the budget once as well", () =>
    Effect.gen(function* () {
      const limits = {
        linkBytes: 2 * PAGE_BYTES,
        pageBytes: PAGE_BYTES,
      };
      const listed = [
        row("waits", 1, { asks: RuntimeRequestId.make("request") }),
        ...many(3, (index) => row(`old${index}`, index)),
      ];
      const lost = yield* makeSaver({ limits, lostOnArrival: new Set(["waits"]) });
      expect(yield* lost.show(listed)).toEqual(["waits"]);
      expect(yield* lost.later(5 * 60_000)).toEqual(["waits"]);
      for (let reconnect = 0; reconnect < 3; reconnect += 1) {
        yield* lost.show(listed, { live: new Set() });
        expect(yield* lost.show(listed)).toEqual([]);
        expect(yield* lost.later(60_000)).toEqual([]);
      }

      // A short answer, such as an error, does not use it up until there were many.
      const refused = yield* makeSaver({
        limits,
        lostOnArrival: new Set(["waits"]),
        bytes: { waits: PAGE_BYTES / 10 },
      });
      yield* refused.show(listed);
      expect(yield* refused.later(5 * 60_000)).toEqual(["waits", "waits", "old2"]);
      yield* refused.show(listed, { live: new Set() });
      expect(yield* refused.show(listed)).toEqual(["waits"]);
      expect(yield* refused.later(5 * 60_000)).toEqual(["waits"]);
      yield* refused.show(listed, { live: new Set() });
      expect(yield* refused.show(listed)).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("a spent budget is passed by no more threads than are saved with the switch off", () =>
    Effect.gen(function* () {
      const saver = yield* makeSaver({
        limits: { linkBytes: 2 * PAGE_BYTES, pageBytes: PAGE_BYTES },
      });
      const rows = (running: boolean) => many(12, (index) => row(`a${index}`, index, { running }));
      expect(yield* saver.show(rows(true))).toHaveLength(2);
      expect(yield* saver.show(rows(false))).toEqual(
        many(8, (index) => row(`a${11 - index}`, 0)).map(({ id }) => id),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("does not fetch again what a reader saved after the thread finished", () =>
    Effect.gen(function* () {
      const openedMeanwhile = new Set<string>();
      const saver = yield* makeSaver({ openedMeanwhile });
      expect(yield* saver.show([row("opened", 1, { running: true })])).toEqual(["opened"]);
      openedMeanwhile.add("opened");
      const finished = row("opened", 2);
      expect(yield* saver.show([finished])).toEqual(["opened"]);
      yield* saver.closeSaved(finished);
      expect(yield* saver.show([finished, row("other", 1)])).toEqual(["other"]);
    }).pipe(Effect.scoped),
  );

  it.effect("fetches a thread again that stopped a second time while its page was on its way", () =>
    Effect.gen(function* () {
      const arrival = yield* Deferred.make<void>();
      const saver = yield* makeSaver({
        limits: { linkBytes: PAGE_BYTES, pageBytes: PAGE_BYTES },
        arrival,
      });
      // Work in the background ends without a new run, so the row says nothing of a newer page.
      const runId = RunId.make("run-background");
      const working = { activeRunId: runId, activityRunStatus: "running" } as const;
      const listed = (change: Partial<OrchestrationV2ThreadShell>) => [
        row("background", 1, { change: { ...settled.change, ...change } }),
      ];
      expect(yield* saver.show(listed(working))).toEqual(["background"]);
      yield* saver.later(10);
      expect(yield* saver.show(listed({}))).toEqual([]);
      yield* saver.later(10);
      yield* Effect.sleep(1).pipe(
        Effect.andThen(Deferred.succeed(arrival, undefined)),
        Effect.forkScoped({ startImmediately: true }),
      );
      expect(yield* saver.later(1)).toEqual([]);
      expect(yield* saver.later(60 * 60_000)).toEqual(["background"]);
    }).pipe(Effect.scoped),
  );

  it.effect("a new run does not pass a spent budget in place of the one that finished", () =>
    Effect.gen(function* () {
      const arrival = yield* Deferred.make<void>();
      const lostOnArrival = new Set<string>();
      const options: { arrival?: Deferred.Deferred<void> } = {};
      const saver = yield* makeSaver(
        Object.assign(options, {
          limits: { linkBytes: 2 * PAGE_BYTES, pageBytes: PAGE_BYTES },
          lostOnArrival,
        }),
      );
      const old = many(3, (index) => row(`old${index}`, index));
      expect(yield* saver.show([row("busy", 20, { running: true }), ...old])).toEqual([
        "busy",
        "old2",
      ]);
      options.arrival = arrival;
      lostOnArrival.add("busy");
      expect(yield* saver.show([row("busy", 21), ...old])).toEqual(["busy"]);
      const next = RunId.make("run-next");
      const change = { latestRunId: next, activeRunId: next };
      yield* saver.show([row("busy", 22, { running: true, change }), ...old]);
      yield* Effect.sleep(1).pipe(
        Effect.andThen(Deferred.succeed(arrival, undefined)),
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* saver.later(1);
      expect(yield* saver.later(5 * 60_000)).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("a request that ends in a defect is given up like one without an answer", () =>
    Effect.gen(function* () {
      const saver = yield* makeSaver({ broken: new Set(["broken"]) });
      expect(yield* saver.show([row("broken", 2), row("fine", 1)])).toEqual(["broken"]);
      expect(yield* saver.later(5 * 60_000)).toEqual(["broken", "broken", "fine"]);
    }).pipe(Effect.scoped),
  );

  it.effect("removes the least useful copies, and does not fetch what would be next to go", () =>
    Effect.gen(function* () {
      const asks = RuntimeRequestId.make("request");
      const ref = (id: string) => ({ environmentId: machineA, threadId: ThreadId.make(id) });
      const copyOf = (id: string, extra: Partial<SavedThreadCopy> = {}) => ({
        ...ref(id),
        runs: [{ id: `run-${id}`, finished: true }],
        ...extra,
      });
      const saver = yield* makeSaver({
        limits: { storedBytes: 5 * PAGE_BYTES },
        open: [ref("open")],
        stored: [
          copyOf("unlisted"),
          copyOf("open"),
          copyOf("waiting", { asks: [asks] }),
          copyOf("unsent"),
          copyOf("read-old"),
          copyOf("settled"),
        ],
      });
      const listed = [
        row("open", 1, settled),
        row("waiting", 2, { asks }),
        row("unsent", 3, settled),
        row("read-old", 4),
        row("settled", 90, settled),
        row("read-new", 80),
        row("unread", 70, { unread: true }),
      ];
      const kept = new Set([threadKey(ref("unsent"))]);
      expect(yield* saver.show(listed, { kept })).toEqual(["unread", "read-new"]);
      expect(saver.dropped).toEqual(["unlisted", "settled", "read-old"]);
      expect(saver.stored().toSorted()).toEqual([
        "open",
        "read-new",
        "unread",
        "unsent",
        "waiting",
      ]);

      yield* saver.restart();
      expect(yield* saver.show([...listed], { kept })).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("stops at a page that is too large to stay, and does not try the ones after it", () =>
    Effect.gen(function* () {
      const saver = yield* makeSaver({
        limits: { storedBytes: 5 * PAGE_BYTES },
        bytes: { large: 2 * PAGE_BYTES, next: 2 * PAGE_BYTES },
      });
      const listed = [
        ...many(4, (index) => row(`a${index}`, 10 + index)),
        row("large", 2),
        row("next", 1),
      ];
      expect(yield* saver.show(listed)).toEqual(["a3", "a2", "a1", "a0", "large"]);
      expect(saver.stored()).toEqual(["a3", "a2", "a1", "a0"]);
    }).pipe(Effect.scoped),
  );

  it.effect("switched off, saves only the newest few that it sees stop working", () =>
    Effect.gen(function* () {
      const saver = yield* makeSaver({
        limits: { storedBytes: PAGE_BYTES },
        stored: ["old1", "old2"].map((id) => ({
          environmentId: machineA,
          threadId: ThreadId.make(id),
        })),
      });
      const off = { ahead: false } as const;
      const rows = (running: boolean) => [
        ...many(10, (index) => row(`a${index}`, index, { running })),
        row("settled", 90, { running, ...settled }),
        row("idle", 95),
        row("still-running", 96, { running: true }),
      ];
      expect(yield* saver.show(rows(true), off)).toEqual([]);
      expect(yield* saver.show(rows(false), off)).toEqual(
        many(8, (index) => row(`a${9 - index}`, 0)).map(({ id }) => id),
      );
      // Nothing is read from the store or removed, though it holds more than it may when on.
      expect(saver.storeReads).toEqual([]);
      expect(saver.aheadRequests).toEqual([]);
      expect(saver.dropped).toEqual([]);
      expect(saver.stored()).toHaveLength(10);
    }).pipe(Effect.scoped),
  );

  it.effect("switched off while a page is on its way, removes nothing for it", () =>
    Effect.gen(function* () {
      const arrival = yield* Deferred.make<void>();
      const saver = yield* makeSaver({
        limits: { storedBytes: PAGE_BYTES },
        stored: [{ environmentId: machineA, threadId: ThreadId.make("unlisted") }],
        arrival,
      });
      const listed = [row("new", 1)];
      // The copy that it would replace is worth less, so the page is asked for.
      expect(yield* saver.show(listed)).toEqual(["new"]);
      yield* saver.show(listed, { ahead: false });
      yield* Effect.sleep(1).pipe(
        Effect.andThen(Deferred.succeed(arrival, undefined)),
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* saver.later(1);
      expect(saver.stored()).toEqual(["unlisted", "new"]);
      expect(saver.dropped).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("switched off while it makes room, removes nothing more", () =>
    Effect.gen(function* () {
      const removal = yield* Deferred.make<void>();
      const saver = yield* makeSaver({
        limits: { storedBytes: PAGE_BYTES },
        stored: [{ environmentId: machineA, threadId: ThreadId.make("unlisted") }],
        removal,
      });
      const listed = [row("new", 1)];
      expect(yield* saver.show(listed)).toEqual(["new"]);
      yield* saver.show(listed, { ahead: false });
      yield* Effect.sleep(1).pipe(
        Effect.andThen(Deferred.succeed(removal, undefined)),
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* saver.later(1);
      expect(saver.dropped).toEqual([]);
      expect(saver.stored()).toEqual(["unlisted", "new"]);
    }).pipe(Effect.scoped),
  );

  it.effect("switched on, keeps to the budget with what finished while it was off", () =>
    Effect.gen(function* () {
      const saver = yield* makeSaver({
        limits: { linkBytes: 2 * PAGE_BYTES, pageBytes: PAGE_BYTES },
      });
      const rows = (running: boolean) => many(12, (index) => row(`a${index}`, index, { running }));
      yield* saver.show(rows(true), { ahead: false });
      expect(yield* saver.show(rows(false), { ahead: false })).toHaveLength(8);
      expect(yield* saver.show(rows(false))).toEqual(["a3", "a2"]);
    }).pipe(Effect.scoped),
  );

  it.effect("switched on, goes on with what was not saved while it was off", () =>
    Effect.gen(function* () {
      const saver = yield* makeSaver({});
      const rows = (running: boolean) => [row("finishes", 2, { running }), row("idle", 1)];
      yield* saver.show(rows(true), { ahead: false });
      expect(yield* saver.show(rows(false), { ahead: false })).toEqual(["finishes"]);
      expect(yield* saver.show(rows(false))).toEqual(["idle"]);
    }).pipe(Effect.scoped),
  );

  it.effect("waits for a machine's list and for what a waiting thread asks", () =>
    Effect.gen(function* () {
      const saver = yield* makeSaver({ unavailable: new Set(["lost"]) });
      const listed = [row("a", 1), row("b", 1, { machine: machineB })];
      expect(yield* saver.show(listed, { live: new Set([machineB]) })).toEqual(["b"]);
      expect(yield* saver.show(listed, { reading: new Set([machineA]) })).toEqual([]);
      expect(yield* saver.show(listed)).toEqual(["a"]);

      // One that cannot be had is given up until the machine comes back.
      const lost = [...listed, row("lost", 2)];
      expect(yield* saver.show(lost)).toEqual(["lost"]);
      expect(yield* saver.later(10 * 60_000)).toEqual(["lost", "lost"]);
      expect(yield* saver.show(lost, { live: new Set() })).toEqual([]);
      expect(yield* saver.show(lost)).toEqual(["lost"]);
    }).pipe(Effect.scoped),
  );
});
