// oxlint-disable effecttsgo/node-builtin-import -- Probes the server's native SQLite ownership lock and an SSH-launched server's command line.
import * as NodeChildProcess from "node:child_process";
import * as NodeSqlite from "node:sqlite";
import * as NodeUtil from "node:util";

import { isRunningDatabaseMigrations } from "@t3tools/shared/databaseMigrationLog";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Electron from "electron";
import { msg } from "gt-i18n";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { m } from "../i18n/messages.ts";
import { BACKEND_QUIT_STOP_TIMEOUT } from "./DesktopBackendManager.ts";
import { PRODUCT_IDENTITY } from "@t3tools/shared/productIdentity";

// The fields of the server's `server-runtime.json` that identify the owner of a T3 home.
const HomeOwnerRuntimeState = Schema.Struct({
  pid: Schema.Int,
  port: Schema.Int,
  serviceManaged: Schema.optional(Schema.Boolean),
  serverVersion: Schema.optional(Schema.String),
});
export type HomeOwner = typeof HomeOwnerRuntimeState.Type;

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

const decodeHomeOwner = Schema.decodeUnknownOption(Schema.fromJsonString(HomeOwnerRuntimeState));

/** Signal 0 only probes existence; EPERM still means alive. */
const isProcessAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
};

/**
 * Whether a server holds the T3 home's ownership lock (an exclusive transaction on
 * `server-owner.sqlite`). A read-only read is refused with SQLITE_BUSY only while it is held.
 */
export const isHomeOwnershipLocked = Effect.fn("DesktopHomeOwner.isHomeOwnershipLocked")(
  function* () {
    const path = yield* Path.Path;
    const { stateDir } = yield* DesktopEnvironment.DesktopEnvironment;
    const lockPath = path.join(stateDir, "server-owner.sqlite");
    return yield* Effect.sync(() => {
      try {
        const db = new NodeSqlite.DatabaseSync(lockPath, { readOnly: true });
        try {
          db.exec("PRAGMA busy_timeout = 0");
          db.prepare("SELECT count(*) FROM sqlite_master").get();
          return false;
        } finally {
          db.close();
        }
      } catch (cause) {
        // Anything but SQLITE_BUSY (a missing file included) leaves the decision to the backend.
        return cause instanceof Error && "errcode" in cause && cause.errcode === 5;
      }
    });
  },
);

// A quitting app's backend holds the lock until it exits, which can outlast the relaunch of an update.
const HOME_OWNERSHIP_RELEASE_GRACE = Duration.sum(BACKEND_QUIT_STOP_TIMEOUT, Duration.seconds(3));
const HOME_OWNERSHIP_RELEASE_POLL_INTERVAL = Duration.millis(250);

/** Whether the ownership lock is free, or frees within the grace a shutting-down server needs. */
export const awaitHomeOwnershipRelease = Effect.fn("DesktopHomeOwner.awaitHomeOwnershipRelease")(
  function* () {
    while (yield* isHomeOwnershipLocked()) {
      yield* Effect.sleep(HOME_OWNERSHIP_RELEASE_POLL_INTERVAL);
    }
    return true;
  },
  Effect.timeoutOrElse({
    duration: HOME_OWNERSHIP_RELEASE_GRACE,
    orElse: () => Effect.succeed(false),
  }),
);

/** The live server recorded as owning the desktop's T3 home. Only call once the ownership lock is known held: a live PID alone may be reused. */
export const readLiveHomeOwner = Effect.fn("DesktopHomeOwner.readLiveHomeOwner")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* DesktopEnvironment.DesktopEnvironment;
  const raw = yield* fs
    .readFileString(path.join(stateDir, "server-runtime.json"))
    .pipe(Effect.option);
  return Option.flatMap(raw, decodeHomeOwner).pipe(
    Option.filter((owner) => isProcessAlive(owner.pid)),
  );
});

/**
 * The live owner once it has recorded itself. A starting server takes the lock first and writes its
 * record only when it serves HTTP, so a missing record under a held lock is given the grace to appear.
 */
export const awaitLiveHomeOwner = Effect.fn("DesktopHomeOwner.awaitLiveHomeOwner")(function* () {
  const deadline =
    (yield* Clock.currentTimeMillis) + Duration.toMillis(HOME_OWNERSHIP_RELEASE_GRACE);
  while (true) {
    const owner = yield* readLiveHomeOwner();
    if (
      Option.isSome(owner) ||
      (yield* Clock.currentTimeMillis) >= deadline ||
      !(yield* isHomeOwnershipLocked())
    ) {
      return owner;
    }
    yield* Effect.sleep(HOME_OWNERSHIP_RELEASE_POLL_INTERVAL);
  }
});

const SSH_LAUNCH_LOCK_WAIT = Duration.seconds(10);
const SSH_LAUNCH_LOCK_HOLD = Duration.minutes(2);

// How the SSH launch script in packages/ssh starts a server. A host wrapper can add arguments.
const SSH_LAUNCHED_SERVE =
  / serve --host 127\.0\.0\.1 --port (?<port>\d+) --base-dir (?<home>.+?)(?= --[a-z]|$)/u;
// Released apps' scripts pass no ID.
const SSH_LAUNCH_ID = / --launch-id (?<id>[\d-]+)(?= |$)/u;

interface SshServeProcess {
  readonly pid: number;
  readonly port: string;
  readonly home: string;
  readonly launchId: string | undefined;
}

/** Undefined if the arguments are not those of a server that the SSH launch script started. */
export const parseSshServe = (args: string): Omit<SshServeProcess, "pid"> | undefined => {
  const { port, home } = SSH_LAUNCHED_SERVE.exec(args)?.groups ?? {};
  if (port === undefined || home === undefined) return undefined;
  return { port, home, launchId: SSH_LAUNCH_ID.exec(args)?.groups?.id };
};

/** What `<home>/ssh-launch/<key>/` says of a server that an app on another machine launched. */
interface SshServerRecord {
  readonly pid: number;
  /** When the PID was written. */
  readonly writtenAt: number;
  readonly port: string;
  /** Undefined in the record of a released app, or if it was written for another PID. */
  readonly launchId: string | undefined;
}

/**
 * The live processes of a recorded server, by the rule under "States of a server launched over SSH"
 * in docs/internals/05_remote.md, which the scripts in packages/ssh follow too. Of a server without
 * a launch ID it is only the recorded process. `others` are the other managed records, `processes`
 * serve `home`, and `parents` has the parent of every process.
 */
export const sshServerProcesses = (
  record: SshServerRecord,
  others: ReadonlyArray<SshServerRecord>,
  home: string,
  processes: ReadonlyArray<SshServeProcess>,
  parents: ReadonlyMap<number, number>,
): ReadonlyArray<number> => {
  const withId = (id: string) =>
    processes.flatMap((process) => (process.launchId === id ? process.pid : []));
  const own = record.launchId === undefined ? [] : withId(record.launchId);
  if (own.length > 0) return own;
  const recorded = processes.find((process) => process.pid === record.pid);
  if (recorded === undefined) return [];
  const { launchId } = recorded;
  if (record.launchId !== undefined && launchId !== undefined) return [];
  if (recorded.port !== record.port || recorded.home !== home) return [];
  const isBelow = (pid: number, ancestor: number) => {
    const seen = new Set<number>();
    for (let up = parents.get(pid); up !== undefined && !seen.has(up); up = parents.get(up)) {
      if (up === ancestor) return true;
      seen.add(up);
    }
    return false;
  };
  const isTaken = others.some((other) => {
    if (launchId !== undefined && other.launchId === launchId) return true;
    if (other.writtenAt <= record.writtenAt) return false;
    if (other.pid === record.pid) return true;
    const process = processes.find(({ pid }) => pid === other.pid);
    return (
      process !== undefined &&
      process.launchId === launchId &&
      process.port === recorded.port &&
      process.home === recorded.home &&
      (launchId !== undefined ||
        isBelow(process.pid, recorded.pid) ||
        isBelow(recorded.pid, process.pid))
    );
  });
  if (isTaken) return [];
  return launchId === undefined ? [recorded.pid] : withId(launchId);
};

/** Every process with its parent, and those that run a server as the SSH launch script starts it. */
const listProcesses = Effect.tryPromise({
  try: () =>
    execFile("ps", ["-A", "-ww", "-o", "pid=", "-o", "ppid=", "-o", "args="], {
      maxBuffer: 64 * 1024 * 1024,
    }),
  catch: () => undefined,
}).pipe(
  Effect.match({
    onFailure: () => "",
    onSuccess: ({ stdout }) => stdout,
  }),
  Effect.map((stdout) => {
    const parents = new Map<number, number>();
    const servers: Array<SshServeProcess> = [];
    for (const line of stdout.split("\n")) {
      const [, pid, parent, args] = /^\s*(\d+)\s+(\d+)\s(.*)$/u.exec(line) ?? [];
      if (args === undefined) continue;
      parents.set(Number(pid), Number(parent));
      const server = parseSshServe(args.trimEnd());
      if (server !== undefined) servers.push({ pid: Number(pid), ...server });
    }
    return { parents, servers };
  }),
);

/** The servers that T3 Code apps on other machines launched over SSH, from `<home>/ssh-launch/<key>/`. */
const readSshServers = Effect.fn("DesktopHomeOwner.readSshServers")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { baseDir } = yield* DesktopEnvironment.DesktopEnvironment;
  const launchDir = path.join(baseDir, "ssh-launch");
  const read = (file: string) =>
    fs.readFileString(path.join(launchDir, file)).pipe(
      Effect.map((text) => text.trim()),
      Effect.orElseSucceed(() => ""),
    );
  const resolve = (home: string) => fs.realPath(home).pipe(Effect.orElseSucceed(() => home));
  const { parents, servers } = yield* listProcesses;
  const processes = yield* Effect.forEach(servers, (process) =>
    Effect.map(resolve(process.home), (home) => ({ ...process, home })),
  );
  const home = yield* resolve(baseDir);
  const records: Array<SshServerRecord & { readonly key: string }> = [];
  for (const key of yield* fs.readDirectory(launchDir).pipe(Effect.orElseSucceed(() => []))) {
    if ((yield* read(path.join(key, "managed"))) !== "managed") continue;
    const pid = yield* read(path.join(key, "pid"));
    const writtenAt = yield* fs.stat(path.join(launchDir, key, "pid")).pipe(
      Effect.map(({ mtime }) => Option.match(mtime, { onNone: () => 0, onSome: Number })),
      Effect.orElseSucceed(() => 0),
    );
    const [idPid, id] = (yield* read(path.join(key, "server-id"))).split(" ");
    records.push({
      key,
      pid: Number(pid),
      writtenAt,
      port: yield* read(path.join(key, "port")),
      launchId: idPid === pid && id ? id : undefined,
    });
  }
  return yield* Effect.forEach(
    records,
    Effect.fnUntraced(function* (record) {
      const { key, pid, launchId } = record;
      const own = sshServerProcesses(
        record,
        records.filter((other) => other !== record),
        home,
        processes,
        parents,
      );
      const [startPid, version, , state] = (yield* read(path.join(key, "starting"))).split(" ");
      // The file comes after the ID, so with a server that has another one or none it is left from
      // the server before.
      const timedOut =
        launchId !== undefined &&
        processes.some((process) => own.includes(process.pid) && process.launchId === launchId) &&
        startPid === `${pid}` &&
        state === "timed-out" &&
        !isRunningDatabaseMigrations(yield* read(path.join(key, "server.log")));
      return {
        pid,
        processes: own,
        /** The version of a server that ran out of time to start, "-" when it is not a release. */
        timedOutVersion: timedOut ? version : undefined,
      };
    }),
  );
});

/**
 * The server launched over SSH that this app may stop: the recorded owner unless it is newer, since
 * it may have migrated the database past this app, or, with no owner recorded, one that never
 * finished starting in the time the launch script gives it, unless that is newer or upgrading.
 */
const findYieldingSshServer = Effect.fn("DesktopHomeOwner.findYieldingSshServer")(function* () {
  const { appVersion } = yield* DesktopEnvironment.DesktopEnvironment;
  const owner = Option.getOrUndefined(yield* readLiveHomeOwner());
  if (
    owner !== undefined &&
    (owner.serviceManaged === true ||
      owner.serverVersion === undefined ||
      compareSemverVersions(owner.serverVersion, appVersion) > 0)
  ) {
    return undefined;
  }
  for (const server of yield* readSshServers()) {
    if (owner === undefined) {
      const version = server.timedOutVersion;
      if (version === undefined || version === "-") continue;
      if (compareSemverVersions(version, appVersion) > 0) continue;
    } else if (!server.processes.includes(owner.pid)) {
      continue;
    }
    if (server.processes.length === 0) continue;
    return {
      pid: server.pid,
      processes: server.processes,
      neverStarted: owner === undefined,
    };
  }
  return undefined;
});

/**
 * Stops a server that another machine's T3 Code app launched over SSH on this home, so this app
 * can own it. That app restarts its server through the launch script, which waits on the launch
 * lock held here until this app's backend owns the home, and then adopts that backend instead.
 */
export const reclaimHomeFromSshServer = Effect.fn("DesktopHomeOwner.reclaimHomeFromSshServer")(
  function* () {
    if (!(yield* isHomeOwnershipLocked())) return false;
    const candidate = yield* findYieldingSshServer();
    if (candidate === undefined) return false;

    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { baseDir } = yield* DesktopEnvironment.DesktopEnvironment;
    const lockPath = path.join(baseDir, "ssh-launch", ".launch.lock");
    const lockContents = `${process.pid}\n`;
    const takeLock = fs.writeFileString(lockPath, lockContents, { flag: "wx" }).pipe(
      // oxlint-disable-next-line t3code/no-unbounded-retry -- lock wait while another launch holds the lock; the SSH_LAUNCH_LOCK_WAIT timeout where takeLock runs ends it
      Effect.retry(Schedule.spaced("250 millis")),
    );
    const releaseLock = fs.readFileString(lockPath).pipe(
      Effect.flatMap((contents) => (contents === lockContents ? fs.remove(lockPath) : Effect.void)),
      Effect.ignore,
    );
    const locked = yield* takeLock.pipe(
      Effect.timeoutOption(SSH_LAUNCH_LOCK_WAIT),
      Effect.map(Option.isSome),
    );
    if (!locked) return false;
    yield* Effect.addFinalizer(() => releaseLock);
    // While this waited, a launch may have replaced that server, or it may have answered and now
    // needs to shut down instead of being killed.
    const server = yield* findYieldingSshServer();
    if (server === undefined || server.pid !== candidate.pid) {
      yield* releaseLock;
      return false;
    }

    yield* Effect.logInfo("stopping a server launched over SSH to use this T3 home", server);
    yield* Effect.forEach(
      server.processes,
      (pid) =>
        Effect.try({
          // A server stuck while starting may never act on SIGTERM, and it has no work to save.
          try: () => process.kill(pid, server.neverStarted ? "SIGKILL" : "SIGTERM"),
          catch: () => undefined,
        }).pipe(Effect.ignore),
      { discard: true },
    );
    if (!(yield* awaitHomeOwnershipRelease())) {
      yield* releaseLock;
      return false;
    }
    yield* Effect.gen(function* () {
      while (!(yield* isHomeOwnershipLocked())) {
        yield* Effect.sleep(HOME_OWNERSHIP_RELEASE_POLL_INTERVAL);
      }
    }).pipe(
      Effect.timeoutOption(SSH_LAUNCH_LOCK_HOLD),
      Effect.ensuring(releaseLock),
      Effect.forkScoped,
    );
    return true;
  },
);

/**
 * Whether this app can own its T3 home: the lock frees within the release grace, or its owner is
 * reclaimable from SSH. Reclaim is retried because an SSH server may record itself while we wait.
 */
export const awaitHomeAvailable = Effect.fn("DesktopHomeOwner.awaitHomeAvailable")(function* () {
  const deadline =
    (yield* Clock.currentTimeMillis) + Duration.toMillis(HOME_OWNERSHIP_RELEASE_GRACE);
  while (yield* isHomeOwnershipLocked()) {
    if (yield* reclaimHomeFromSshServer()) return true;
    if ((yield* Clock.currentTimeMillis) >= deadline) return false;
    yield* Effect.sleep(HOME_OWNERSHIP_RELEASE_POLL_INTERVAL);
  }
  return true;
});

/**
 * For a home whose owner is unknown. `baseDir` is the T3 home itself (not its `userdata`), or null
 * when the backend's home is not known here, as for a WSL distro without an absolute T3CODE_HOME.
 */
export const unknownHomeOwnerMessage = (baseDir: string | null): string =>
  baseDir === null
    ? m(
        msg(
          "Another T3 Code server, such as the background service, is using this data directory, or an older background service is set up for it. Stop that server or try `t3 update`. If the older launcher cannot update, run `t3 service uninstall` and optionally reinstall with `t3 service install` from a current CLI. Use `npx t3@latest` if `t3` is missing or outdated, and pass `--base-dir` with the service's T3 home to each command. Then reopen T3 Code. You can also set a separate T3CODE_HOME and pair with the running server.",
        ),
      )
    : m(
        msg`Another T3 Code server, such as the background service, is using this data directory, or an older background service is set up for it. Stop that server or try \`t3 update\`. If the older launcher cannot update, run \`t3 service uninstall\` and optionally reinstall with \`t3 service install\` from a current CLI. Use \`npx t3@latest\` if \`t3\` is missing or outdated, and pass \`${{ flag: `--base-dir "${baseDir}"` }}\` to each command. Then reopen T3 Code. You can also set a separate T3CODE_HOME and pair with the running server.`,
      );

/** `baseDir` is the T3 home itself, not its `userdata` state directory. */
export const homeOwnedMessage = (owner: Option.Option<HomeOwner>, baseDir: string): string => {
  const uninstallCommand = `${PRODUCT_IDENTITY.command} service uninstall --base-dir "${baseDir}"`;
  return Option.match(owner, {
    onNone: () => unknownHomeOwnerMessage(baseDir),
    onSome: (owner) => {
      const variables = {
        pid: String(owner.pid),
        port: String(owner.port),
        version: owner.serverVersion ?? "",
      };
      if (owner.serviceManaged) {
        return owner.serverVersion
          ? m(
              msg`The T3 Code background service is using this T3 home (PID ${{ pid: variables.pid }}, port ${{ port: variables.port }}, version ${{ version: variables.version }}). Stop it with \`${{ command: uninstallCommand }}\` and reopen T3 Code. You can also set a separate T3CODE_HOME and pair with the running server.`,
            )
          : m(
              msg`The T3 Code background service is using this T3 home (PID ${{ pid: variables.pid }}, port ${{ port: variables.port }}). Stop it with \`${{ command: uninstallCommand }}\` and reopen T3 Code. You can also set a separate T3CODE_HOME and pair with the running server.`,
            );
      }
      return owner.serverVersion
        ? m(
            msg`Another T3 Code server (for example \`t3 serve\`, or one started over SSH) is using this T3 home (PID ${{ pid: variables.pid }}, port ${{ port: variables.port }}, version ${{ version: variables.version }}). If a T3 Code app on another machine started it over SSH, that app restarts it: remove or disconnect that SSH environment there, or quit that app. Then stop the server, and reopen T3 Code. You can also set a separate T3CODE_HOME and pair with the running server.`,
          )
        : m(
            msg`Another T3 Code server (for example \`t3 serve\`, or one started over SSH) is using this T3 home (PID ${{ pid: variables.pid }}, port ${{ port: variables.port }}). If a T3 Code app on another machine started it over SSH, that app restarts it: remove or disconnect that SSH environment there, or quit that app. Then stop the server, and reopen T3 Code. You can also set a separate T3CODE_HOME and pair with the running server.`,
          );
    },
  });
};

export const TURN_OFF_LOCAL_ENVIRONMENT_RESPONSE = 0;

/** Offers to open without a local server while the background service owns this T3 home. */
export const serviceOwnedHomePrompt = (): Electron.MessageBoxOptions => ({
  type: "warning",
  message: m(msg("Turn off local environment?")),
  detail: m(
    msg(
      "The background service is already running, so T3 Code can't start its own server. The service keeps running, and you can connect to it in Settings → Environments.",
    ),
  ),
  buttons: [m(msg("Turn off and open")), m(msg({ context: "button, quits the app" })`Quit`)],
  defaultId: TURN_OFF_LOCAL_ENVIRONMENT_RESPONSE,
  cancelId: 1,
});
