// oxlint-disable effecttsgo/node-builtin-import -- a FIFO needs mkfifo, and its release a synchronous open while the pool may be exhausted.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { makeProbeSlots, ProbeDeadline, ProbeSlots, probeWithDeadline } from "./probeSlots.ts";

const stalled = Effect.fail("stalled" as const);

it.effect("never starts more calls than leave a thread free, however their callers give up", () => {
  let started = 0;
  const never = Effect.suspend(() => {
    started += 1;
    return Effect.never;
  });
  return Effect.gen(function* () {
    const fibers = yield* Effect.forEach(
      ["path", "path", "path", "secret", "secret", "secret"] as const,
      (kind) =>
        probeWithDeadline(kind, never, stalled).pipe(Effect.forkChild({ startImmediately: true })),
    );
    expect(started).toBe(3);
    yield* Effect.forEach(fibers, Fiber.interrupt);
    const late = yield* probeWithDeadline("path", never, stalled).pipe(
      Effect.flip,
      Effect.provideService(ProbeDeadline, Effect.void),
    );
    expect(late).toBe("stalled");
    expect(started).toBe(3);
  }).pipe(Effect.provideService(ProbeSlots, makeProbeSlots()));
});

it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "reads and compresses while every probe is stuck in open()",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped();
      const gates = [0, 1, 2, 3, 4, 5].map((index) => path.join(directory, `gate-${index}`));
      for (const gate of gates) NodeChildProcess.execFileSync("mkfifo", [gate]);
      const ordinary = path.join(directory, "ordinary");
      yield* fileSystem.writeFileString(ordinary, "readable");
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const gate of gates) {
            try {
              NodeFS.closeSync(
                NodeFS.openSync(gate, NodeFS.constants.O_WRONLY | NodeFS.constants.O_NONBLOCK),
              );
            } catch {
              // ENXIO: no reader is waiting.
            }
          }
        }),
      );
      const results = yield* Effect.forEach(
        gates,
        (gate, index) =>
          probeWithDeadline(
            index % 2 === 0 ? "path" : "secret",
            fileSystem.readFileString(gate),
            stalled,
          ).pipe(Effect.flip),
        { concurrency: "unbounded" },
      ).pipe(Effect.provideService(ProbeDeadline, Effect.sleep("200 millis")));
      expect(results).toEqual(gates.map(() => "stalled"));
      expect(yield* fileSystem.readFileString(ordinary)).toBe("readable");
      const compressed = yield* Effect.promise(() => NodeUtil.promisify(NodeZlib.gzip)("frame"));
      expect(NodeZlib.gunzipSync(compressed).toString()).toBe("frame");
    }).pipe(
      Effect.scoped,
      Effect.provideService(ProbeSlots, makeProbeSlots()),
      Effect.provide(NodeServices.layer),
    ),
);
