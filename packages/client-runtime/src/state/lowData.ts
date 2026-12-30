import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { LowDataMode } from "@t3tools/contracts/settings";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentConnectionPresentation } from "../connection/presentation.ts";

/** For which machines background work waits. */
export interface LowDataState {
  readonly everywhere: boolean;
  /** The machines behind a slow link, where that alone decides. */
  readonly environmentIds: ReadonlySet<EnvironmentId>;
}

const NO_MACHINES: ReadonlySet<EnvironmentId> = new Set();
const NOTHING_WAITS: LowDataState = { everywhere: false, environmentIds: NO_MACHINES };
const EVERYTHING_WAITS: LowDataState = { everywhere: true, environmentIds: NO_MACHINES };

const sameState = (left: LowDataState, right: LowDataState) =>
  left.everywhere === right.everywhere &&
  left.environmentIds.size === right.environmentIds.size &&
  [...left.environmentIds].every((id) => right.environmentIds.has(id));

/** Written by `startLowDataMode` alone. Without it nothing waits. */
const lowDataStateAtom = Atom.make(NOTHING_WAITS).pipe(
  Atom.withEquality(sameState),
  Atom.keepAlive,
  Atom.withLabel("low-data-state"),
);

/** Whether background work for one machine waits now. What a person asked for never does. */
export const lowDataAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): boolean => {
    const { everywhere, environmentIds } = get(lowDataStateAtom);
    return everywhere || environmentIds.has(environmentId);
  }).pipe(Atom.withLabel(`low-data:${environmentId}`)),
);

/** Whether background work waits for any machine, for a control that lets it through. */
export const lowDataAnywhereAtom = Atom.make((get): boolean => {
  const { everywhere, environmentIds } = get(lowDataStateAtom);
  return everywhere || environmentIds.size > 0;
}).pipe(Atom.withLabel("low-data:anywhere"));

/** Counts how often a person asked to sync. */
export const syncRequestsAtom = Atom.make(0).pipe(
  Atom.keepAlive,
  Atom.withLabel("low-data:sync-requests"),
);

/** Lets everything that waits load once, on every machine. */
export const syncNow = (registry: AtomRegistry.AtomRegistry): void =>
  registry.update(syncRequestsAtom, (count) => count + 1);

/**
 * Whether the device's connection is metered: null where the system does not say, `asking` until
 * its first answer. Whoever provides it must let `asking` end, since background work waits for it.
 */
export type Metered = boolean | null | "asking";

/** What the mode goes by, read together. */
export interface LowDataView {
  /** Null until the setting was read. Background work waits for that too. */
  readonly mode: LowDataMode | null;
  readonly metered: Metered;
  /** Each saved machine's link. One that is down says nothing of how fast it is. */
  readonly links: ReadonlyMap<EnvironmentId, "slow" | "steady" | "down">;
}

/**
 * How long a link must be good before `automatic` ends. A lost connection or a change of network
 * drops the slow label at once, and work let through by that would land on the same poor link.
 */
export const LOW_DATA_RECOVERY_MS = 2 * 60_000;

const DEVICE = "device";

/** Publishes for which machines background work waits. */
export const runLowDataMode = Effect.fn("LowDataMode.run")(function* <E, R>(
  views: Stream.Stream<LowDataView, E, R>,
  publish: (state: LowDataState) => void,
) {
  /** What holds work back, each with the time since which it is good again. */
  const holds = new Map<string, number | undefined>();

  /** Returns the time until the state can change by itself. */
  const settle = (view: LowDataView, now: number): number | undefined => {
    if (view.mode !== "automatic") {
      holds.clear();
      publish(view.mode === "off" ? NOTHING_WAITS : EVERYTHING_WAITS);
      return undefined;
    }
    // Work let through before the answer would have started on what may be a metered connection.
    if (view.metered === "asking") {
      publish(EVERYTHING_WAITS);
      return undefined;
    }
    const signals = new Map<string, "slow" | "steady" | "down">([
      ...view.links,
      [DEVICE, view.metered === true ? "slow" : "steady"],
    ]);
    let wait: number | undefined;
    for (const key of holds.keys()) if (!signals.has(key)) holds.delete(key);
    for (const [key, signal] of signals) {
      if (signal === "slow") holds.set(key, undefined);
      if (signal === "slow" || !holds.has(key)) continue;
      if (signal === "down") {
        holds.set(key, undefined);
        continue;
      }
      const since = holds.get(key) ?? now;
      const left = since + LOW_DATA_RECOVERY_MS - now;
      if (left <= 0) {
        holds.delete(key);
        continue;
      }
      holds.set(key, since);
      wait = Math.min(wait ?? left, left);
    }
    publish(
      holds.has(DEVICE)
        ? EVERYTHING_WAITS
        : {
            everywhere: false,
            environmentIds: new Set([...view.links.keys()].filter((id) => holds.has(id))),
          },
    );
    return wait;
  };

  yield* views.pipe(
    Stream.switchMap((view) =>
      Stream.fromEffect(
        Effect.gen(function* () {
          for (;;) {
            const wait = settle(view, yield* Clock.currentTimeMillis);
            if (wait === undefined) return;
            yield* Effect.sleep(wait);
          }
        }),
      ),
    ),
    Stream.runDrain,
  );
});

const sameLinks = (left: LowDataView["links"], right: LowDataView["links"]) =>
  left.size === right.size && [...left].every(([id, link]) => right.get(id) === link);

/** An atom that decides for which machines work waits, while it is mounted. */
export function createLowDataModeAtom<R, E>(input: {
  readonly runtime: Atom.AtomRuntime<R, E>;
  readonly modeAtom: Atom.Atom<LowDataMode | null>;
  readonly meteredAtom: Atom.Atom<Metered>;
  readonly presentationsAtom: Atom.Atom<
    ReadonlyMap<
      EnvironmentId,
      { readonly connection: Pick<EnvironmentConnectionPresentation, "phase" | "slow"> }
    >
  >;
}): Atom.Atom<unknown> {
  const linksAtom = Atom.make(
    (get): LowDataView["links"] =>
      new Map(
        [...get(input.presentationsAtom)].map(([environmentId, { connection }]) => [
          environmentId,
          connection.phase !== "connected" ? "down" : connection.slow ? "slow" : "steady",
        ]),
      ),
  ).pipe(Atom.withEquality<LowDataView["links"]>(sameLinks));
  const viewAtom = Atom.make((get): LowDataView => {
    const mode = get(input.modeAtom);
    return {
      mode,
      // Asking the system can start a process, so only the mode that needs the answer does.
      metered: mode === "automatic" ? get(input.meteredAtom) : null,
      links: get(linksAtom),
    };
  });
  return input.runtime
    .atom((get) => {
      const { registry } = get;
      return runLowDataMode(get.stream(viewAtom), (state) => registry.set(lowDataStateAtom, state));
    })
    .pipe(Atom.withLabel("low-data-mode"));
}

/**
 * Starts the mode for the life of the app. Work waits from this call until the setting was read:
 * a subscription that started before would stay open for as long as its cache does.
 */
export function startLowDataMode(
  registry: AtomRegistry.AtomRegistry,
  modeAtom: ReturnType<typeof createLowDataModeAtom>,
): () => void {
  registry.set(lowDataStateAtom, EVERYTHING_WAITS);
  const stop = registry.mount(modeAtom);
  return () => {
    stop();
    registry.set(lowDataStateAtom, NOTHING_WAITS);
  };
}

interface Waiting {
  /** The sync request that was dealt with. */
  readonly syncs: number;
  /** What the source held when it was asked for that request; undefined while nothing is asked. */
  readonly loading: { readonly before: AsyncResult.AsyncResult<unknown, unknown> } | undefined;
}

/** Whether `result` is an answer that came after `before`. A live stream stays `waiting`. */
const isAnswer = (
  result: AsyncResult.AsyncResult<unknown, unknown>,
  before: AsyncResult.AsyncResult<unknown, unknown>,
  settles: boolean,
) =>
  !AsyncResult.isInitial(result) &&
  (!result.waiting ||
    (!settles &&
      AsyncResult.isSuccess(result) &&
      !(AsyncResult.isSuccess(before) && Object.is(result.value, before.value))));

const backgroundAtoms = new WeakMap<object, Atom.Atom<unknown>>();

/**
 * `source` for a reader that shows it unasked. While background work waits for its machine it is
 * not read: the reader keeps what it had, or an empty result that is not loading. Asking to sync
 * loads it once. A reader that a person opens for it reads `source` itself.
 */
export function inBackground<A, E>(
  environmentId: EnvironmentId,
  source: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
  options: {
    /** For a stream that says nothing until something happens: a sync would hold it open. */
    readonly skipsSync?: boolean;
    /** For a query that shows a saved answer while it asks, so only a settled one is new. */
    readonly settles?: boolean;
  } = {},
): Atom.Atom<AsyncResult.AsyncResult<A, E>> {
  type Result = AsyncResult.AsyncResult<A, E>;
  // The map is keyed by the source, which fixes the type of what was made from it.
  const existing = backgroundAtoms.get(source) as Atom.Atom<Result> | undefined;
  if (existing !== undefined) return existing;
  const { skipsSync = false, settles = false } = options;
  const waitingAtom = lowDataAtom(environmentId);
  // Beside the node, whose value is what readers see.
  const waits = new WeakMap<AtomRegistry.AtomRegistry, Waiting>();
  const atom = Atom.transform(
    source,
    (get): Result => {
      const { registry } = get;
      const syncs = get(syncRequestsAtom);
      const waitsNow = get(waitingAtom);
      const self = get.self<Result>();
      // A first read that the mode cut short is not loading any more.
      const last =
        self._tag === "Some" && !(waitsNow && AsyncResult.isInitial(self.value))
          ? self.value
          : AsyncResult.initial<A, E>(false);
      if (!waitsNow) {
        waits.set(registry, { syncs, loading: undefined });
        return get(source);
      }
      // A new reader did not ask for the syncs before it.
      const state = (self._tag === "Some" ? waits.get(registry) : undefined) ?? {
        syncs,
        loading: undefined,
      };
      const isAsked = state.syncs !== syncs && !skipsSync;
      if (!isAsked) {
        if (state.loading === undefined) {
          waits.set(registry, state);
          return last;
        }
        const result = get.once(source);
        if (isAnswer(result, state.loading.before, settles)) {
          waits.set(registry, { syncs, loading: undefined });
          return result;
        }
      }
      const isHeld = registry.getNodes().has(source);
      const current = get.once(source);
      // One that was just built is asking already, and may hold its answer.
      const isNew = !isHeld && current.waiting;
      const before =
        !isAsked && state.loading !== undefined
          ? state.loading.before
          : isNew
            ? AsyncResult.initial<A, E>(true)
            : current;
      if (isNew && isAnswer(current, before, settles)) {
        waits.set(registry, { syncs, loading: undefined });
        return current;
      }
      waits.set(registry, { syncs, loading: { before } });
      get.subscribe(source, (result) => {
        if (isAnswer(result, before, settles)) get.refreshSelf();
      });
      if (isAsked && !isNew) get.refresh(source);
      return last;
    },
    { initialValueTarget: source },
  );
  backgroundAtoms.set(source, atom);
  return atom;
}
