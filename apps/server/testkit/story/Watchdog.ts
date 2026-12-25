import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

/**
 * Completes once `progress` holds the same value for a whole `limit`, which is between one and two
 * limits after it last changed. It never completes while every window of `limit` sees a change.
 */
export const awaitStall = Effect.fn("Story.awaitStall")(function* (
  progress: () => number,
  limit: Duration.Input,
) {
  let seen: number;
  do {
    seen = progress();
    yield* Effect.sleep(limit);
  } while (progress() !== seen);
});
