// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- the helper process is an external runtime boundary.
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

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
// After this many reads of one operation time out, the rest of it fails without asking.
export const MAX_TIMEOUTS_PER_OPERATION = 3;
// A helper that did not start is not tried again for this long.
const START_RETRY_MS = 60_000;
// A process stuck on a dead mount cannot die until the mount answers, so replacing it has a limit.
const MAX_UNREAPED_HELPERS = 4;
const START_DEADLINE_MS = 30_000;
const IDLE_TIMEOUT_MS = 60_000;

interface Helper {
  readonly process: NodeChildProcess.ChildProcess;
  readonly ready: Promise<boolean>;
  readonly asked: Map<number, (reply: ScannerFileReply | undefined) => void>;
}

/** A client of one long-lived helper process that is killed and replaced when it stalls. */
export const makeHelperClient = (host: {
  readonly executable: string;
  readonly isExecutable: boolean;
  readonly environment: NodeJS.ProcessEnv;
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
  const stalledPaths = new Map<string, number>();

  const start = (): Helper => {
    const child = NodeChildProcess.spawn(
      host.executable,
      [...(host.isExecutable ? [] : [entry]), "__scanner-files"],
      {
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        serialization: "advanced",
        windowsHide: true,
        env: { ...host.environment, ELECTRON_RUN_AS_NODE: "1" },
      },
    );
    const asked: Helper["asked"] = new Map();
    const ready = Promise.withResolvers<boolean>();
    const startTimer = setTimeout(() => ready.resolve(false), START_DEADLINE_MS);
    startTimer.unref();
    const started: Helper = { process: child, ready: ready.promise, asked };
    const ended = () => {
      if (helper === started) helper = undefined;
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

  /** Asks the helper. `path` names what is read, for the error and to remember a stall. */
  // Untraced: called once per chunk inside the scanner's traced read.
  const ask = Effect.fnUntraced(function* (
    path: string,
    method: string,
    request: ScannerFileRequest,
    owner?: Helper,
    onAsked?: (helper: Helper) => void,
  ) {
    const tracker = yield* StallTracker;
    const deadline = yield* AnswerDeadline;
    const now = yield* Clock.currentTimeMillis;
    const stalled = Effect.suspend(() => {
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
    if (isStalledPath(path, now)) return yield* stalled;
    if ((tracker?.timeouts ?? 0) >= MAX_TIMEOUTS_PER_OPERATION) return yield* stalled;
    if (startFailedAt !== undefined && now - startFailedAt < START_RETRY_MS) {
      return yield* stalled;
    }
    if (owner === undefined && helper === undefined && unreaped >= MAX_UNREAPED_HELPERS) {
      return yield* stalled;
    }
    const current = owner ?? (helper ??= start());
    // A handle belongs to the helper that opened it.
    if (current !== helper) return yield* stalled;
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
              replace(current);
              return undefined;
            }),
          ),
          Effect.interruptible,
        ),
      ),
    );
    if (reply === undefined || "ready" in reply) return yield* stalled;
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

  const close = () => {
    clearTimeout(idleTimer);
    const current = helper;
    helper = undefined;
    current?.process.kill("SIGKILL");
  };

  return { ask, close, current: () => helper, pid: () => helper?.process.pid };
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
    let owner: ReturnType<typeof client.current>;
    const handle = yield* Effect.acquireRelease(
      client
        .ask(path, "open", { op: "open", path }, undefined, (helper) => {
          owner = helper;
        })
        .pipe(Effect.map((id) => ({ id: id as number, owner: owner! }))),
      ({ id, owner }) =>
        client.ask(path, "close", { op: "close", handle: id }, owner).pipe(Effect.ignore),
    );
    let offset = 0n;
    const ask = <A>(method: string, message: ScannerFileRequest) =>
      client.ask(path, method, message, handle.owner).pipe(Effect.map((value) => value as A));
    const file: Pick<FileSystem.File, "stat" | "seek" | "readAlloc"> = {
      stat: ask<ReturnType<typeof encodeInfo>>("stat", { op: "fstat", handle: handle.id }).pipe(
        Effect.map(decodeInfo),
      ),
      seek: (position, from) =>
        Effect.sync(() => {
          offset = from === "start" ? BigInt(position) : offset + BigInt(position);
          return offset;
        }),
      // Suspended: a stream runs one read effect again and again, each from the latest offset.
      readAlloc: (size) =>
        Effect.suspend(() =>
          ask<Uint8Array | null>("readAlloc", {
            op: "read",
            handle: handle.id,
            offset,
            size: Number(size),
          }),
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
