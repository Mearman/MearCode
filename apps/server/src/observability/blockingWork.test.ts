// oxlint-disable effecttsgo/node-builtin-import -- the recorder watches Node's own process starts.
import * as NodeChildProcess from "node:child_process";

import { assert, describe, it } from "@effect/vitest";
import * as Shell from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";

import * as BlockingWork from "./blockingWork.ts";

const gap = { lagMs: 4_000, from: 1_000, to: 6_000 };
const span = (kind: BlockingWork.BlockingSpan["kind"], start: number, end: number) => ({
  kind,
  start,
  end,
});

describe("attribute", () => {
  it("names process starts when they cover the gap, counting only what falls inside it", () => {
    const attribution = BlockingWork.attribute(
      [
        span("processStart", 0, 500),
        span("processStart", 500, 2_000),
        span("processStart", 2_000, 4_000),
        span("garbageCollection", 4_000, 4_100),
      ],
      gap,
      4_000,
    );
    assert.deepStrictEqual(attribution, {
      cause: "processStart",
      processStarts: 2,
      processStartMs: 3_000,
      collections: 1,
      collectionMs: 100,
    });
  });

  it("names collection, a process that used little CPU, and other CPU work", () => {
    const cause = (spans: ReadonlyArray<BlockingWork.BlockingSpan>, cpuMs: number) =>
      BlockingWork.attribute(spans, gap, cpuMs).cause;
    assert.strictEqual(
      cause([span("garbageCollection", 1_000, 3_500)], 4_000),
      "garbageCollection",
    );
    assert.strictEqual(cause([], 100), "waitingOrNotScheduled");
    assert.strictEqual(cause([], 3_900), "otherCpuWork");
  });
});

it("leaves the process figures out where Node does not report them", () => {
  assert.deepStrictEqual(
    ["22.16.0", "24.14.1", "24.15.0", "25.7.0", "25.8.0", "26.0.0"].filter(
      BlockingWork.reportsProcessStarts,
    ),
    ["24.15.0", "25.8.0", "26.0.0"],
  );
  assert.notProperty(BlockingWork.attribute([], gap, 100, false), "processStarts");
});

it.live("records a process start", () =>
  Effect.gen(function* () {
    const recorder = yield* BlockingWork.makeRecorder;
    const child = NodeChildProcess.spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    yield* Effect.callback<void>((resume) => {
      child.once("close", () => resume(Effect.void));
    });
    const starts = recorder.take().filter((entry) => entry.kind === "processStart");
    assert.strictEqual(starts.length, 1);
  }).pipe(Effect.scoped),
);

// `execFileSync` publishes nothing of Node's own. Where there is no xcrun the start fails, and
// still has to be recorded.
it.live("records the synchronous xcrun lookup", () =>
  Effect.gen(function* () {
    const recorder = yield* BlockingWork.makeRecorder;
    const locate = yield* Shell.XcodeGitLocation;
    locate({});
    const starts = recorder.take().filter((entry) => entry.kind === "processStart");
    assert.strictEqual(starts.length, 1);
  }).pipe(Effect.scoped),
);
