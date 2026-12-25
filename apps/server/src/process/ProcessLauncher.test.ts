// oxlint-disable effecttsgo/node-builtin-import -- counts event-loop turns with Node's own queue.
import * as NodeTimers from "node:timers";

import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProcessLauncher from "./ProcessLauncher.ts";

it.live.each(["darwin", "win32"] as const)(
  "starts at most one process in each event-loop turn on %s",
  (platform) =>
    Effect.gen(function* () {
      let turn = 0;
      let counting = true;
      const count = () => {
        turn++;
        if (counting) NodeTimers.setImmediate(count);
      };
      NodeTimers.setImmediate(count);
      yield* Effect.addFinalizer(() => Effect.sync(() => void (counting = false)));

      const startedIn: number[] = [];
      const recording = ChildProcessSpawner.make(() =>
        Effect.suspend(() => {
          startedIn.push(turn);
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
            Layer.provide(Path.layer),
          ),
        ),
      );

      // A request waiting for the loop is answered between any two starts.
      assert.strictEqual(startedIn.length, commands.length);
      assert.strictEqual(new Set(startedIn).size, commands.length);
    }).pipe(Effect.scoped),
);
