// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- the helper process is an external runtime boundary.
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  afterCall,
  type BlockedListing,
  BlockedPaths,
  isAtOrBelow,
  type PlaceState,
  stateOfCode,
} from "../process/blockedPaths.ts";
import {
  decodeInfo,
  type encodeInfo,
  type ScannerFileReply,
  type ScannerFileRequest,
} from "./scannerFilesWorker.ts";
import { queryRows } from "./sqliteRows.ts";

/** A path the file system did not answer for in time, or could not be asked about. */
export class ScannerFileStalledError extends Schema.TaggedError<ScannerFileStalledError>()(
  "ScannerFileStalledError",
  { path: Schema.String },
) {
  override get message(): string {
    return `Timed out reading ${this.path}: the file system did not answer.`;
  }
}

/**
 * Set by one scan or import to learn whether any of its reads stalled, since a stalled read
 * otherwise looks like a missing file.
 */
export const StallTracker = Context.Reference<{ stalled: boolean; timeouts: number } | undefined>(
  "t3/project/ScannerFiles/StallTracker",
  { defaultValue: () => undefined },
);

/**
 * Runs one folder's reads on a count of their own, so a dead folder uses up none of the timeouts
 * of the operation that asked. The operation still learns that something stalled.
 */
// Untraced: wraps single reads, once per folder.
export const readApart = Effect.fnUntraced(function* <A, E, R>(effect: Effect.Effect<A, E, R>) {
  const caller = yield* StallTracker;
  const own = { stalled: false, timeouts: 0 };
  const value = yield* effect.pipe(
    Effect.provideService(StallTracker, own),
    Effect.ensuring(
      Effect.sync(() => {
        if (own.stalled && caller !== undefined) caller.stalled = true;
      }),
    ),
  );
  return { value, stalled: own.stalled };
});

/** Completes when the helper has had long enough to answer. Counts real time; tests replace it. */
export const AnswerDeadline = Context.Reference<Effect.Effect<void>>(
  "t3/project/ScannerFiles/AnswerDeadline",
  {
    defaultValue: () =>
      Effect.sleep("5 seconds").pipe(
        Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
      ),
  },
);

/** How long a path that a read timed out on has to answer. Counts real time, as disks do. */
const pathDeadline = Effect.sleep("5 seconds").pipe(
  Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
);

/** The file system of the server's own folders, when the scanner's reads another way. */
export const OwnFileSystem = Context.Reference<FileSystem.FileSystem | undefined>(
  "t3/project/ScannerFiles/OwnFileSystem",
  { defaultValue: () => undefined },
);

class ScannerDatabaseError extends Schema.TaggedError<ScannerDatabaseError>()(
  "ScannerDatabaseError",
  { databasePath: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not query ${this.databasePath}.`;
  }
}

/** The rows of a Codex database; in this process unless the helper replaces it. */
export const DatabaseRows = Context.Reference<
  (
    databasePath: string,
    query: string,
    limit: number,
  ) => Effect.Effect<
    ReadonlyArray<Record<string, unknown>>,
    ScannerDatabaseError | PlatformError.PlatformError
  >
>("t3/project/ScannerFiles/DatabaseRows", {
  defaultValue: () => (databasePath, query, limit) =>
    Effect.try({
      try: () => queryRows(databasePath, query, limit),
      catch: (cause) => new ScannerDatabaseError({ databasePath, cause }),
    }),
});

// A stalled path, and everything below it, is not asked about again for this long.
const STALLED_PATH_RETRY_MS = 5 * 60_000;
const MAX_STALLED_PATHS = 1024;
// After this many reads on one count time out, the rest on it fail without asking.
export const MAX_TIMEOUTS_PER_OPERATION = 3;
// A helper that did not start is not tried again for this long.
const START_RETRY_MS = 60_000;
// A process stuck on a dead mount cannot die until the mount answers, so replacing it has a limit.
const MAX_UNREAPED_HELPERS = 4;
const START_DEADLINE_MS = 30_000;
const IDLE_TIMEOUT_MS = 60_000;
// Each dead path keeps a thread of the process that waits for it, and must not hold up the others.
const PROBER_ENVIRONMENT = { UV_THREADPOOL_SIZE: "64" };

interface Helper {
  readonly process: NodeChildProcess.ChildProcess;
  readonly ready: Promise<boolean>;
  readonly asked: Map<number, (reply: ScannerFileReply | undefined) => void>;
}

// The helper went while it held a read, or the file handle asked about: not the read's own stall.
class HelperReplaced extends Schema.TaggedError<HelperReplaced>()("HelperReplaced", {}) {}

/** A client of one long-lived helper process that is killed and replaced when it stalls. */
export const makeHelperClient = (host: {
  readonly executable: string;
  readonly isExecutable: boolean;
  readonly environment: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly blockedPaths: BlockedPaths;
  readonly startDeadlineMs: number;
}) => {
  // In a bundle import.meta.url is bin.mjs; development and tests use this source module.
  const entry = NodeURL.fileURLToPath(
    new URL(import.meta.url.endsWith(".ts") ? "../bin.ts" : "./bin.mjs", import.meta.url),
  );
  let helper: Helper | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let unreaped = 0;
  let nextId = 0;
  let startFailedAt: number | undefined;
  let closed = false;
  const stalledPaths = new Map<string, number>();

  const start = (extraEnvironment: NodeJS.ProcessEnv = {}): Helper => {
    const child = NodeChildProcess.spawn(
      host.executable,
      [...(host.isExecutable ? [] : [entry]), "__scanner-files"],
      {
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        serialization: "advanced",
        windowsHide: true,
        env: { ...host.environment, ...extraEnvironment, ELECTRON_RUN_AS_NODE: "1" },
      },
    );
    const asked: Helper["asked"] = new Map();
    const ready = Promise.withResolvers<boolean>();
    const startTimer = setTimeout(() => ready.resolve(false), host.startDeadlineMs);
    startTimer.unref();
    const started: Helper = { process: child, ready: ready.promise, asked };
    const ended = () => {
      if (helper === started) helper = undefined;
      if (prober === started) prober = undefined;
      clearTimeout(startTimer);
      ready.resolve(false);
      for (const waiting of asked.values()) waiting(undefined);
      asked.clear();
    };
    child.on("error", ended);
    child.on("exit", ended);
    child.on("message", (message) => {
      const reply = message as ScannerFileReply;
      if ("ready" in reply) {
        clearTimeout(startTimer);
        ready.resolve(true);
        return;
      }
      const waiting = asked.get(reply.id);
      asked.delete(reply.id);
      waiting?.(reply);
      if (helper === started && asked.size === 0) scheduleIdleStop();
    });
    return started;
  };

  const scheduleIdleStop = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      const idle = helper;
      if (idle === undefined || idle.asked.size > 0) return;
      helper = undefined;
      idle.process.disconnect();
    }, IDLE_TIMEOUT_MS);
    idleTimer.unref();
  };

  // Not awaiting the exit: the process may not be able to die yet.
  const replace = (stuck: Helper) => {
    if (helper !== stuck) return;
    helper = undefined;
    unreaped += 1;
    stuck.process.once("exit", () => {
      unreaped -= 1;
    });
    stuck.process.kill("SIGKILL");
    if (stuck.process.connected) stuck.process.disconnect();
    stuck.process.unref();
    for (const waiting of stuck.asked.values()) waiting(undefined);
    stuck.asked.clear();
  };

  const isStalledPath = (path: string, now: number) => {
    for (const [stalled, until] of stalledPaths) {
      if (until <= now) stalledPaths.delete(stalled);
      else if (
        path === stalled ||
        path.startsWith(`${stalled}/`) ||
        path.startsWith(`${stalled}\\`)
      )
        return true;
    }
    return false;
  };

  // A read that timed out went with its helper, and may have been slow rather than stuck: a query
  // that takes long, or a large file. So the path itself is asked for in a helper of its own, which
  // is not killed: an answer that takes until the path works again is what ends the listing.
  let prober: Helper | undefined;
  let proberIdleTimer: ReturnType<typeof setTimeout> | undefined;
  const discardProber = (failed: Helper) => {
    if (prober === failed) prober = undefined;
    failed.process.kill("SIGKILL");
    if (failed.process.connected) failed.process.disconnect();
    failed.process.unref();
  };
  // Kept between the rechecks of a path that answers with an error: each start loads the server.
  const scheduleProberStop = () => {
    clearTimeout(proberIdleTimer);
    proberIdleTimer = setTimeout(() => {
      if (prober !== undefined && prober.asked.size === 0) discardProber(prober);
    }, IDLE_TIMEOUT_MS);
    proberIdleTimer.unref();
  };
  const probing = new Set<string>();
  // Untraced: a recheck repeats it for as long as the path is blocked.
  const touch = Effect.fnUntraced(function* (path: string) {
    if (closed) return "usable" as const;
    const current = (prober ??= start(PROBER_ENVIRONMENT));
    const reply = yield* Effect.callback<ScannerFileReply | undefined>((resume) => {
      const id = nextId++;
      current.asked.set(id, (answer) => resume(Effect.succeed(answer)));
      void current.ready.then((ready) => {
        if (!ready) {
          current.asked.delete(id);
          discardProber(current);
          return resume(Effect.undefined);
        }
        if (current.asked.has(id)) {
          current.process.send({ id, request: { op: "touch", path } }, () => {});
        }
      });
      return Effect.sync(() => void current.asked.delete(id));
    });
    if (current.asked.size === 0) scheduleProberStop();
    if (closed) return "usable" as const;
    if (reply === undefined || "ready" in reply) return "unknown" as const;
    if (!("error" in reply)) return "usable" as const;
    return reply.error.tag === "NotFound"
      ? ("usable" as const)
      : stateOfCode(reply.error.code, host.platform);
  });

  const listIfStuck = Effect.fnUntraced(
    function* (path: string) {
      if ([...probing].some((other) => isAtOrBelow(path, other))) return;
      probing.add(path);
      const place = { path, operation: "find-sessions" as const };
      let listed: BlockedListing | undefined;
      const asked = touch(path);
      const answer = yield* Effect.forkChild(asked, { startImmediately: true });
      const waited = Effect.promise(() => prober?.ready ?? Promise.resolve(false)).pipe(
        Effect.flatMap((ready) => (ready ? pathDeadline : Effect.never)),
        Effect.andThen(
          Effect.sync(() => {
            listed = host.blockedPaths.report({ ...place, cause: "stalled" });
          }),
        ),
        Effect.andThen(Effect.never),
      );
      const state = yield* Effect.raceFirst(Fiber.join(answer), waited);
      // A path that was stuck and is not any more may be read again at once. One that was only slow
      // stays skipped: another slow read would end the helper that others read with.
      const answered = (next: PlaceState) =>
        Effect.sync(() => {
          if (next === "usable") stalledPaths.delete(path);
        });
      yield* Effect.suspend(() => (listed === undefined ? Effect.void : answered(state)));
      yield* afterCall({
        place,
        state,
        listed,
        listsRefusals: false,
        recheck: Effect.tap(asked, answered),
      }).pipe(Effect.provideService(BlockedPaths, host.blockedPaths));
    },
    (effect, path) =>
      Effect.ensuring(
        effect,
        Effect.sync(() => void probing.delete(path)),
      ),
  );

  /** Fails a read of `path` as stalled, and says so to whoever asked. */
  const stalled = (path: string, method: string) =>
    Effect.flatMap(StallTracker, (tracker) => {
      if (tracker !== undefined) tracker.stalled = true;
      return Effect.fail(
        PlatformError.systemError({
          _tag: "TimedOut",
          module: "FileSystem",
          method,
          pathOrDescriptor: path,
          cause: new ScannerFileStalledError({ path }),
        }),
      );
    });

  // Untraced: called once per chunk inside the scanner's traced read.
  const send = Effect.fnUntraced(function* (
    path: string,
    method: string,
    request: ScannerFileRequest,
    owner?: Helper,
    onAsked?: (helper: Helper) => void,
  ) {
    const tracker = yield* StallTracker;
    const deadline = yield* AnswerDeadline;
    const now = yield* Clock.currentTimeMillis;
    if (closed || isStalledPath(path, now)) return yield* stalled(path, method);
    if ((tracker?.timeouts ?? 0) >= MAX_TIMEOUTS_PER_OPERATION) {
      return yield* stalled(path, method);
    }
    if (startFailedAt !== undefined && now - startFailedAt < START_RETRY_MS) {
      return yield* stalled(path, method);
    }
    if (owner === undefined && helper === undefined && unreaped >= MAX_UNREAPED_HELPERS) {
      return yield* stalled(path, method);
    }
    const current = owner ?? (helper ??= start());
    // A handle belongs to the helper that opened it.
    if (current !== helper) return yield* new HelperReplaced();
    onAsked?.(current);
    clearTimeout(idleTimer);
    const id = nextId++;
    const reply = yield* Effect.callback<ScannerFileReply | undefined>((resume) => {
      current.asked.set(id, (answer) => resume(Effect.succeed(answer)));
      void current.ready.then((ready) => {
        if (!ready) {
          startFailedAt = now;
          return replace(current);
        }
        if (current.asked.has(id)) current.process.send({ id, request }, () => {});
      });
      return Effect.sync(() => void current.asked.delete(id));
    }).pipe(
      // Interruptible so that the losing side ends at once inside an acquire or release.
      Effect.interruptible,
      // The deadline covers the read, not the start of the process.
      Effect.raceFirst(
        Effect.promise(() => current.ready).pipe(
          Effect.andThen(deadline),
          Effect.andThen(
            Effect.sync(() => {
              if (stalledPaths.size >= MAX_STALLED_PATHS) {
                stalledPaths.delete(stalledPaths.keys().next().value!);
              }
              stalledPaths.set(path, now + STALLED_PATH_RETRY_MS);
              if (tracker !== undefined) tracker.timeouts += 1;
              // This read stalled; only the others are told the helper went.
              current.asked.delete(id);
              replace(current);
              return "timedOut" as const;
            }),
          ),
          Effect.tap(() => Effect.forkDetach(listIfStuck(path), { startImmediately: true })),
          Effect.interruptible,
        ),
      ),
    );
    if (reply === "timedOut") return yield* stalled(path, method);
    if (reply === undefined || "ready" in reply) return yield* new HelperReplaced();
    if ("error" in reply) {
      return yield* PlatformError.systemError({
        _tag: reply.error.tag,
        module: "FileSystem",
        method: reply.error.method,
        pathOrDescriptor: path,
        description: reply.error.message,
      });
    }
    return reply.value;
  });

  /**
   * Asks the helper. `path` names what is read, for the error and to remember a stall. A read that
   * another one's stall took down with the helper is asked once more of the next.
   */
  const ask = (
    path: string,
    method: string,
    request: ScannerFileRequest,
    onAsked?: (helper: Helper) => void,
  ) => {
    const once = send(path, method, request, undefined, onAsked);
    return once.pipe(
      Effect.catchTags({ HelperReplaced: () => once }),
      Effect.catchTags({ HelperReplaced: () => stalled(path, method) }),
    );
  };

  const close = () => {
    closed = true;
    clearTimeout(idleTimer);
    const current = helper;
    helper = undefined;
    current?.process.kill("SIGKILL");
    clearTimeout(proberIdleTimer);
    if (prober !== undefined) discardProber(prober);
  };

  return {
    ask,
    // Asks about a handle of `owner`, failing with `HelperReplaced` once that helper has gone.
    askOwned: send,
    stalled,
    close,
    current: () => helper,
    pid: () => helper?.process.pid,
  };
};

/**
 * The parts of `FileSystem` the session scanner reads with, answered by the helper. The rest die,
 * so a new read in the scanner cannot quietly run on this process's threads.
 */
export const makeFileSystem = (
  client: ReturnType<typeof makeHelperClient>,
  inProcess: FileSystem.FileSystem,
): FileSystem.FileSystem => {
  const request = <A>(path: string, method: string, message: ScannerFileRequest) =>
    client.ask(path, method, message).pipe(Effect.map((value) => value as A));
  const readFileString = (path: string) =>
    request<string>(path, "readFileString", { op: "readFileString", path });

  const open = Effect.fn("ScannerFiles.open")(function* (path: string) {
    const openHandle = Effect.suspend(() => {
      let owner: ReturnType<typeof client.current>;
      return client
        .ask(path, "open", { op: "open", path }, (helper) => {
          owner = helper;
        })
        .pipe(Effect.map((id) => ({ id: id as number, owner: owner! })));
    });
    const opened = yield* Effect.acquireRelease(
      openHandle.pipe(Effect.map((handle) => ({ handle }))),
      ({ handle }) =>
        client
          .askOwned(path, "close", { op: "close", handle: handle.id }, handle.owner)
          .pipe(Effect.ignore),
    );
    // A handle goes with its helper, which another read's stall replaces: open again, once.
    const onHandle = <A>(method: string, message: (handle: number) => ScannerFileRequest) => {
      const once = Effect.suspend(() =>
        client.askOwned(path, method, message(opened.handle.id), opened.handle.owner),
      );
      return once.pipe(
        Effect.catchTags({
          HelperReplaced: () =>
            openHandle.pipe(
              Effect.tap((handle) => Effect.sync(() => void (opened.handle = handle))),
              Effect.andThen(once),
            ),
        }),
        Effect.catchTags({ HelperReplaced: () => client.stalled(path, method) }),
        Effect.map((value) => value as A),
      );
    };
    let offset = 0n;
    const file: Pick<FileSystem.File, "stat" | "seek" | "readAlloc"> = {
      stat: onHandle<ReturnType<typeof encodeInfo>>("stat", (handle) => ({
        op: "fstat",
        handle,
      })).pipe(Effect.map(decodeInfo)),
      seek: (position, from) =>
        Effect.sync(() => {
          offset = from === "start" ? BigInt(position) : offset + BigInt(position);
          return offset;
        }),
      // Suspended: a stream runs one read effect again and again, each from the latest offset.
      readAlloc: (size) =>
        Effect.suspend(() =>
          onHandle<Uint8Array | null>("readAlloc", (handle) => ({
            op: "read",
            handle,
            offset,
            size: Number(size),
          })),
        ).pipe(
          Effect.map((bytes) => {
            offset += BigInt(bytes?.byteLength ?? 0);
            return Option.fromNullOr(bytes);
          }),
        ),
    };
    return file as FileSystem.File;
  });

  // Every method is replaced by a defect; the ones the scanner uses are then defined below.
  const unsupported: FileSystem.FileSystem = { ...inProcess };
  for (const method of Object.keys(inProcess)) {
    Reflect.set(unsupported, method, () =>
      Effect.die(new Error(`The session scanner's helper does not answer ${method}.`)),
    );
  }

  return {
    ...unsupported,
    stat: (path) =>
      request<ReturnType<typeof encodeInfo>>(path, "stat", { op: "stat", path }).pipe(
        Effect.map(decodeInfo),
      ),
    realPath: (path) => request(path, "realPath", { op: "realPath", path }),
    exists: (path) => request(path, "exists", { op: "exists", path }),
    readDirectory: (path) => request(path, "readDirectory", { op: "readDirectory", path }),
    readDirectoryEntries: (path) =>
      request(path, "readDirectoryEntries", { op: "readDirectoryEntries", path }),
    readFileString,
    open,
    stream: (path) =>
      Stream.unwrap(
        Effect.map(open(path), (file) =>
          Stream.fromPull(
            Effect.succeed(
              file.readAlloc(64 * 1024).pipe(
                Effect.flatMap(
                  Option.match({
                    onNone: () => Effect.fail(Cause.Done()),
                    onSome: (bytes) => Effect.succeed([bytes] as const),
                  }),
                ),
              ),
            ),
          ),
        ),
      ),
  };
};

/**
 * Gives the session scanner a `FileSystem` whose calls run in a helper process, since it reads
 * places that can stop answering and a stuck call in this process keeps a thread for good.
 */
export const layer = Layer.effectContext(
  Effect.gen(function* () {
    const inProcess = yield* FileSystem.FileSystem;
    const client = makeHelperClient({
      executable: yield* HostProcess.ExecutablePath,
      isExecutable: yield* HostProcess.IsExecutable,
      environment: yield* HostProcess.Environment,
      platform: yield* HostProcess.Platform,
      blockedPaths: yield* BlockedPaths,
      startDeadlineMs: START_DEADLINE_MS,
    });
    yield* Effect.addFinalizer(() => Effect.sync(client.close));
    return Context.make(FileSystem.FileSystem, makeFileSystem(client, inProcess)).pipe(
      Context.add(OwnFileSystem, inProcess),
      Context.add(DatabaseRows, (databasePath, query, limit) =>
        client
          .ask(databasePath, "query", { op: "rows", path: databasePath, query, limit })
          .pipe(Effect.map((rows) => rows as ReadonlyArray<Record<string, unknown>>)),
      ),
    );
  }),
);
