import { assert, describe, it } from "@effect/vitest";

import { makeLagTracker } from "./EventLoopMonitor.ts";

describe("makeLagTracker", () => {
  it("reports a stall that starts right after an on-demand sample", () => {
    const lag = makeLagTracker(1_000, 0);
    for (let now = 1_000; now <= 20_000; now += 1_000) lag.tick(now);
    // A connecting client samples, then the loop blocks until the scheduled sample runs.
    assert.strictEqual(lag.take(20_000).lagMs, 0);
    assert.deepStrictEqual(lag.take(35_200), { lagMs: 14_200, from: 20_000, to: 35_200 });
    lag.tick(35_210);
    assert.strictEqual(lag.take(36_000).lagMs, 0);
  });
});
