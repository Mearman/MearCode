// oxlint-disable effecttsgo/node-builtin-import -- Spawns a real process that holds the ownership lock.
import * as NodeChildProcess from "node:child_process";
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  DATABASE_MIGRATIONS_FINISHED_MESSAGE,
  DATABASE_MIGRATIONS_STARTED_MESSAGE,
} from "@t3tools/shared/databaseMigrationLog";
import { ownershipCases } from "@t3tools/ssh/testing";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopHomeOwner from "./DesktopHomeOwner.ts";

const withTempHome = <A, E>(
  run: (
    userdata: string,
  ) => Effect.Effect<
    A,
    E,
    DesktopEnvironment.DesktopEnvironment | FileSystem.FileSystem | Path.Path
  >,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-desktop-home-owner-" });
    yield* fs.makeDirectory(`${home}/userdata`, { recursive: true });
    return yield* run(`${home}/userdata`).pipe(
      Effect.provide(
        DesktopEnvironment.layer({
          dirname: "/repo/apps/desktop/src",
          homeDirectory: home,
          platform: "linux",
          processArch: "x64",
          appVersion: "0.0.0",
          appPath: "/repo",
          isPackaged: true,
          resourcesPath: "/missing/resources",
          runningUnderArm64Translation: false,
        }).pipe(
          Layer.provide(
            Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ T3CODE_HOME: home })),
          ),
        ),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer));

describe("DesktopHomeOwner.awaitHomeOwnershipRelease", () => {
  it.effect("waits for a shutting-down owner to release the lock, then gives up", () =>
    withTempHome((userdata) =>
      Effect.gen(function* () {
        assert.isTrue(yield* DesktopHomeOwner.awaitHomeOwnershipRelease());

        const lock = new NodeSqlite.DatabaseSync(`${userdata}/server-owner.sqlite`);
        lock.exec("BEGIN EXCLUSIVE;");
        const released = yield* Effect.forkChild(DesktopHomeOwner.awaitHomeOwnershipRelease());
        yield* TestClock.adjust("5 seconds");
        lock.close();
        yield* TestClock.adjust("1 second");
        assert.isTrue(yield* Fiber.join(released));

        const held = new NodeSqlite.DatabaseSync(`${userdata}/server-owner.sqlite`);
        held.exec("BEGIN EXCLUSIVE;");
        const owned = yield* Effect.forkChild(DesktopHomeOwner.awaitHomeOwnershipRelease());
        yield* TestClock.adjust("1 minute");
        assert.isFalse(yield* Fiber.join(owned));
        held.close();
      }),
    ),
  );
});

type OwnerTopology = "on its own" | "below a wrapper" | "left by its wrapper";

// A process holding the ownership lock with the command line the SSH launch script starts. A host
// wrapper passes no signal on to the server below it, and may have ended.
const spawnSshLaunchedOwner = (
  userdata: string,
  topology: OwnerTopology = "on its own",
  launchedBy: "this app" | "a released app" = "this app",
) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const hold = `const db = new (require("node:sqlite").DatabaseSync)(${JSON.stringify(`${userdata}/server-owner.sqlite`)}); db.exec("BEGIN EXCLUSIVE"); process.stdout.write(String(process.pid)); setInterval(() => {}, 1000);`;
      const wrap = `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(hold)}, ...process.argv.slice(1)], { stdio: "inherit" }); setInterval(() => {}, 1000);`;
      const child = NodeChildProcess.spawn(
        process.execPath,
        [
          "-e",
          topology === "on its own" ? hold : wrap,
          "serve",
          "--host",
          "127.0.0.1",
          "--port",
          "3999",
          "--base-dir",
          userdata.slice(0, -"/userdata".length),
          ...(launchedBy === "this app" ? ["--launch-id", "1700000000-1"] : []),
        ],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      const holder = await new Promise<number>((resolve) =>
        child.stdout.once("data", (data) => resolve(Number(String(data)))),
      );
      if (topology === "left by its wrapper") {
        child.kill("SIGKILL");
        await new Promise((resolve) => child.once("exit", resolve));
      }
      return { child, holder };
    }),
    ({ child, holder }) =>
      Effect.sync(() => {
        child.kill("SIGKILL");
        try {
          process.kill(holder, "SIGKILL");
        } catch {}
      }),
  );

describe("DesktopHomeOwner.reclaimHomeFromSshServer", () => {
  it.live("stops only a same-or-older server launched over SSH and holds the launch lock", () =>
    withTempHome((userdata) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const home = userdata.slice(0, -"/userdata".length);
        const { child: owner } = yield* spawnSshLaunchedOwner(userdata);
        const writeRuntime = (serverVersion: string) =>
          fs.writeFileString(
            `${userdata}/server-runtime.json`,
            JSON.stringify({ version: 1, pid: owner.pid, port: 3999, serverVersion }),
          );
        yield* writeRuntime("0.0.0");
        assert.isFalse(yield* DesktopHomeOwner.reclaimHomeFromSshServer());

        yield* fs.makeDirectory(`${home}/ssh-launch/key`, { recursive: true });
        yield* fs.writeFileString(`${home}/ssh-launch/key/managed`, "managed\n");
        yield* fs.writeFileString(`${home}/ssh-launch/key/pid`, `${owner.pid}\n`);
        yield* fs.writeFileString(`${home}/ssh-launch/key/port`, "3999\n");
        yield* writeRuntime("0.0.1");
        assert.isFalse(yield* DesktopHomeOwner.reclaimHomeFromSshServer());
        assert.isNull(owner.exitCode ?? owner.signalCode);

        yield* writeRuntime("0.0.0");
        const launchLock = `${home}/ssh-launch/.launch.lock`;
        const lockRemoved = yield* Deferred.make<void>();
        const reclaimed = yield* DesktopHomeOwner.reclaimHomeFromSshServer().pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            remove: (path, options) =>
              fs
                .remove(path, options)
                .pipe(
                  Effect.tap(() =>
                    path === launchLock ? Deferred.succeed(lockRemoved, undefined) : Effect.void,
                  ),
                ),
          }),
        );
        assert.isTrue(reclaimed);
        if (owner.signalCode === null) {
          yield* Effect.promise(() => new Promise((resolve) => owner.once("exit", resolve)));
        }
        assert.strictEqual(owner.signalCode, "SIGTERM");
        assert.strictEqual(yield* fs.readFileString(launchLock), `${process.pid}\n`);

        const backend = new NodeSqlite.DatabaseSync(`${userdata}/server-owner.sqlite`);
        backend.exec("BEGIN EXCLUSIVE;");
        yield* Deferred.await(lockRemoved);
        assert.isFalse(yield* fs.exists(launchLock));
        backend.close();
      }).pipe(Effect.scoped),
    ),
  );
});

describe("DesktopHomeOwner.reclaimHomeFromSshServer without a runtime record", () => {
  it.live("stops a server launched over SSH only once its time to start has run out", () =>
    withTempHome((userdata) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const launchDir = `${userdata.slice(0, -"/userdata".length)}/ssh-launch/key`;
        const { child: owner } = yield* spawnSshLaunchedOwner(userdata);
        yield* fs.makeDirectory(launchDir, { recursive: true });
        yield* fs.writeFileString(`${launchDir}/managed`, "managed\n");
        yield* fs.writeFileString(`${launchDir}/pid`, `${owner.pid}\n`);
        yield* fs.writeFileString(`${launchDir}/server-id`, `${owner.pid} 1700000000-1\n`);
        const refuses = (start: string) =>
          Effect.gen(function* () {
            yield* fs.writeFileString(`${launchDir}/starting`, `${start}\n`);
            assert.isFalse(yield* DesktopHomeOwner.reclaimHomeFromSshServer(), start);
            assert.isNull(owner.exitCode ?? owner.signalCode);
          });
        yield* refuses(`${owner.pid} 0.0.0 0`);
        // A newer server, or one that is upgrading, may have changed the database.
        yield* refuses(`${owner.pid} 0.0.1 0 timed-out`);
        yield* refuses(`${owner.pid} - 0 timed-out`);
        const log = `${launchDir}/server.log`;
        yield* fs.writeFileString(log, `${DATABASE_MIGRATIONS_STARTED_MESSAGE}\n`);
        yield* refuses(`${owner.pid} 0.0.0 0 timed-out`);

        yield* fs.writeFileString(
          log,
          `${DATABASE_MIGRATIONS_STARTED_MESSAGE}\n${DATABASE_MIGRATIONS_FINISHED_MESSAGE}\n`,
        );
        assert.isTrue(yield* DesktopHomeOwner.reclaimHomeFromSshServer());
        if (owner.signalCode === null) {
          yield* Effect.promise(() => new Promise((resolve) => owner.once("exit", resolve)));
        }
        assert.strictEqual(owner.signalCode, "SIGKILL");
      }).pipe(Effect.scoped),
    ),
  );

  it.live("lets a server that answers while the launch lock is taken shut down", () =>
    withTempHome((userdata) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const home = userdata.slice(0, -"/userdata".length);
        const launchDir = `${home}/ssh-launch/key`;
        const { child: owner } = yield* spawnSshLaunchedOwner(userdata);
        yield* fs.makeDirectory(launchDir, { recursive: true });
        yield* fs.writeFileString(`${launchDir}/managed`, "managed\n");
        yield* fs.writeFileString(`${launchDir}/pid`, `${owner.pid}\n`);
        yield* fs.writeFileString(`${launchDir}/server-id`, `${owner.pid} 1700000000-1\n`);
        yield* fs.writeFileString(`${launchDir}/starting`, `${owner.pid} 0.0.0 0 timed-out\n`);
        const runtime = JSON.stringify({
          version: 1,
          pid: owner.pid,
          port: 3999,
          serverVersion: "0.0.0",
        });
        const reclaimed = yield* DesktopHomeOwner.reclaimHomeFromSshServer().pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            writeFileString: (file, contents, options) =>
              (file === `${home}/ssh-launch/.launch.lock`
                ? fs.writeFileString(`${userdata}/server-runtime.json`, runtime)
                : Effect.void
              ).pipe(Effect.andThen(fs.writeFileString(file, contents, options))),
          }),
        );
        assert.isTrue(reclaimed);
        if (owner.signalCode === null) {
          yield* Effect.promise(() => new Promise((resolve) => owner.once("exit", resolve)));
        }
        assert.strictEqual(owner.signalCode, "SIGTERM");
      }).pipe(Effect.scoped),
    ),
  );

  // The states of a recorded server in docs/internals/05_remote.md.
  const recordedStates: ReadonlyArray<{
    readonly state: string;
    readonly start?: string;
    readonly published?: string;
    readonly upgrading?: boolean;
    readonly reclaims: boolean;
  }> = [
    { state: "starting", start: "0.0.0 0", reclaims: false },
    { state: "out of time", start: "0.0.0 0 timed-out", reclaims: true },
    { state: "out of time and newer", start: "0.0.1 0 timed-out", reclaims: false },
    { state: "upgrading", start: "0.0.0 0 timed-out", upgrading: true, reclaims: false },
    { state: "answered", published: "0.0.0", reclaims: true },
    {
      state: "answered late",
      start: "0.0.0 0 timed-out",
      published: "0.0.0",
      reclaims: true,
    },
    { state: "answered and newer", published: "0.0.1", reclaims: false },
  ];
  it.live.each(
    recordedStates.flatMap((row) =>
      (["on its own", "below a wrapper", "left by its wrapper"] as const).map((topology) => ({
        ...row,
        topology,
      })),
    ),
  )(
    "takes the home from a server that is $state, $topology: $reclaims",
    ({ start, published, upgrading = false, reclaims, topology }) =>
      withTempHome((userdata) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const launchDir = `${userdata.slice(0, -"/userdata".length)}/ssh-launch/key`;
          const { child, holder } = yield* spawnSshLaunchedOwner(userdata, topology);
          yield* fs.makeDirectory(launchDir, { recursive: true });
          yield* fs.writeFileString(`${launchDir}/managed`, "managed\n");
          yield* fs.writeFileString(`${launchDir}/pid`, `${child.pid}\n`);
          yield* fs.writeFileString(`${launchDir}/port`, "3999\n");
          yield* fs.writeFileString(`${launchDir}/server-id`, `${child.pid} 1700000000-1\n`);
          if (start !== undefined) {
            yield* fs.writeFileString(`${launchDir}/starting`, `${child.pid} ${start}\n`);
          }
          if (upgrading) {
            yield* fs.writeFileString(
              `${launchDir}/server.log`,
              `${DATABASE_MIGRATIONS_STARTED_MESSAGE}\n`,
            );
          }
          if (published !== undefined) {
            yield* fs.writeFileString(
              `${userdata}/server-runtime.json`,
              JSON.stringify({ version: 1, pid: holder, port: 3999, serverVersion: published }),
            );
          }
          // The home is free only once the server is gone, whatever happened to its wrapper.
          assert.equal(yield* DesktopHomeOwner.reclaimHomeFromSshServer(), reclaims);
        }).pipe(Effect.scoped),
      ),
  );

  it.live.each(["this app", "a released app"] as const)(
    "does not take a live server of %s for the dead one of another connection",
    (launchedBy) =>
      withTempHome((userdata) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const launches = `${userdata.slice(0, -"/userdata".length)}/ssh-launch`;
          const { child, holder } = yield* spawnSshLaunchedOwner(
            userdata,
            "on its own",
            launchedBy,
          );
          const gone = NodeChildProcess.spawnSync(process.execPath, ["-e", ""]).pid;
          const record = (key: string, files: Record<string, string>) =>
            Effect.gen(function* () {
              yield* fs.makeDirectory(`${launches}/${key}`, { recursive: true });
              for (const [name, contents] of Object.entries(files)) {
                yield* fs.writeFileString(`${launches}/${key}/${name}`, `${contents}\n`);
              }
            });
          // Both had the same home and port. Only the dead one ran out of time to start.
          yield* record("dead", {
            managed: "managed",
            pid: `${gone}`,
            port: "3999",
            "server-id": `${gone} 1700000000-2`,
            starting: `${gone} 0.0.0 0 timed-out`,
          });
          yield* record("live", {
            managed: "managed",
            pid: `${child.pid}`,
            port: "3999",
            ...(launchedBy === "this app"
              ? { "server-id": `${child.pid} 1700000000-1`, starting: `${child.pid} 0.0.0 0` }
              : {}),
          });
          assert.isFalse(yield* DesktopHomeOwner.reclaimHomeFromSshServer());
          assert.doesNotThrow(() => process.kill(holder, 0));
          assert.isNull(child.exitCode ?? child.signalCode);
        }).pipe(Effect.scoped),
      ),
  );

  it.live.each([
    { state: "still starting", published: false },
    { state: "that has answered", published: true },
  ])(
    "takes the home from a server $state that a released app launched over this app's record: $published",
    ({ published }) =>
      withTempHome((userdata) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const launchDir = `${userdata.slice(0, -"/userdata".length)}/ssh-launch/key`;
          const { child, holder } = yield* spawnSshLaunchedOwner(
            userdata,
            "on its own",
            "a released app",
          );
          yield* fs.makeDirectory(launchDir, { recursive: true });
          yield* fs.writeFileString(`${launchDir}/managed`, "managed\n");
          yield* fs.writeFileString(`${launchDir}/pid`, `${child.pid}\n`);
          yield* fs.writeFileString(`${launchDir}/port`, "3999\n");
          // Left from the server before it, which had the same PID and ran out of time.
          yield* fs.writeFileString(`${launchDir}/server-id`, `${child.pid} 1700000000-2\n`);
          yield* fs.writeFileString(`${launchDir}/starting`, `${child.pid} 0.0.0 0 timed-out\n`);
          if (published) {
            yield* fs.writeFileString(
              `${userdata}/server-runtime.json`,
              JSON.stringify({ version: 1, pid: holder, port: 3999, serverVersion: "0.0.0" }),
            );
          }
          assert.equal(yield* DesktopHomeOwner.reclaimHomeFromSshServer(), published);
        }).pipe(Effect.scoped),
      ),
  );
});

describe("DesktopHomeOwner.sshServerProcesses", () => {
  it.each(ownershipCases)("finds the server of a record with $name", ({ processes, records }) => {
    const names = [...Object.keys(processes), "gone"];
    const pidOf = (name: string) => names.indexOf(name) + 2;
    const running = Object.entries(processes).map(([name, process]) => {
      const { launchId, elsewhere, extraArgument } = process;
      const server = DesktopHomeOwner.parseSshServe(
        [
          "node /opt/t3 serve --host 127.0.0.1",
          `--port ${elsewhere === "port" ? "3999" : "3773"}`,
          `--base-dir ${elsewhere === "home" ? "/home/me/.t3-dev" : "/home/me/.t3"}`,
          ...(launchId === undefined ? [] : [`--launch-id ${launchId}`]),
          ...(extraArgument === true ? ["--log-level debug"] : []),
        ].join(" "),
      );
      assert.isDefined(server);
      return { pid: pidOf(name), ...server };
    });
    const parents = new Map(
      Object.entries(processes).map(([name, { below }]) => [
        pidOf(name),
        below === undefined ? 1 : pidOf(below),
      ]),
    );
    const written = records.map((record, index) => ({
      pid: pidOf(record.pid),
      writtenAt: index,
      port: "3773",
      launchId: record.launchId,
    }));
    for (const [index, record] of written.entries()) {
      const found = DesktopHomeOwner.sshServerProcesses(
        record,
        written.filter((other) => other !== record),
        "/home/me/.t3",
        running,
        parents,
      );
      // Of a server without an ID, this app takes only the recorded process.
      const server = (records[index]?.server ?? []).filter(
        (name) => processes[name]?.launchId !== undefined || pidOf(name) === record.pid,
      );
      assert.deepEqual(found.toSorted(), server.map(pidOf).toSorted(), records[index]?.key);
    }
  });
});

describe("DesktopHomeOwner.awaitHomeAvailable", () => {
  it.live("reclaims a server launched over SSH that records itself while startup waits", () =>
    withTempHome((userdata) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const home = userdata.slice(0, -"/userdata".length);
        const runtimePath = `${userdata}/server-runtime.json`;
        const { child: owner } = yield* spawnSshLaunchedOwner(userdata);
        yield* fs.makeDirectory(`${home}/ssh-launch/key`, { recursive: true });
        yield* fs.writeFileString(`${home}/ssh-launch/key/managed`, "managed\n");
        yield* fs.writeFileString(`${home}/ssh-launch/key/pid`, `${owner.pid}\n`);
        yield* fs.writeFileString(`${home}/ssh-launch/key/port`, "3999\n");
        const runtime = JSON.stringify({
          version: 1,
          pid: owner.pid,
          port: 3999,
          serverVersion: "0.0.0",
        });

        // The server writes its runtime metadata only after the first reclaim attempt found none.
        const available = yield* DesktopHomeOwner.awaitHomeAvailable().pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            readFileString: (file, encoding) =>
              fs
                .readFileString(file, encoding)
                .pipe(
                  Effect.tapError(() =>
                    file === runtimePath ? fs.writeFileString(runtimePath, runtime) : Effect.void,
                  ),
                ),
          }),
        );
        assert.isTrue(available);
        if (owner.signalCode === null) {
          yield* Effect.promise(() => new Promise((resolve) => owner.once("exit", resolve)));
        }
        assert.strictEqual(owner.signalCode, "SIGTERM");
      }).pipe(Effect.scoped),
    ),
  );
});

describe("DesktopHomeOwner.homeOwnedMessage", () => {
  it("gives a background service owner a stop command that names the T3 home", () => {
    const message = DesktopHomeOwner.homeOwnedMessage(
      Option.some({ pid: 24684, port: 3773, serviceManaged: true, serverVersion: "0.1.16" }),
      "C:\\Users\\me\\.t3",
    );
    assert.match(message, /t3 service uninstall --base-dir \S+/);
    assert.include(message, 't3 service uninstall --base-dir "C:\\Users\\me\\.t3"');
  });

  it("names a known home when no owner is recorded, and stays generic when the home is unknown", () => {
    assert.include(
      DesktopHomeOwner.unknownHomeOwnerMessage("/home/me/.t3"),
      '`--base-dir "/home/me/.t3"`',
    );
    assert.notInclude(DesktopHomeOwner.unknownHomeOwnerMessage(null), '--base-dir "');
  });
});
