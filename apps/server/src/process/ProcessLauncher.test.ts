// oxlint-disable effecttsgo/node-builtin-import -- counts event-loop turns with Node's own queue.
import * as NodeDiagnosticsChannel from "node:diagnostics_channel";
import * as NodeTimers from "node:timers";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProcessLauncher from "./ProcessLauncher.ts";
import * as SpawnWorker from "./SpawnWorker.ts";

/** The number of the event-loop turn in progress, counted until the scope closes. */
const countTurns = Effect.gen(function* () {
  let turn = 0;
  let counting = true;
  const count = () => {
    turn++;
    if (counting) NodeTimers.setImmediate(count);
  };
  NodeTimers.setImmediate(count);
  yield* Effect.addFinalizer(() => Effect.sync(() => void (counting = false)));
  return () => turn;
});

it.live.each(["darwin", "win32"] as const)(
  "starts at most one process in each event-loop turn on %s",
  (platform) =>
    Effect.gen(function* () {
      const turn = yield* countTurns;
      const startedIn: number[] = [];
      const recording = ChildProcessSpawner.make(() =>
        Effect.suspend(() => {
          startedIn.push(turn());
          return Effect.die("recorded");
        }),
      );
      const commands = Array.from({ length: 20 }, (_, index) => `command-${index}`);
      yield* Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        yield* Effect.forEach(
          commands,
          (command) => Effect.exit(Effect.scoped(spawner.spawn(ChildProcess.make(command)))),
          { concurrency: "unbounded" },
        );
      }).pipe(
        Effect.provide(
          ProcessLauncher.layerServer.pipe(
            Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, recording)),
            Layer.provide(Layer.succeed(HostProcess.Platform, platform)),
            Layer.provide(NodeServices.layer),
          ),
        ),
      );

      // A request waiting for the loop is answered between any two starts.
      assert.strictEqual(startedIn.length, commands.length);
      assert.strictEqual(new Set(startedIn).size, commands.length);
    }).pipe(Effect.scoped),
);

// The server's own spawner checks a working directory on the thread pool before it starts, and
// several checks can finish in one turn.
it.live("starts at most one native process in each turn when each has a working directory", () =>
  Effect.gen(function* () {
    const turn = yield* countTurns;
    const startedIn: number[] = [];
    const record = () => void startedIn.push(turn());
    yield* Effect.acquireRelease(
      Effect.sync(() => NodeDiagnosticsChannel.subscribe("child_process", record)),
      () => Effect.sync(() => void NodeDiagnosticsChannel.unsubscribe("child_process", record)),
    );
    yield* Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      yield* Effect.forEach(
        Array.from({ length: 40 }),
        () =>
          Effect.scoped(
            spawner
              .spawn(ChildProcess.make("true", [], { cwd: "." }))
              .pipe(Effect.flatMap((child) => child.exitCode)),
          ),
        { concurrency: "unbounded" },
      );
    }).pipe(
      Effect.provide(
        ProcessLauncher.layerServer.pipe(
          Layer.provide(SpawnWorker.layerServer),
          Layer.provide(Layer.succeed(HostProcess.Platform, "darwin")),
          Layer.provide(NodeServices.layer),
        ),
      ),
    );

    assert.strictEqual(startedIn.length, 40);
    assert.strictEqual(new Set(startedIn).size, 40);
  }).pipe(Effect.scoped),
);
