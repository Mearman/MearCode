import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as TestClock from "effect/testing/TestClock";

// oxlint-disable effecttsgo/node-builtin-import -- a FIFO needs mkfifo and a writer opened outside the Effect file system.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import * as ServerConfig from "../config.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ServerSecretStore from "./ServerSecretStore.ts";

const layerServerConfig = () =>
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-secret-store-test-" });

const layerServerSecretStore = () => Layer.provide(ServerSecretStore.layer, layerServerConfig());

// Puts the read deadline on the TestClock.
const layerTestReadDeadline = Layer.succeed(
  ServerSecretStore.ReadDeadline,
  Effect.sleep("10 seconds"),
);

// Another process creates the key between the first read and the create.
const layerLostCreateFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    let missed = false;

    return {
      ...fileSystem,
      readFile: (path) => {
        if (missed || !/[\\/]session-signing-key\.bin$/.test(String(path))) {
          return fileSystem.readFile(path);
        }
        missed = true;
        return fileSystem.writeFile(String(path), new Uint8Array(32).fill(7)).pipe(
          Effect.andThen(
            Effect.fail(
              PlatformError.systemError({
                _tag: "NotFound",
                module: "FileSystem",
                method: "readFile",
                pathOrDescriptor: String(path),
                description: "Secret file does not exist yet.",
              }),
            ),
          ),
        );
      },
    } satisfies FileSystem.FileSystem;
  }),
).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const layerLostCreateSecretStore = () =>
  ServerSecretStore.layer.pipe(
    Layer.provide(layerServerConfig()),
    Layer.provideMerge(layerLostCreateFileSystem),
  );

/** A store whose next read of a gated name reads the file at once and answers when released. */
const gatedReads = () => {
  const reads: Array<string> = [];
  const gates = new Map<
    string,
    { readonly held: Deferred.Deferred<void>; readonly release: Deferred.Deferred<void> }
  >();
  const gate = (name: string) => {
    const created = { held: Deferred.makeUnsafe<void>(), release: Deferred.makeUnsafe<void>() };
    gates.set(name, created);
    return created;
  };
  const layerFileSystem = Layer.effect(
    FileSystem.FileSystem,
    Effect.map(FileSystem.FileSystem, (fileSystem): FileSystem.FileSystem => ({
      ...fileSystem,
      readFile: (path) => {
        const name = /([^\\/]+)\.bin$/.exec(String(path))?.[1] ?? "";
        reads.push(name);
        const gated = gates.get(name);
        gates.delete(name);
        if (gated === undefined) return fileSystem.readFile(path);
        return Effect.gen(function* () {
          const exit = yield* Effect.exit(fileSystem.readFile(path));
          yield* Deferred.succeed(gated.held, void 0);
          yield* Deferred.await(gated.release);
          return yield* exit;
        });
      },
    })),
  ).pipe(Layer.provide(NodeServices.layer));
  const layerWithDefaultDeadline = ServerSecretStore.layer.pipe(
    Layer.provide(layerServerConfig()),
    Layer.provide(layerFileSystem),
  );
  const layer = layerWithDefaultDeadline.pipe(Layer.provide(layerTestReadDeadline));
  return { reads, gate, layer, layerWithDefaultDeadline };
};

const readTag = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error._tag),
  );

// libuv's default. A blocked open() holds one of these threads until a writer appears.
const LIBUV_POOL_SIZE = Number(process.env.UV_THREADPOOL_SIZE ?? 4);

const releaseReaders = (fifoPath: string) => {
  try {
    NodeFS.closeSync(
      NodeFS.openSync(fifoPath, NodeFS.constants.O_WRONLY | NodeFS.constants.O_NONBLOCK),
    );
  } catch {
    // ENXIO: no reader is waiting. ENOENT: the test already replaced the FIFO.
  }
};

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("ServerSecretStore.layer", (it) => {
  it.effect("reuses an existing secret instead of regenerating it", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;

      const first = yield* secretStore.getOrCreateRandom("session-signing-key", 32);
      const second = yield* secretStore.getOrCreateRandom("session-signing-key", 32);

      assert.deepEqual(Array.from(second), Array.from(first));
    }).pipe(Effect.provide(layerServerSecretStore())),
  );

  it.effect("refuses a name that would leave the secrets directory", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;
      const value = new TextEncoder().encode("planted");
      for (const name of ["marker-x/../session-signing-key", "marker-x\\..\\session-signing-key"]) {
        for (const write of [secretStore.create, secretStore.set]) {
          assert.equal((yield* write(name, value).pipe(Effect.flip))._tag, "SecretStoreNameError");
        }
        assert.equal((yield* secretStore.get(name).pipe(Effect.flip))._tag, "SecretStoreNameError");
        assert.equal(
          (yield* secretStore.remove(name).pipe(Effect.flip))._tag,
          "SecretStoreNameError",
        );
      }
      assert.isTrue(Option.isNone(yield* secretStore.get("session-signing-key")));
    }).pipe(Effect.provide(layerServerSecretStore())),
  );

  it.effect("replaces an empty persisted secret with a fresh random one", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;
      yield* secretStore.set("session-signing-key", new Uint8Array());

      const secret = yield* secretStore.getOrCreateRandom("session-signing-key", 32);
      const persisted = yield* secretStore.get("session-signing-key");

      assert.equal(secret.byteLength, 32);
      assert.deepEqual(Array.from(Option.getOrThrow(persisted)), Array.from(secret));
    }).pipe(Effect.provide(layerServerSecretStore())),
  );

  it.effect("returns the persisted secret when another creator wins the race", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;

      const secret = yield* secretStore.getOrCreateRandom("session-signing-key", 32);

      assert.deepEqual(Array.from(secret), Array.from(new Uint8Array(32).fill(7)));
    }).pipe(Effect.provide(layerLostCreateSecretStore())),
  );

  it.effect("gives concurrent creators the one persisted secret", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;

      const [first, second] = yield* Effect.all(
        [
          secretStore.getOrCreateRandom("session-signing-key", 32),
          secretStore.getOrCreateRandom("session-signing-key", 32),
        ],
        { concurrency: "unbounded" },
      );
      const persisted = Option.getOrThrow(yield* secretStore.get("session-signing-key"));

      assert.deepEqual(Array.from(first), Array.from(persisted));
      assert.deepEqual(Array.from(second), Array.from(persisted));
    }).pipe(Effect.provide(layerServerSecretStore())),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "a blocked secret gives a typed error, one stuck thread and no new key",
    () =>
      Effect.gen(function* () {
        const secretStore = yield* ServerSecretStore.ServerSecretStore;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { secretsDir } = yield* ServerConfig.ServerConfig;
        const secretPath = path.join(secretsDir, "signing-key.bin");
        const key = new Uint8Array(32).fill(3);
        yield* secretStore.set("unrelated", key);
        NodeChildProcess.execFileSync("mkfifo", [secretPath]);
        yield* Effect.addFinalizer(() => Effect.sync(() => releaseReaders(secretPath)));

        const requests = yield* Effect.forkChild(
          Effect.forEach(
            Array.from({ length: LIBUV_POOL_SIZE * 2 }),
            () => readTag(secretStore.getOrCreateRandom("signing-key", 32)),
            { concurrency: "unbounded" },
          ),
        );
        // Resolves once the read holds the FIFO open. It needs a free pool thread itself.
        yield* Effect.acquireRelease(
          Effect.promise(() => NodeFS.promises.open(secretPath, NodeFS.constants.O_WRONLY)),
          (handle) => Effect.promise(() => handle.close()),
          // Without a free pool thread this never settles, and the test must still be able to fail.
          { interruptible: true },
        );
        assert.deepEqual(Array.from(Option.getOrThrow(yield* secretStore.get("unrelated"))), [
          ...key,
        ]);
        yield* TestClock.adjust("1 minute");

        for (const tag of yield* Fiber.join(requests)) {
          assert.equal(tag, "SecretStoreReadTimeoutError");
        }
        assert.deepEqual((yield* fileSystem.readDirectory(secretsDir)).sort(), [
          "signing-key.bin",
          "unrelated.bin",
        ]);
        assert.isTrue(NodeFS.statSync(secretPath).isFIFO());
      }).pipe(
        Effect.provide(
          ServerSecretStore.layer.pipe(
            Layer.provideMerge(layerServerConfig()),
            Layer.provide(layerTestReadDeadline),
          ),
        ),
      ),
  );

  it.effect("shares one read per name and bounds how many names are read at once", () => {
    const { reads, gate, layer } = gatedReads();
    return Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;
      const first = gate("a");
      const second = gate("b");

      const interrupted = yield* Effect.forkChild(secretStore.get("a"));
      const waiting = yield* Effect.forEach(["a", "b", "c"], (name) =>
        Effect.forkChild(readTag(secretStore.get(name))),
      );
      yield* Deferred.await(first.held);
      yield* Deferred.await(second.held);
      yield* Fiber.interrupt(interrupted);
      assert.deepEqual(reads, ["a", "b"]);
      yield* TestClock.adjust("1 minute");
      for (const fiber of waiting) {
        assert.equal(yield* Fiber.join(fiber), "SecretStoreReadTimeoutError");
      }
      // A name known to be stuck fails at once, without a second read.
      assert.equal(yield* readTag(secretStore.get("a")), "SecretStoreReadTimeoutError");
      assert.deepEqual(reads, ["a", "b"]);

      // One stuck read ends: its slot is free, and the expired read of "c" never started.
      yield* Deferred.succeed(second.release, void 0);
      yield* TestClock.adjust("1 second");
      assert.isTrue(Option.isNone(yield* secretStore.get("c")));
      assert.isTrue(Option.isNone(yield* secretStore.get("b")));
      assert.deepEqual(reads, ["a", "b", "c", "b"]);
      yield* Deferred.succeed(first.release, void 0);
    }).pipe(Effect.provide(layer));
  });

  it.effect("time queued for a slot does not count against the read", () => {
    const { gate, layer } = gatedReads();
    return Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;
      const first = gate("a");
      const second = gate("b");
      const queued = gate("c");

      const others = yield* Effect.forEach(["a", "b"], (name) =>
        Effect.forkChild(Effect.exit(secretStore.get(name))),
      );
      yield* Deferred.await(first.held);
      yield* Deferred.await(second.held);
      const waiting = yield* Effect.forkChild(secretStore.get("c"));
      yield* TestClock.adjust("8 seconds");
      yield* Deferred.succeed(first.release, void 0);
      yield* Deferred.await(queued.held);
      yield* TestClock.adjust("8 seconds");
      yield* Deferred.succeed(queued.release, void 0);

      assert.isTrue(Option.isNone(yield* Fiber.join(waiting)));
      yield* Deferred.succeed(second.release, void 0);
      yield* Effect.forEach(others, Fiber.join);
    }).pipe(Effect.provide(layer));
  });

  it.effect("a caller that waits out timeouts gets the value once the read ends", () => {
    const { gate, layer } = gatedReads();
    return Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;
      const held = gate("a");

      const waiting = yield* Effect.forkChild(
        ServerSecretStore.waitOutReadTimeouts(secretStore.get("a")),
      );
      yield* Deferred.await(held.held);
      yield* TestClock.adjust("30 seconds");
      yield* Deferred.succeed(held.release, void 0);
      yield* TestClock.adjust("1 second");

      assert.isTrue(Option.isNone(yield* Fiber.join(waiting)));
    }).pipe(Effect.provide(layer));
  });

  // Nothing moves the TestClock here, so only a deadline on real time can end this read.
  it.effect("the default read deadline runs on real time", () => {
    const { gate, layerWithDefaultDeadline } = gatedReads();
    return Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;
      const held = gate("a");

      assert.equal(yield* readTag(secretStore.get("a")), "SecretStoreReadTimeoutError");
      yield* Deferred.succeed(held.release, void 0);
    }).pipe(Effect.provide(layerWithDefaultDeadline));
  });

  it.effect("a read after a write does not join a read that began before it", () => {
    const { gate, layer } = gatedReads();
    return Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;
      const held = gate("token");

      const before = yield* Effect.forkChild(secretStore.get("token"));
      yield* Deferred.await(held.held);
      yield* secretStore.set("token", new Uint8Array([1]));
      const after = yield* Effect.forkChild(secretStore.get("token"));
      yield* TestClock.adjust("1 second");
      yield* Deferred.succeed(held.release, void 0);

      assert.isTrue(Option.isNone(yield* Fiber.join(before)));
      assert.deepEqual(Array.from(Option.getOrThrow(yield* Fiber.join(after))), [1]);
    }).pipe(Effect.provide(layer));
  });
});
