import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as BlockingWork from "./blockingWork.ts";
import { layerWith, makeLagTracker } from "./EventLoopMonitor.ts";

describe("makeLagTracker", () => {
  it("reports a stall that starts right after an on-demand sample", () => {
    const lag = makeLagTracker(1_000, 0);
    for (let now = 1_000; now <= 20_000; now += 1_000) lag.tick(now);
    // A connecting client samples, then the loop blocks until the scheduled sample runs.
    assert.strictEqual(lag.take(20_000).lagMs, 0);
    assert.strictEqual(lag.take(35_200).lagMs, 14_200);
    lag.tick(35_210);
    assert.strictEqual(lag.take(36_000).lagMs, 0);
  });

  it("counts the CPU used in the longest gap and not the rest of the sample", () => {
    let cpuMs = 0;
    const lag = makeLagTracker(1_000, 0, () => cpuMs);
    cpuMs = 900;
    lag.tick(1_000);
    cpuMs = 950;
    lag.tick(6_000);
    cpuMs = 3_000;
    assert.deepStrictEqual(lag.take(7_000), {
      lagMs: 4_000,
      from: 1_000,
      to: 6_000,
      cpuMs: 50,
    });
  });
});

it.effect("writes what held the loop into the stall log", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-stall-log-" });
    const filePath = path.join(directory, "stalls.ndjson");
    const blockedBy = BlockingWork.attribute([], { lagMs: 3_000, from: 0, to: 3_000 }, 0);
    const sample = Effect.succeed({
      delayMaxMs: 3_000,
      activeMs: 4_000,
      utilization: 0.1,
      usage: {
        userCPUTime: 0,
        systemCPUTime: 0,
        majorPageFault: 0,
        minorPageFault: 0,
        involuntaryContextSwitches: 0,
      },
      rssBytes: 0,
      heapUsedBytes: 0,
      elapsedMs: 30_000,
      loadAverage: undefined,
      cpuCount: 1,
      blockedBy,
    });

    yield* Effect.gen(function* () {
      // The first sample covers startup and is discarded.
      yield* TestClock.adjust("30 seconds");
      yield* TestClock.adjust("30 seconds");
    }).pipe(Effect.provide(layerWith(Effect.succeed(sample), { filePath, maxBytes: 64 * 1024 })));

    const written = yield* fileSystem.readFileString(filePath);
    assert.include(written, '"cause":"waitingOrNotScheduled"');
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
