// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- the helper process is an external runtime boundary.
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";

import {
  decodeInfo,
  type encodeInfo,
  type ScannerFileReply,
  type ScannerFileRequest,
} from "../project/scannerFilesWorker.ts";
import type { HostFiles } from "./hostFiles.ts";
import { makeProbeSlots, ProbeSlots } from "./probeSlots.ts";

/** The calls of `FileSystem` that only look. */
export const LOOKUPS = [
  "access",
  "exists",
  "lstat",
  "readDirectory",
  "readDirectoryEntries",
  "readFile",
  "readFileString",
  "readLink",
  "realPath",
  "stat",
] as const satisfies ReadonlyArray<keyof FileSystem.FileSystem>;
export type Lookup = (typeof LOOKUPS)[number];
export type Lookups = Pick<FileSystem.FileSystem, Lookup>;

/** The calls the helper process answers. Only for use inside `IsolatedFiles.run`. */
export interface HelperCalls {
  readonly files: Lookups;
  readonly host: HostFiles;
}

export interface IsolatedFiles {
  /**
   * Runs `call` in the helper, starting one if needed. None when no helper could be asked, or when it
   * went before the call ended, as in a crash or a shutdown. That says nothing about the path.
   */
  readonly run: <A, E, R>(
    call: (helper: HelperCalls) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<Option.Option<A>, E, R>;
  /** How many calls the helper takes at once, and which of them hang. */
  readonly slots: ProbeSlots;
  /** Starts the helper if it is not running. False when it does not start. */
  readonly ready: Effect.Effect<boolean>;
  /** Ends a helper whose calls all hang, for a new one. False when too many of those cannot die. */
  readonly replace: () => boolean;
}

// Each hanging call keeps one of the helper's threads, and the rest go on answering. The slots
// leave some threads free, so that a call which has one is never queued behind hanging calls.
const HELPER_THREADS = 64;
const HELPER_SLOTS = 48;
const START_DEADLINE_MS = 30_000;
// Each start loads the whole program, so neither is repeated for every lookup.
const RETRY_AFTER_FAILED_START_MS = 60_000;
const RETRY_AFTER_CRASH_MS = 5_000;
const IDLE_TIMEOUT_MS = 60_000;
// A process stuck on a dead mount cannot die until the mount answers, so replacing it has a limit.
const MAX_UNREAPED_HELPERS = 4;

/** Starts a process of this program that answers `ScannerFileRequest`s. */
export const spawnFileHelper = (
  host: {
    readonly executable: string;
    readonly isExecutable: boolean;
    readonly environment: NodeJS.ProcessEnv;
  },
  extraEnvironment: NodeJS.ProcessEnv = {},
) => {
  // In a bundle import.meta.url is bin.mjs; development and tests use this source module.
  const entry = NodeURL.fileURLToPath(
    new URL(import.meta.url.endsWith(".ts") ? "../bin.ts" : "./bin.mjs", import.meta.url),
  );
  return NodeChildProcess.spawn(
    host.executable,
    [...(host.isExecutable ? [] : [entry]), "__scanner-files"],
    {
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      serialization: "advanced",
      windowsHide: true,
      env: { ...host.environment, ...extraEnvironment, ELECTRON_RUN_AS_NODE: "1" },
    },
  );
};

interface Helper {
  readonly process: NodeChildProcess.ChildProcess;
  readonly ready: Promise<boolean>;
  readonly asked: Map<number, (reply: Answer) => void>;
  /** Called once when the helper is gone. One for each call that runs in it. */
  readonly whenGone: Set<() => void>;
  gone: boolean;
}
type Answer = Exclude<ScannerFileReply, { readonly ready: true }>;

/**
 * Lookups in one helper process, for when hanging calls hold the server's own threads. Unlike the
 * session scanner's helper it is not killed when a call hangs, since that would end the others.
 */
export const makeIsolatedFiles = (
  host: Parameters<typeof spawnFileHelper>[0],
  slotCount = HELPER_SLOTS,
): IsolatedFiles & { readonly close: () => void; readonly pid: () => number | undefined } => {
  let helper: Helper | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let retryStartAt = 0;
  let unreaped = 0;
  let nextId = 0;
  let closed = false;

  /** Ends every call in `ended`, whether or not its process could die yet. */
  const leave = (ended: Helper) => {
    if (ended.gone) return;
    ended.gone = true;
    if (helper === ended) helper = undefined;
    ended.asked.clear();
    for (const notify of ended.whenGone) notify();
    ended.whenGone.clear();
  };
  const stop = (stopped: Helper) => {
    leave(stopped);
    const child = stopped.process;
    if (child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
      unreaped += 1;
      child.once("exit", () => {
        unreaped -= 1;
      });
    }
    child.kill("SIGKILL");
    if (child.connected) child.disconnect();
    child.unref();
  };
  const start = (): Helper => {
    const child = spawnFileHelper(host, { UV_THREADPOOL_SIZE: String(HELPER_THREADS) });
    const ready = Promise.withResolvers<boolean>();
    const started: Helper = {
      process: child,
      ready: ready.promise,
      asked: new Map(),
      whenGone: new Set([() => ready.resolve(false)]),
      gone: false,
    };
    let answering = false;
    const failed = () => {
      clearTimeout(startTimer);
      if (started.gone) return;
      retryStartAt =
        performance.now() + (answering ? RETRY_AFTER_CRASH_MS : RETRY_AFTER_FAILED_START_MS);
      stop(started);
    };
    const startTimer = setTimeout(failed, START_DEADLINE_MS);
    startTimer.unref();
    child.on("error", failed);
    child.on("exit", failed);
    child.on("message", (message) => {
      const reply = message as ScannerFileReply;
      if ("ready" in reply) {
        clearTimeout(startTimer);
        answering = true;
        ready.resolve(true);
        return;
      }
      const answer = started.asked.get(reply.id);
      started.asked.delete(reply.id);
      answer?.(reply);
    });
    return started;
  };
  const stopWhenIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (helper === undefined) return;
      // `ready` has one of its own.
      if (helper.whenGone.size <= 1) stop(helper);
      else stopWhenIdle();
    }, IDLE_TIMEOUT_MS);
    idleTimer.unref();
  };
  const running = async () => {
    if (closed || (helper === undefined && performance.now() < retryStartAt)) return undefined;
    stopWhenIdle();
    if (helper === undefined) {
      try {
        helper = start();
      } catch {
        // Node throws instead of emitting for some errors, such as too little memory for a fork.
        retryStartAt = performance.now() + RETRY_AFTER_FAILED_START_MS;
        return undefined;
      }
    }
    const current = helper;
    return (await current.ready) && !current.gone ? current : undefined;
  };
  /** Settles only with the helper's own answer: `run` ends the call when the helper goes. */
  const ask = async (request: ScannerFileRequest): Promise<Answer> => {
    const answer = Promise.withResolvers<Answer>();
    const current = await running();
    if (current !== undefined) {
      const id = nextId++;
      current.asked.set(id, answer.resolve);
      current.process.send({ id, request }, (error) => {
        if (error !== null) stop(current);
      });
    }
    return answer.promise;
  };

  const lookup =
    (method: Lookup) =>
    (path: string, ...rest: ReadonlyArray<unknown>) =>
      Effect.promise(() => ask({ op: "lookup", method, args: [path, ...rest] })).pipe(
        Effect.flatMap((reply) =>
          "value" in reply
            ? Effect.succeed(reply.value)
            : Effect.fail(
                PlatformError.systemError({
                  _tag: reply.error.tag,
                  module: "FileSystem",
                  method,
                  pathOrDescriptor: path,
                  description: reply.error.message,
                  cause: Object.assign(new Error(reply.error.message), { code: reply.error.code }),
                }),
              ),
        ),
      );
  const info = (method: "lstat" | "stat") => (path: string) =>
    Effect.map(lookup(method)(path), (value) => decodeInfo(value as ReturnType<typeof encodeInfo>));
  // The worker answers with what the same method of its own FileSystem gave.
  const files = {
    ...Object.fromEntries(LOOKUPS.map((method) => [method, lookup(method)])),
    lstat: info("lstat"),
    stat: info("stat"),
  } as Lookups;

  const hostCall =
    (method: keyof HostFiles) =>
    async (...args: ReadonlyArray<unknown>) => {
      const reply = await ask({ op: "host", method, args });
      if ("value" in reply) return reply.value;
      const { message, code, step } = reply.error;
      throw Object.assign(new Error(message), { code, step });
    };
  // As above: the worker calls the same function.
  const hostFunctions = {
    access: hostCall("access"),
    lstat: hostCall("lstat"),
    readdir: hostCall("readdir"),
    readLineWindows: hostCall("readLineWindows"),
    readStart: hostCall("readStart"),
    realpath: hostCall("realpath"),
    stat: hostCall("stat"),
    statEntries: hostCall("statEntries"),
  } satisfies Record<keyof HostFiles, unknown> as HostFiles;

  const calls: HelperCalls = { files, host: hostFunctions };
  const run: IsolatedFiles["run"] = (call) =>
    Effect.promise(running).pipe(
      Effect.flatMap((current) =>
        current === undefined
          ? Effect.succeedNone
          : Effect.raceFirst(
              Effect.asSome(call(calls)),
              Effect.callback<Option.Option<never>>((resume) => {
                const notify = () => resume(Effect.succeedNone);
                if (current.gone) return notify();
                current.whenGone.add(notify);
                return Effect.sync(() => void current.whenGone.delete(notify));
              }),
            ),
      ),
    );

  return {
    run,
    slots: makeProbeSlots({ total: slotCount, perKind: slotCount }),
    ready: Effect.promise(async () => (await running()) !== undefined),
    replace: () => {
      if (unreaped >= MAX_UNREAPED_HELPERS) return false;
      if (helper !== undefined) stop(helper);
      return true;
    },
    pid: () => helper?.process.pid,
    close: () => {
      closed = true;
      clearTimeout(idleTimer);
      if (helper !== undefined) stop(helper);
    },
  };
};

/**
 * Gives the process's probes a helper, which starts only once a call hangs or slots run out. It has to
 * close after everything that looks at folders, so it belongs below the rest of the server.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const slots = yield* ProbeSlots;
    const isolated = makeIsolatedFiles({
      executable: yield* HostProcess.ExecutablePath,
      isExecutable: yield* HostProcess.IsExecutable,
      environment: yield* HostProcess.Environment,
    });
    yield* Effect.acquireRelease(
      Effect.sync(() => slots.useIsolated(isolated)),
      () =>
        Effect.sync(() => {
          if (slots.isolated() === isolated) slots.useIsolated(undefined);
          isolated.close();
        }),
    );
  }),
);
