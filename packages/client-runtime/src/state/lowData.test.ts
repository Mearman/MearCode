import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import {
  createLowDataModeAtom,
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

/** A reader of a query that counts how often it runs, with low-data mode as `mode` says. */
const makeReader = Effect.fn("makeReader")(function* () {
  const registry = yield* Effect.acquireRelease(
    Effect.sync(() => AtomRegistry.make()),
    (made) => Effect.sync(() => made.dispose()),
  );
  const mode = Atom.make<"on" | "off">("on").pipe(Atom.keepAlive);
  let runs = 0;
  const source = Atom.make(Effect.promise(() => Promise.resolve((runs += 1))));
  const reader = inBackground(machineA, source);
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      startLowDataMode(
        registry,
        createLowDataModeAtom({
          runtime: Atom.runtime(Layer.empty),
          modeAtom: mode,
          meteredAtom: Atom.make(null),
          presentationsAtom: Atom.make(new Map()),
        }),
      ),
    ),
    (stop) => Effect.sync(stop),
  );
  /** Lets the queries and the registry's own tasks finish. */
  const settled = Effect.promise(async () => {
    for (let turn = 0; turn < 10; turn += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  });
  return {
    registry,
    source,
    reader,
    settled,
    turn: (next: "on" | "off") =>
      Effect.andThen(
        Effect.sync(() => registry.set(mode, next)),
        settled,
      ),
    sync: Effect.andThen(
      Effect.sync(() => syncNow(registry)),
      settled,
    ),
    runs: () => runs,
  };
});

describe("inBackground", () => {
  it.live("reads nothing while the mode is on, and once for each time it is asked to sync", () =>
    Effect.gen(function* () {
      const { registry, reader, settled, sync, runs } = yield* makeReader();
      // Asked before anyone read it, so it is not for this reader.
      yield* sync;
      registry.mount(reader);
      yield* settled;
      expect(registry.get(lowDataAtom(machineA))).toBe(true);
      expect(registry.get(reader)).toMatchObject({ _tag: "Initial", waiting: false });
      expect(runs()).toBe(0);

      yield* sync;
      expect(registry.get(reader)).toMatchObject({ _tag: "Success", value: 1, waiting: false });
      yield* settled;
      expect(runs()).toBe(1);
      yield* sync;
      expect(registry.get(reader)).toMatchObject({ _tag: "Success", value: 2 });
      expect(runs()).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.live("reads as usual once the mode ends, and keeps what it had when it starts", () =>
    Effect.gen(function* () {
      const { registry, reader, turn, runs } = yield* makeReader();
      registry.mount(reader);
      yield* turn("off");
      expect(registry.get(reader)).toMatchObject({ _tag: "Success", value: 1 });
      yield* turn("on");
      expect(registry.get(reader)).toMatchObject({ _tag: "Success", value: 1 });
      expect(runs()).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.live("a sync waits for the answer behind a saved one", () =>
    Effect.gen(function* () {
      const { registry, sync } = yield* makeReader();
      const query = Atom.make((get) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => Promise.resolve());
          get.setSelf(AsyncResult.success("saved", { waiting: true }));
          yield* Effect.promise(() => new Promise((resolve) => setImmediate(resolve)));
          return "asked";
        }),
      );
      const reader = inBackground(machineA, query, { settles: true });
      registry.mount(reader);
      yield* sync;
      expect(registry.get(reader)).toMatchObject({ _tag: "Success", value: "asked" });
    }).pipe(Effect.scoped),
  );

  it.live("what a person opens is read at once", () =>
    Effect.gen(function* () {
      const { registry, source, settled, runs } = yield* makeReader();
      registry.mount(source);
      yield* settled;
      expect(runs()).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.live("a live stream is let go after the first value that a sync brings", () =>
    Effect.gen(function* () {
      const { registry, settled, sync } = yield* makeReader();
      let open = 0;
      const live = Atom.make(
        Stream.callback<number>((queue) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              open += 1;
              Queue.offerUnsafe(queue, open * 10);
            }),
            () =>
              Effect.sync(() => {
                open -= 1;
              }),
          ),
        ),
      );
      const reader = inBackground(machineA, live);
      registry.mount(reader);
      yield* settled;
      expect(open).toBe(0);
      yield* sync;
      expect(AsyncResult.getOrElse(registry.get(reader), () => null)).toBe(10);
      expect(open).toBe(0);

      const silent = Atom.make(Stream.callback<number>(() => Effect.sync(() => void (open += 1))));
      registry.mount(inBackground(machineA, silent, { skipsSync: true }));
      yield* sync;
      expect(open).toBe(0);
    }).pipe(Effect.scoped),
  );
});
