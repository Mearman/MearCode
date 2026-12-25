// oxlint-disable effecttsgo/node-builtin-import -- a FIFO needs mkfifo, and its release a synchronous open while the pool may be exhausted.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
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

const Ping = Rpc.make("ping", { success: Schema.String });
const PingGroup = RpcGroup.make(Ping);

it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "reads, compresses and replies to an RPC while the server's probes are stuck in open()",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const directory = yield* fileSystem.makeTempDirectoryScoped();
      const gates: Array<string> = [];
      const makeGate = (gate: string) => {
        NodeChildProcess.execFileSync("mkfifo", [gate]);
        gates.push(gate);
        return gate;
      };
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
      const ordinary = path.join(directory, "ordinary");
      yield* fileSystem.writeFileString(ordinary, "readable");

      const secrets = yield* ServerSecretStore.make;
      for (const name of ["first", "second", "third"]) {
        makeGate(path.join(config.secretsDir, `${name}.bin`));
      }
      const secretReads = yield* Effect.forEach(
        ["first", "second", "third"],
        (name) => secrets.get(name).pipe(Effect.flip),
        { concurrency: "unbounded" },
      ).pipe(Effect.forkChild({ startImmediately: true }));

      // Folder discovery, with `open()` waiting as it does on a privacy-protected folder.
      const discoveries = yield* Effect.forEach(
        [0, 1, 2],
        (index) => {
          const gate = makeGate(path.join(directory, `folder-${index}`));
          return WorkspaceFolders.discoverFolders(path.join(directory, `project-${index}`)).pipe(
            Effect.provideService(FileSystem.FileSystem, {
              ...fileSystem,
              stat: () => fileSystem.stat(ordinary),
              readFileString: () => fileSystem.readFileString(gate),
            }),
            Effect.flip,
          );
        },
        { concurrency: "unbounded" },
      ).pipe(Effect.forkChild({ startImmediately: true }));

      yield* Fiber.join(discoveries);
      yield* Fiber.join(secretReads);

      expect(yield* fileSystem.readFileString(ordinary)).toBe("readable");
      const compressed = yield* Effect.promise(() => NodeUtil.promisify(NodeZlib.gzip)("frame"));
      expect(NodeZlib.gunzipSync(compressed).toString()).toBe("frame");
      const client = yield* RpcTest.makeClient(PingGroup).pipe(
        Effect.provide(
          PingGroup.toLayer({
            ping: () => fileSystem.readFileString(ordinary).pipe(Effect.orDie),
          }),
        ),
      );
      expect(yield* client.ping()).toBe("readable");
    }).pipe(
      Effect.scoped,
      Effect.provideService(ProbeSlots, makeProbeSlots()),
      Effect.provideService(ProbeDeadline, Effect.sleep("300 millis")),
      Effect.provideService(ServerSecretStore.ReadDeadline, Effect.sleep("300 millis")),
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-probe-slots-" }).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
);
