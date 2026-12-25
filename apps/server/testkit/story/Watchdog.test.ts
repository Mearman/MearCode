import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { awaitStall } from "./Watchdog.ts";

describe("story step watchdog", () => {
  it.effect("waits out work that runs past the limit while it keeps progressing", () =>
    Effect.gen(function* () {
      let progress = 0;
      const watchdog = yield* awaitStall(() => progress, "5 seconds").pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      for (let tick = 0; tick < 10; tick += 1) {
        progress += 1;
        yield* TestClock.adjust("4 seconds");
      }
      assert.isUndefined(watchdog.pollUnsafe());
    }),
  );

  it.effect("gives up once nothing has progressed for the limit", () =>
    Effect.gen(function* () {
      let progress = 0;
      const watchdog = yield* awaitStall(() => progress, "5 seconds").pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      progress += 1;
      yield* TestClock.adjust("10 seconds");
      assert.isDefined(watchdog.pollUnsafe());
      yield* Fiber.join(watchdog);
    }),
  );
});
