import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

interface KeyedHolds<Key> {
  /**
   * Makes `awaitReleased` wait for this key until the returned effect runs, which may happen more
   * than once. Holds of one key are independent.
   */
  readonly hold: (key: Key) => Effect.Effect<Effect.Effect<void>>;
  /** Waits for the holds that the key has now, not for later ones. */
  readonly awaitReleased: (key: Key) => Effect.Effect<void>;
  readonly isHeld: (key: Key) => Effect.Effect<boolean>;
}

export const make = <Key>(): KeyedHolds<Key> => {
  const held = new Map<Key, Set<Deferred.Deferred<void>>>();
  return {
    hold: Effect.fn("KeyedHolds.hold")((key: Key) =>
      Effect.sync(() => {
        const released = Deferred.makeUnsafe<void>();
        const holds = held.get(key) ?? new Set<Deferred.Deferred<void>>();
        held.set(key, holds.add(released));
        return Effect.suspend(() => {
          holds.delete(released);
          if (holds.size === 0 && held.get(key) === holds) held.delete(key);
          return Effect.asVoid(Deferred.succeed(released, undefined));
        });
      }),
    ),
    awaitReleased: Effect.fn("KeyedHolds.awaitReleased")((key: Key) =>
      Effect.suspend(() =>
        Effect.forEach([...(held.get(key) ?? [])], (released) => Deferred.await(released), {
          concurrency: "unbounded",
          discard: true,
        }),
      ),
    ),
    isHeld: (key) => Effect.sync(() => held.has(key)),
  };
};
