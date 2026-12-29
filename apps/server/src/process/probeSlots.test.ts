// oxlint-disable effecttsgo/node-builtin-import -- a FIFO needs mkfifo, and its release a synchronous open while the pool may be exhausted.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ScannerFiles from "../project/ScannerFiles.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as NativeTelemetryClient from "../resourceTelemetry/NativeTelemetryClient.ts";
import { checkFolderAccess } from "../workspace/folderAccess.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as BlockedPaths from "./blockedPaths.ts";
import { boundLookups, dieStalled } from "./boundedFiles.ts";
import { makeIsolatedFiles } from "./isolatedFiles.ts";
import * as NonBlockingSpawner from "./NonBlockingSpawner.ts";
import { makeProbeSlots, ProbeDeadline, ProbeSlots, probeWithDeadline } from "./probeSlots.ts";

const stalled = Effect.fail("stalled" as const);

// Only that there is an answer matters.
const folderInfo = {} as FileSystem.File.Info;

/** A file system error as Effect gives it for a Node error it has no tag for. */
const nodeError = (code: string) =>
  PlatformError.systemError({
    _tag: "Unknown",
    module: "FileSystem",
    method: "readDirectory",
    pathOrDescriptor: "/srv/share",
    cause: Object.assign(new Error(code), { code }),
  });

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
    // Lets the detached calls start.
    yield* TestClock.adjust(0);
    expect(started).toBe(3);
    yield* Effect.forEach(fibers, Fiber.interrupt);
    const late = yield* probeWithDeadline("path", never, stalled).pipe(
      Effect.flip,
      Effect.provideService(ProbeDeadline, Effect.void),
    );
    expect(late).toBe("stalled");
    yield* TestClock.adjust(0);
    expect(started).toBe(3);
  }).pipe(Effect.provideService(ProbeSlots, makeProbeSlots()));
});

it.effect("gives up on a stuck kind while the other kind keeps releasing", () =>
  Effect.gen(function* () {
    const stuck = yield* Effect.forEach([1, 2], () =>
      probeWithDeadline("path", Effect.never, stalled).pipe(
        Effect.forkChild({ startImmediately: true }),
      ),
    );
    const waiting = yield* probeWithDeadline("path", Effect.void, stalled).pipe(
      Effect.flip,
      Effect.forkChild({ startImmediately: true }),
    );
    for (let round = 0; round < 3; round++) {
      yield* probeWithDeadline("secret", Effect.void, stalled);
      yield* TestClock.adjust("1 second");
    }
    expect(yield* Fiber.join(waiting)).toBe("stalled");
    yield* Effect.forEach(stuck, Fiber.interrupt);
  }).pipe(
    Effect.provideService(ProbeSlots, makeProbeSlots()),
    Effect.provideService(ProbeDeadline, Effect.sleep("1 second")),
  ),
);

it.effect("lists a stalled folder from its deadline until it answers", () => {
  const blockedPaths = BlockedPaths.makeBlockedPaths();
  const listed = () => blockedPaths.current().map(({ path, cause }) => `${cause} ${path}`);
  return Effect.gen(function* () {
    const answered = yield* Deferred.make<void>();
    const probe = yield* probeWithDeadline(
      "path",
      Deferred.await(answered),
      stalled,
      "/srv/share/project",
    ).pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));
    yield* TestClock.adjust(0);
    expect(listed()).toEqual([]);
    yield* TestClock.adjust("1 second");
    yield* Fiber.join(probe);
    expect(listed()).toEqual(["stalled /srv/share/project"]);
    // The same dead mount stops a wider read: one fix, so one entry.
    const recovered = blockedPaths.report({
      path: "/srv/share",
      operation: "check-disk",
      cause: "stalled",
    });
    expect(listed()).toEqual(["stalled /srv/share"]);
    recovered.clear();
    yield* Deferred.succeed(answered, undefined);
    yield* TestClock.adjust(0);
    expect(listed()).toEqual([]);
  }).pipe(
    Effect.provideService(ProbeSlots, makeProbeSlots()),
    Effect.provideService(ProbeDeadline, Effect.sleep("1 second")),
    Effect.provideService(BlockedPaths.BlockedPaths, blockedPaths),
  );
});

it.effect.each([
  { ending: "it can be read", recover: Effect.void },
  { ending: "it is gone", recover: Effect.fail(nodeError("ENOENT")) },
])("keeps a stalled folder listed through a mount's errors until $ending", ({ recover }) => {
  const blockedPaths = BlockedPaths.makeBlockedPaths();
  const causes = () => blockedPaths.current().map(({ cause }) => cause);
  let answer: Effect.Effect<void, PlatformError.PlatformError> = Effect.fail(nodeError("EIO"));
  const answered = Deferred.makeUnsafe<void>();
  return Effect.gen(function* () {
    const probe = yield* probeWithDeadline(
      "path",
      Deferred.await(answered).pipe(Effect.andThen(Effect.suspend(() => answer))),
      stalled,
      "/srv/share",
    ).pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));
    yield* TestClock.adjust("1 second");
    yield* Fiber.join(probe);
    expect(causes()).toEqual(["stalled"]);
    const { since } = blockedPaths.current()[0]!;
    yield* Deferred.succeed(answered, undefined);
    yield* TestClock.adjust(0);
    expect(causes()).toEqual(["stalled"]);
    answer = Effect.fail(nodeError("ETIMEDOUT"));
    yield* TestClock.adjust("15 seconds");
    expect(causes()).toEqual(["stalled"]);
    expect(blockedPaths.current()[0]!.since).toBe(since);
    answer = recover;
    yield* TestClock.adjust("15 seconds");
    expect(causes()).toEqual([]);
  }).pipe(
    Effect.provideService(ProbeSlots, makeProbeSlots()),
    Effect.provideService(ProbeDeadline, Effect.sleep("1 second")),
    Effect.provideService(BlockedPaths.BlockedPaths, blockedPaths),
    Effect.provideService(BlockedPaths.RecheckDelay, Effect.sleep("15 seconds")),
  );
});

it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "lists what a mount answers with an error, for every kind of probe, until it is back",
  () => {
    const blockedPaths = BlockedPaths.makeBlockedPaths();
    const listed = (operations: ReadonlyArray<string>) =>
      BlockedPaths.changes(blockedPaths).pipe(
        Stream.filter(
          (blocked) =>
            blocked.length === operations.length &&
            blocked.every(({ operation }) => operations.includes(operation)),
        ),
        Stream.runHead,
        Effect.timeout("20 seconds"),
      );
    let mounted = false;
    const due = Deferred.makeUnsafe<void>();
    const whenMounted = <A, R>(call: Effect.Effect<A, PlatformError.PlatformError, R>) =>
      Effect.suspend(() => (mounted ? call : Effect.fail(nodeError("EIO"))));
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped();
      const share = path.join(directory, "share");
      yield* fileSystem.makeDirectory(share);
      const onShare: FileSystem.FileSystem = {
        ...fileSystem,
        readDirectory: (target, options) => whenMounted(fileSystem.readDirectory(target, options)),
        readDirectoryEntries: (target) => whenMounted(fileSystem.readDirectoryEntries(target)),
        readFile: (target) => whenMounted(fileSystem.readFile(target)),
      };

      yield* checkFolderAccess(share, Effect.succeed(true)).pipe(
        Effect.provideService(FileSystem.FileSystem, onShare),
      );
      yield* listed(["read-folder"]);

      const secrets = yield* ServerSecretStore.make.pipe(
        Effect.provideService(FileSystem.FileSystem, onShare),
      );
      yield* Effect.flip(secrets.get("token"));
      yield* listed(["read-folder", "read-secret"]);

      const work = path.join(directory, "work");
      yield* fileSystem.makeDirectory(work);
      const access = NonBlockingSpawner.AccessProbe.defaultValue();
      yield* ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
        spawner.exitCode(ChildProcess.make("true", [], { cwd: work })),
      ).pipe(
        Effect.provide(NonBlockingSpawner.layer),
        Effect.provideService(NonBlockingSpawner.AccessProbe, (target, mode) =>
          !mounted && target.toString() === work
            ? Promise.reject(Object.assign(new Error("EIO"), { code: "EIO" }))
            : access(target, mode),
        ),
        Effect.flip,
      );
      yield* listed(["read-folder", "read-secret", "start-process"]);

      const probes = HostResources.HostSystemProbes.defaultValue();
      const hostResources = yield* HostResources.HostResources.pipe(
        Effect.provide(
          HostResources.layer.pipe(
            Layer.provide(NativeTelemetryClient.layerTest()),
            Layer.provide(
              Layer.succeed(HostResources.HostSystemProbes, {
                ...probes,
                statfs: (target) =>
                  mounted
                    ? probes.statfs(target)
                    : Promise.reject(Object.assign(new Error("EIO"), { code: "EIO" })),
              }),
            ),
          ),
        ),
      );
      yield* hostResources.read;
      yield* listed(["read-folder", "read-secret", "start-process", "check-disk"]);

      mounted = true;
      yield* Deferred.succeed(due, undefined);
      yield* listed([]);
    }).pipe(
      Effect.scoped,
      Effect.provideService(ProbeSlots, makeProbeSlots()),
      Effect.provideService(BlockedPaths.BlockedPaths, blockedPaths),
      Effect.provideService(BlockedPaths.RecheckDelay, Deferred.await(due)),
      // Only there does the spawner check paths itself.
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-mount-errors-" }).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    );
  },
);

it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "leaves room for healthy folders and secrets when the rechecks of a dead mount hang",
  () => {
    let hanging = 0;
    const asked = new Set<string>();
    const hung = Deferred.makeUnsafe<void>();
    // Answers with an error once, and never again: a mount whose server went away for good.
    const errorThenHang = (target: string): Promise<never> => {
      if (!asked.has(target)) {
        asked.add(target);
        return Promise.reject(Object.assign(new Error("EIO"), { code: "EIO" }));
      }
      hanging += 1;
      Deferred.doneUnsafe(hung, Effect.void);
      return new Promise(() => {});
    };
    let rounds = 0;
    const manyRounds = Deferred.makeUnsafe<void>();
    const recheckDelay = Effect.suspend(() => {
      rounds += 1;
      if (rounds === 100) Deferred.doneUnsafe(manyRounds, Effect.void);
      return rounds < 100 ? Effect.yieldNow : Effect.never;
    });
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped();
      const work = path.join(directory, "work");
      const healthy = path.join(directory, "healthy");
      yield* fileSystem.makeDirectory(work);
      yield* fileSystem.makeDirectory(healthy);
      const access = NonBlockingSpawner.AccessProbe.defaultValue();
      yield* ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
        spawner.exitCode(ChildProcess.make("true", [], { cwd: work })),
      ).pipe(
        Effect.provide(NonBlockingSpawner.layer),
        Effect.provideService(NonBlockingSpawner.AccessProbe, (target, mode) =>
          target.toString() === work ? errorThenHang(work) : access(target, mode),
        ),
        Effect.flip,
      );
      const hostResources = yield* HostResources.HostResources.pipe(
        Effect.provide(
          HostResources.layer.pipe(
            Layer.provide(NativeTelemetryClient.layerTest()),
            Layer.provide(
              Layer.succeed(HostResources.HostSystemProbes, {
                ...HostResources.HostSystemProbes.defaultValue(),
                statfs: (target) => errorThenHang(target),
              }),
            ),
          ),
        ),
      );
      yield* hostResources.read;
      yield* Deferred.await(manyRounds);

      expect(hanging).toBe(1);
      expect(
        yield* probeWithDeadline("path", fileSystem.exists(healthy), stalled, healthy).pipe(
          Effect.provideService(ProbeDeadline, Effect.never),
        ),
      ).toBe(true);
      const secrets = yield* ServerSecretStore.make;
      expect(Option.isNone(yield* secrets.get("absent"))).toBe(true);
    }).pipe(
      Effect.scoped,
      Effect.provideService(ProbeSlots, makeProbeSlots()),
      Effect.provideService(ProbeDeadline, Deferred.await(hung)),
      Effect.provideService(BlockedPaths.BlockedPaths, BlockedPaths.makeBlockedPaths()),
      Effect.provideService(BlockedPaths.RecheckDelay, recheckDelay),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-dead-rechecks-" }).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    );
  },
);

it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "lists a broken PATH folder once, however many commands are looked up in it",
  () => {
    const blockedPaths = BlockedPaths.makeBlockedPaths();
    let loops = 0;
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const commands = path.join(yield* fileSystem.makeTempDirectoryScoped(), "bin");
      yield* fileSystem.makeDirectory(commands);
      for (const name of ["first", "second"]) {
        const command = path.join(commands, name);
        yield* fileSystem.writeFileString(command, "#!/bin/sh\n");
        yield* fileSystem.chmod(command, 0o755);
        yield* ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
          spawner.exitCode(
            ChildProcess.make(name, [], { env: { PATH: `${commands}/:/usr/bin:/bin` } }),
          ),
        ).pipe(
          Effect.provide(NonBlockingSpawner.layer),
          Effect.provideService(NonBlockingSpawner.AccessProbe, (target) =>
            target.toString().startsWith(commands)
              ? Promise.reject(Object.assign(new Error("EIO"), { code: "EIO" }))
              : Promise.resolve(),
          ),
          Effect.exit,
        );
      }
      expect(blockedPaths.current().map((blocked) => blocked.path)).toEqual([commands]);
      expect(loops).toBe(1);
    }).pipe(
      Effect.scoped,
      Effect.provideService(ProbeSlots, makeProbeSlots()),
      Effect.provideService(BlockedPaths.BlockedPaths, blockedPaths),
      Effect.provideService(
        BlockedPaths.RecheckDelay,
        Effect.suspend(() => {
          loops += 1;
          return Effect.never;
        }),
      ),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provide(NodeServices.layer),
    );
  },
);

it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "names each broken command of a healthy PATH folder until that command works",
  () => {
    const blockedPaths = BlockedPaths.makeBlockedPaths();
    const broken = new Set(["first", "second"]);
    const due = Deferred.makeUnsafe<void>();
    let rounds = 0;
    const listed = (count: number) =>
      BlockedPaths.changes(blockedPaths).pipe(
        Stream.filter((blocked) => blocked.length === count),
        Stream.runHead,
        Effect.timeout("20 seconds"),
        Effect.map((blocked) => Option.getOrThrow(blocked).map((entry) => entry.path)),
      );
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const commands = path.join(yield* fileSystem.makeTempDirectoryScoped(), "bin");
      yield* fileSystem.makeDirectory(commands);
      for (const name of ["first", "second"]) {
        const command = path.join(commands, name);
        yield* fileSystem.writeFileString(command, "#!/bin/sh\n");
        yield* fileSystem.chmod(command, 0o755);
        yield* ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
          spawner.exitCode(ChildProcess.make(name, [], { env: { PATH: commands } })),
        ).pipe(
          Effect.provide(NonBlockingSpawner.layer),
          Effect.provideService(NonBlockingSpawner.AccessProbe, (target) =>
            broken.has(path.basename(target.toString()))
              ? Promise.reject(Object.assign(new Error("EIO"), { code: "EIO" }))
              : Promise.resolve(),
          ),
          Effect.exit,
        );
      }
      expect(yield* listed(2)).toEqual([
        path.join(commands, "first"),
        path.join(commands, "second"),
      ]);
      broken.delete("first");
      yield* Deferred.succeed(due, undefined);
      expect(yield* listed(1)).toEqual([path.join(commands, "second")]);
    }).pipe(
      Effect.scoped,
      Effect.provideService(ProbeSlots, makeProbeSlots()),
      Effect.provideService(BlockedPaths.BlockedPaths, blockedPaths),
      Effect.provideService(
        BlockedPaths.RecheckDelay,
        // One recheck for each command.
        Effect.suspend(() => (++rounds <= 2 ? Deferred.await(due) : Effect.never)),
      ),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provide(NodeServices.layer),
    );
  },
);

it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "names the PATH folder or the command, whichever one hangs",
  () => {
    const blockedPaths = BlockedPaths.makeBlockedPaths();
    const listed = (paths: ReadonlyArray<string>) =>
      BlockedPaths.changes(blockedPaths).pipe(
        Stream.filter((blocked) => blocked.map(({ path }) => path).join() === paths.join()),
        Stream.runHead,
        Effect.timeout("20 seconds"),
      );
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const commands = path.join(yield* fileSystem.makeTempDirectoryScoped(), "bin");
      const command = path.join(commands, "tool");
      yield* fileSystem.makeDirectory(commands);
      yield* fileSystem.writeFileString(command, "#!/bin/sh\n");
      yield* fileSystem.chmod(command, 0o755);
      for (const hanging of [commands, command]) {
        const asked = yield* Deferred.make<void>();
        const answer = Promise.withResolvers<void>();
        yield* Effect.addFinalizer(() => Effect.sync(() => answer.resolve()));
        yield* ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
          spawner.exitCode(ChildProcess.make("tool", [], { env: { PATH: commands } })),
        ).pipe(
          Effect.provide(NonBlockingSpawner.layer),
          Effect.provideService(NonBlockingSpawner.AccessProbe, async (target) => {
            if (path.resolve(target.toString()) !== hanging) return;
            Deferred.doneUnsafe(asked, Effect.void);
            await answer.promise;
          }),
          // It passes once the call that hangs is under way.
          Effect.provideService(ProbeDeadline, Deferred.await(asked)),
          Effect.exit,
          Effect.timeout("20 seconds"),
        );
        yield* listed([hanging]);
        answer.resolve();
        yield* listed([]);
      }
    }).pipe(
      Effect.scoped,
      Effect.provideService(ProbeSlots, makeProbeSlots()),
      Effect.provideService(BlockedPaths.BlockedPaths, blockedPaths),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provide(NodeServices.layer),
    );
  },
);

it.effect("lists a folder whose macOS prompt is refused, until access is given", () => {
  const blockedPaths = BlockedPaths.makeBlockedPaths();
  const listed = () => blockedPaths.current().map(({ path, cause }) => `${cause} ${path}`);
  let access: "asking" | "refused" | "given" = "asking";
  const answered = Deferred.makeUnsafe<void>();
  // What Node reports for a privacy refusal, which Effect does not tag as a permission error.
  const refused = nodeError("EPERM");
  const readDirectoryEntries = () =>
    (access === "asking" ? Deferred.await(answered) : Effect.void).pipe(
      Effect.andThen(
        Effect.suspend(() => (access === "given" ? Effect.succeed([]) : Effect.fail(refused))),
      ),
    );
  return Effect.gen(function* () {
    const check = yield* checkFolderAccess("/Users/me/Documents/app", Effect.succeed(true)).pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    yield* TestClock.adjust("1 second");
    yield* Fiber.join(check);
    expect(listed()).toEqual(["stalled /Users/me/Documents/app"]);
    access = "refused";
    yield* Deferred.succeed(answered, undefined);
    yield* TestClock.adjust(0);
    expect(listed()).toEqual(["privacy /Users/me/Documents/app"]);
    yield* TestClock.adjust("15 seconds");
    expect(listed()).toEqual(["privacy /Users/me/Documents/app"]);
    access = "given";
    yield* TestClock.adjust("15 seconds");
    expect(listed()).toEqual([]);
  }).pipe(
    Effect.scoped,
    Effect.provideService(ProbeSlots, makeProbeSlots()),
    Effect.provideService(ProbeDeadline, Effect.sleep("1 second")),
    Effect.provideService(BlockedPaths.BlockedPaths, blockedPaths),
    Effect.provideService(BlockedPaths.RecheckDelay, Effect.sleep("15 seconds")),
    Effect.provideService(HostProcess.Platform, "darwin"),
    Effect.provide(
      FileSystem.layerNoop({ readDirectoryEntries, stat: () => Effect.succeed(folderInfo) }),
    ),
  );
});

it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "finds the repositories of a healthy project while dead folders hold the server's slots",
  () => {
    const slots = makeProbeSlots();
    const blockedPaths = BlockedPaths.makeBlockedPaths();
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.realPath(yield* fileSystem.makeTempDirectoryScoped());
      const healthy = path.join(directory, "healthy");
      yield* fileSystem.makeDirectory(path.join(healthy, "api", ".git"), { recursive: true });
      const helper = makeIsolatedFiles({
        executable: process.execPath,
        isExecutable: false,
        environment: process.env,
      });
      yield* Effect.addFinalizer(() => Effect.sync(helper.close));
      slots.useIsolated(helper);

      const expired = yield* Deferred.make<void>();
      const dead = yield* Effect.forEach(["/dead/one", "/dead/two"], (target) =>
        probeWithDeadline("path", Effect.never, stalled, target).pipe(
          Effect.flip,
          Effect.provideService(ProbeDeadline, Deferred.await(expired)),
          Effect.forkChild({ startImmediately: true }),
        ),
      );
      yield* Deferred.succeed(expired, undefined);
      yield* Effect.forEach(dead, Fiber.join);
      expect(slots.blocked("path")).toBe(true);

      const discover = WorkspaceFolders.discoverFolders(healthy).pipe(
        Effect.map((folders) => folders.map((folder) => folder.name)),
        Effect.provideService(ProbeDeadline, Effect.never),
      );
      expect(yield* discover).toEqual(["api"]);

      // A folder that hangs in the helper fails its own caller, and holds up nobody else there.
      const gate = path.join(directory, "gate");
      NodeChildProcess.execFileSync("mkfifo", [gate]);
      const lookups = boundLookups(fileSystem);
      const hung = yield* lookups
        .readFileString(gate)
        .pipe(Effect.flip, Effect.provideService(ProbeDeadline, Effect.void));
      expect(hung.reason._tag).toBe("TimedOut");
      expect(blockedPaths.current().map((blocked) => blocked.path)).toContain(gate);
      expect(yield* discover).toEqual(["api"]);
      const missing = yield* lookups
        .stat(path.join(directory, "missing"))
        .pipe(Effect.flip, Effect.provideService(ProbeDeadline, Effect.never));
      expect(missing.reason._tag).toBe("NotFound");
    }).pipe(
      Effect.scoped,
      Effect.provideService(ProbeSlots, slots),
      Effect.provideService(BlockedPaths.BlockedPaths, blockedPaths),
      Effect.provide(NodeServices.layer),
    );
  },
);

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("the helper process", () => {
  /** A helper for `slots` that one call past its deadline sends the others to. */
  const useHelper = Effect.fnUntraced(function* (
    slots: ProbeSlots,
    host: Partial<Parameters<typeof makeIsolatedFiles>[0]> = {},
    slotCount?: number,
  ) {
    const helper = makeIsolatedFiles(
      {
        executable: process.execPath,
        isExecutable: false,
        environment: process.env,
        ...host,
      },
      slotCount,
    );
    yield* Effect.addFinalizer(() => Effect.sync(helper.close));
    slots.useIsolated(helper);
    yield* probeWithDeadline("path", Effect.never, stalled, "/dead").pipe(
      Effect.flip,
      Effect.provideService(ProbeDeadline, Effect.void),
    );
    return helper;
  });
  const alone = <A, E, R>(test: (slots: ProbeSlots) => Effect.Effect<A, E, R>) => {
    const slots = makeProbeSlots();
    return test(slots).pipe(
      Effect.scoped,
      Effect.provideService(ProbeSlots, slots),
      Effect.provideService(BlockedPaths.BlockedPaths, BlockedPaths.makeBlockedPaths()),
      Effect.provide(NodeServices.layer),
    );
  };

  it.live.each([
    // Node is no build of this program, so it exits without an answer.
    { helper: "exits", script: undefined, executable: process.execPath },
    { helper: "never answers", script: "#!/bin/sh\nexec sleep 60\n", executable: "" },
    // Node throws for this path instead of emitting an error.
    { helper: "cannot be spawned", script: undefined, executable: "helper\0" },
  ])("asks for healthy folders here when the helper $helper", ({ script, executable }) =>
    alone((slots) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const file = path.join(yield* fileSystem.makeTempDirectoryScoped(), "helper");
        if (script !== undefined) {
          yield* fileSystem.writeFileString(file, script);
          yield* fileSystem.chmod(file, 0o755);
        }
        yield* useHelper(slots, {
          isExecutable: true,
          executable: script === undefined ? executable : file,
        });
        const found = boundLookups(fileSystem)
          .exists(process.cwd())
          .pipe(Effect.provideService(ProbeDeadline, Effect.never));
        expect(yield* found).toBe(true);
      }),
    ),
  );

  it.live("never passes for an answer when it dies during a lookup", () =>
    alone((slots) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const gate = path.join(yield* fileSystem.makeTempDirectoryScoped(), "gate");
        NodeChildProcess.execFileSync("mkfifo", [gate]);
        const helper = yield* useHelper(slots);
        const asked = yield* Deferred.make<void>();
        slots.useIsolated({
          ...helper,
          run: (call) =>
            helper.run((calls) => Effect.andThen(Deferred.succeed(asked, undefined), call(calls))),
        });
        const lookup = yield* boundLookups(fileSystem, dieStalled)
          .readFileString(gate)
          .pipe(
            Effect.orElseSucceed(() => "read as missing"),
            Effect.catchDefect((defect) => Effect.succeed(String(defect))),
            Effect.provideService(ProbeDeadline, Effect.never),
            Effect.forkChild({ startImmediately: true }),
          );
        yield* Deferred.await(asked);
        process.kill(helper.pid()!, "SIGKILL");
        expect(yield* Fiber.join(lookup)).toContain("did not answer");
        expect(helper.slots.anyOverdue()).toBe(false);
      }),
    ),
  );

  it.live("is replaced once calls that hang fill it", () =>
    alone((slots) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* fileSystem.makeTempDirectoryScoped();
        const helper = yield* useHelper(slots, {}, 2);
        const lookups = boundLookups(fileSystem);
        for (const name of ["one", "two"]) {
          const gate = path.join(directory, name);
          NodeChildProcess.execFileSync("mkfifo", [gate]);
          yield* lookups
            .readFileString(gate)
            .pipe(Effect.flip, Effect.provideService(ProbeDeadline, Effect.sleep("3 seconds")));
        }
        expect(helper.slots.blocked("path")).toBe(true);
        const full = helper.pid();
        expect(
          yield* lookups.exists(directory).pipe(Effect.provideService(ProbeDeadline, Effect.never)),
        ).toBe(true);
        expect(helper.pid()).not.toBe(full);
        expect(helper.slots.anyOverdue()).toBe(false);
      }),
    ),
  );
});

const Ping = Rpc.make("ping", { success: Schema.String });
const PingGroup = RpcGroup.make(Ping);

it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "reads, compresses and replies to an RPC while the server's probes are stuck in open()",
  () => {
    // Every deadline: completed by the test once the probes are under way.
    const expired = Deferred.makeUnsafe<void>();
    const deadline = Deferred.await(expired);
    const blockedPaths = BlockedPaths.makeBlockedPaths();
    return Effect.gen(function* () {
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
      let diskGates = 0;
      const makeGateOnce = () => makeGate(path.join(directory, `disk-${diskGates++}`));
      const ordinary = path.join(directory, "ordinary");
      yield* fileSystem.writeFileString(ordinary, "readable");

      // A launch in a folder whose check never returns.
      const dead = path.join(directory, "dead");
      yield* fileSystem.makeDirectory(dead);
      const deadGate = makeGate(path.join(directory, "spawn"));
      const defaultAccess = NonBlockingSpawner.AccessProbe.defaultValue();
      const deadChecked = Promise.withResolvers<void>();
      const probeAccess: typeof defaultAccess = (target, mode) => {
        if (target.toString() !== dead) return defaultAccess(target, mode);
        deadChecked.resolve();
        return NodeFS.promises.open(deadGate, "r").then((file) => file.close());
      };
      const launch = (cwd: string) =>
        ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
          spawner.exitCode(ChildProcess.make("true", [], { cwd })),
        ).pipe(
          Effect.provide(NonBlockingSpawner.layer),
          Effect.provideService(NonBlockingSpawner.AccessProbe, probeAccess),
        );
      const deadLaunch = yield* launch(dead).pipe(
        Effect.flip,
        Effect.forkChild({ startImmediately: true }),
      );
      // First in, so that it holds a slot rather than queueing for one.
      yield* Effect.promise(() => deadChecked.promise);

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

      // Disk probes, the scanner's helper and, where it checks paths itself, the spawner.
      const hostResources = yield* HostResources.HostResources.pipe(
        Effect.provide(
          HostResources.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(HostProcess.Platform, "linux"),
                Layer.succeed(HostResources.HostSystemProbes, {
                  realpath: (target) => Promise.resolve(target),
                  statfs: () =>
                    NodeFS.promises.open(makeGateOnce(), "r").then(() => {
                      throw new Error("released");
                    }),
                  totalmem: () => 4 * 1024 ** 3,
                  freemem: () => 2 * 1024 ** 3,
                  loadavg: () => [0, 0, 0],
                  availableParallelism: () => 4,
                  cpus: () => [],
                }),
                NativeTelemetryClient.layerTest(),
                Layer.succeed(
                  ChildProcessSpawner.ChildProcessSpawner,
                  ChildProcessSpawner.make(() => Effect.die("spawned")),
                ),
              ),
            ),
          ),
        ),
      );
      const disks = yield* hostResources.read.pipe(Effect.forkChild({ startImmediately: true }));

      const helper = ScannerFiles.makeHelperClient({
        executable: process.execPath,
        isExecutable: false,
        environment: process.env,
        startDeadlineMs: 30_000,
        platform: HostProcess.Platform.defaultValue(),
        blockedPaths,
      });
      yield* Effect.addFinalizer(() => Effect.sync(helper.close));
      const scannerRead = yield* ScannerFiles.makeFileSystem(helper, fileSystem)
        .readFileString(makeGate(path.join(directory, "scanner")))
        .pipe(
          Effect.flip,
          Effect.provideService(ScannerFiles.AnswerDeadline, deadline),
          Effect.forkChild({ startImmediately: true }),
        );

      yield* Deferred.succeed(expired, undefined);
      yield* Fiber.join(secretReads);
      yield* Fiber.join(discoveries);
      yield* Fiber.join(deadLaunch);
      yield* Fiber.join(disks);
      yield* Fiber.join(scannerRead);
      // One for each of the three slots and one for the scanner, once its path was asked for too.
      // Folders, secrets and disks that only waited for a slot are not listed.
      const operations = (yield* BlockedPaths.changes(blockedPaths).pipe(
        Stream.filter((blocked) => blocked.length === 4),
        Stream.runHead,
        Effect.timeout("20 seconds"),
        Effect.map(Option.getOrThrow),
      )).map(({ operation }) => operation);
      expect(operations).toEqual(expect.arrayContaining(["start-process", "find-sessions"]));
      // Dead calls hold every slot, so this launch skips its check rather than queueing.
      expect(yield* launch(directory)).toBe(0);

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
      Effect.provideService(BlockedPaths.BlockedPaths, blockedPaths),
      Effect.provideService(ProbeDeadline, deadline),
      Effect.provideService(ServerSecretStore.ReadDeadline, deadline),
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-probe-slots-" }).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    );
  },
);
