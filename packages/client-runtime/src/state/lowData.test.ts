import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { heldBackAtom, openHeldBack } from "./heldBack.ts";
import {
  inBackground,
  LOW_DATA_RECOVERY_MS,
  lowDataAtom,
  type LowDataState,
  type LowDataView,
  runLowDataMode,
  startLowDataMode,
  syncNow,
} from "./lowData.ts";

const machineA = EnvironmentId.make("machine-a");
const machineB = EnvironmentId.make("machine-b");

const makeMode = Effect.fn("makeMode")(function* () {
  const views = yield* Queue.unbounded<LowDataView>();
  let state: LowDataState | undefined;
  let releases = 0;
  yield* runLowDataMode(Stream.fromQueue(views), (next) => {
    state = next;
    if (!next.everywhere) releases += 1;
  }).pipe(Effect.forkScoped({ startImmediately: true }));
  let view: LowDataView = {
    mode: "automatic",
    metered: null,
    links: new Map([
      [machineA, "steady"],
      [machineB, "steady"],
    ]),
  };
  const waiting = () => {
    assert.isDefined(state);
    return [machineA, machineB].filter((id) => state!.everywhere || state!.environmentIds.has(id));
  };
  return {
    show: Effect.fn("show")(function* (change: Partial<LowDataView>) {
      view = { ...view, ...change };
      yield* Queue.offer(views, view);
      yield* TestClock.adjust(1);
      return waiting();
    }),
    /** How often some machine was let through. */
    releases: () => releases,
    after: (ms: number) => Effect.map(TestClock.adjust(ms), waiting),
  };
});

describe("runLowDataMode", () => {
  it.effect("on lasts until it is changed, whatever the link does", () =>
    Effect.gen(function* () {
      const mode = yield* makeMode();
      expect(yield* mode.show({ mode: null })).toEqual([machineA, machineB]);
      expect(yield* mode.show({ mode: "on", metered: false })).toEqual([machineA, machineB]);
      expect(yield* mode.after(10 * LOW_DATA_RECOVERY_MS)).toEqual([machineA, machineB]);
      expect(yield* mode.show({ mode: "off", metered: true })).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("automatic holds back a slow machine until its link was good for long enough", () =>
    Effect.gen(function* () {
      const mode = yield* makeMode();
      const link = (state: "slow" | "steady" | "down") =>
        mode.show({ links: new Map([[machineA, state] as const, [machineB, "steady"] as const]) });
      expect(yield* link("steady")).toEqual([]);
      expect(yield* link("down")).toEqual([]);
      expect(yield* link("slow")).toEqual([machineA]);
      // A lost connection drops the label, and the next one starts without it.
      expect(yield* link("down")).toEqual([machineA]);
      expect(yield* mode.after(2 * LOW_DATA_RECOVERY_MS)).toEqual([machineA]);
      expect(yield* link("steady")).toEqual([machineA]);
      expect(yield* mode.after(LOW_DATA_RECOVERY_MS / 2)).toEqual([machineA]);
      expect(yield* link("slow")).toEqual([machineA]);
      expect(yield* link("steady")).toEqual([machineA]);
      expect(yield* mode.after(LOW_DATA_RECOVERY_MS - 2)).toEqual([machineA]);
      expect(yield* mode.after(2)).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("automatic lets nothing through until the system has said whether it is metered", () =>
    Effect.gen(function* () {
      const all = [machineA, machineB];
      const metered = yield* makeMode();
      expect(yield* metered.show({ mode: null })).toEqual(all);
      expect(yield* metered.show({ mode: "automatic", metered: "asking" })).toEqual(all);
      expect(yield* metered.show({ metered: true })).toEqual(all);
      expect(metered.releases()).toBe(0);

      // A device that turns out not to be metered does not wait for the link to recover.
      const silent = yield* makeMode();
      expect(yield* silent.show({ mode: "automatic", metered: "asking" })).toEqual(all);
      expect(yield* silent.show({ metered: null })).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("automatic holds back every machine on a metered connection", () =>
    Effect.gen(function* () {
      const mode = yield* makeMode();
      expect(yield* mode.show({ metered: true })).toEqual([machineA, machineB]);
      expect(yield* mode.show({ metered: null })).toEqual([machineA, machineB]);
      expect(yield* mode.after(LOW_DATA_RECOVERY_MS)).toEqual([]);
    }).pipe(Effect.scoped),
  );
});

/**
 * A source that counts how often it is asked and answers when told to, and its background reader.
 * Everything happens at once, so no test has to wait. Low-data mode is on until `end`.
 */
const makeReader = Effect.fn("makeReader")(function* (
  options: Parameters<typeof inBackground>[2] & { readonly replays?: number } = {},
) {
  const { replays, ...readerOptions } = options;
  type Result = AsyncResult.AsyncResult<number | string>;
  const registry = yield* Effect.acquireRelease(
    Effect.sync(() => AtomRegistry.make()),
    (made) => Effect.sync(() => made.dispose()),
  );
  let asked = 0;
  const source = Atom.writable<Result, Result>(
    (get) => {
      asked += 1;
      return replays === undefined
        ? AsyncResult.waitingFrom(get.self<Result>())
        : AsyncResult.success(replays, { waiting: true });
    },
    (get, result) => get.setSelf(result),
  );
  const reader = inBackground(machineA, source, readerOptions);
  const start = () => startLowDataMode(registry, Atom.make(null));
  return {
    registry,
    source,
    start,
    end: start(),
    mount: () => registry.mount(reader),
    shown: () => registry.get(reader),
    answer: (value: number | string, more: { readonly waiting?: boolean } = {}) =>
      registry.set(source, AsyncResult.success(value, more)),
    asked: () => asked,
  };
});

describe("inBackground", () => {
  it.effect("asks nothing while the mode is on, and once for each sync", () =>
    Effect.gen(function* () {
      const { registry, mount, shown, answer, asked } = yield* makeReader();
      // Asked before anyone read it, so it is not for this reader.
      syncNow(registry);
      mount();
      expect(registry.get(lowDataAtom(machineA))).toBe(true);
      expect(shown()).toMatchObject({ _tag: "Initial", waiting: false });
      expect(asked()).toBe(0);

      syncNow(registry);
      expect(asked()).toBe(1);
      answer("first");
      expect(shown()).toMatchObject({ _tag: "Success", value: "first" });
      // It has let the source go, so what comes later is not for it.
      answer("unasked");
      expect(shown()).toMatchObject({ value: "first" });
      syncNow(registry);
      expect(asked()).toBe(2);
      answer("second");
      expect(shown()).toMatchObject({ value: "second" });
    }).pipe(Effect.scoped),
  );

  it.effect("reads as usual once the mode ends, and keeps what it had when it starts", () =>
    Effect.gen(function* () {
      const { mount, shown, answer, asked, start, end } = yield* makeReader();
      mount();
      end();
      expect(asked()).toBe(1);
      expect(shown()).toMatchObject({ _tag: "Initial", waiting: true });
      const endAgain = start();
      expect(shown()).toMatchObject({ _tag: "Initial", waiting: false });
      endAgain();
      answer("live");
      start();
      answer("unasked");
      expect(shown()).toMatchObject({ value: "live" });
    }).pipe(Effect.scoped),
  );

  it.effect("what a person opens is read at once", () =>
    Effect.gen(function* () {
      const { registry, source, asked } = yield* makeReader();
      registry.mount(source);
      expect(asked()).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("a sync waits for the answer behind a saved one", () =>
    Effect.gen(function* () {
      const { registry, mount, shown, answer } = yield* makeReader({ settles: true });
      mount();
      syncNow(registry);
      answer("saved", { waiting: true });
      expect(shown()).toMatchObject({ _tag: "Initial" });
      answer("asked");
      expect(shown()).toMatchObject({ value: "asked" });
    }).pipe(Effect.scoped),
  );

  it.effect("a sync takes the value that a live stream replays, and lets it go", () =>
    Effect.gen(function* () {
      const { registry, mount, shown, answer } = yield* makeReader({ replays: 10 });
      mount();
      syncNow(registry);
      expect(shown()).toMatchObject({ _tag: "Success", value: 10 });
      answer(11, { waiting: true });
      expect(shown()).toMatchObject({ value: 10 });
    }).pipe(Effect.scoped),
  );

  it.effect("a sync does not open a stream that only speaks when something happens", () =>
    Effect.gen(function* () {
      const { registry, mount, asked } = yield* makeReader({ skipsSync: true });
      mount();
      syncNow(registry);
      expect(asked()).toBe(0);
    }).pipe(Effect.scoped),
  );
});

describe("heldBackAtom", () => {
  it.effect("holds each item back until it is opened, and only that one", () =>
    Effect.gen(function* () {
      const { registry, start, end } = yield* makeReader();
      const first = heldBackAtom(machineA, { attachmentId: "first" });
      const second = heldBackAtom(machineA, { attachmentId: "second" });
      expect([registry.get(first), registry.get(second)]).toEqual([true, true]);
      openHeldBack(registry, machineA, { attachmentId: "first" });
      expect([registry.get(first), registry.get(second)]).toEqual([false, true]);
      // Opening does not wear off when the mode is switched off and on again.
      end();
      expect([registry.get(first), registry.get(second)]).toEqual([false, false]);
      start();
      expect([registry.get(first), registry.get(second)]).toEqual([false, true]);
    }).pipe(Effect.scoped),
  );
});
