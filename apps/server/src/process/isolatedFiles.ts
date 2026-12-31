// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- the helper process is an external runtime boundary.
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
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

export interface IsolatedFiles {
  readonly files: Lookups;
  readonly host: HostFiles;
  /** How many calls the helper takes at once, and which of them hang. */
  readonly slots: ProbeSlots;
  /** Starts the helper if it is not running. False when it does not start. */
  readonly ready: Effect.Effect<boolean>;
}

// Each hanging call keeps one of the helper's threads, and the rest go on answering. The slots
// leave some threads free, so that a call which has one is never queued behind hanging calls.
const HELPER_THREADS = 64;
const HELPER_SLOTS = 48;
const START_DEADLINE_MS = 30_000;
const START_RETRY_MS = 60_000;
const IDLE_TIMEOUT_MS = 60_000;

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
  readonly asked: Map<number, (reply: ScannerFileReply | undefined) => void>;
}

/**
 * Lookups in one helper process, for when hanging calls hold the server's own threads. Unlike the
 * session scanner's helper it is not killed when a call hangs, since that would end the others.
 */
export const makeIsolatedFiles = (
  host: Parameters<typeof spawnFileHelper>[0],
): IsolatedFiles & { readonly close: () => void } => {
  let helper: Helper | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let retryStartAt = 0;
  let nextId = 0;
  let closed = false;

  const stop = (stopped: Helper) => {
    if (helper === stopped) helper = undefined;
    stopped.process.kill("SIGKILL");
    if (stopped.process.connected) stopped.process.disconnect();
    stopped.process.unref();
  };
  const start = (): Helper => {
    const child = spawnFileHelper(host, { UV_THREADPOOL_SIZE: String(HELPER_THREADS) });
    const ready = Promise.withResolvers<boolean>();
    const started: Helper = { process: child, ready: ready.promise, asked: new Map() };
    let answering = false;
    const failed = () => {
      stop(started);
      // Not awaiting its exit: a process stuck on a dead mount cannot die yet.
      ended();
    };
    const startTimer = setTimeout(failed, START_DEADLINE_MS);
    startTimer.unref();
    const ended = () => {
      if (helper === started) helper = undefined;
      clearTimeout(startTimer);
      // Each start loads the whole program, so one that fails is not repeated for every lookup.
      if (!answering) retryStartAt = performance.now() + START_RETRY_MS;
      ready.resolve(false);
      for (const answer of started.asked.values()) answer(undefined);
      started.asked.clear();
    };
    child.on("error", ended);
    child.on("exit", ended);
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
      if (helper.asked.size === 0) stop(helper);
      else stopWhenIdle();
    }, IDLE_TIMEOUT_MS);
    idleTimer.unref();
  };
  const running = async () => {
    if (closed || (helper === undefined && performance.now() < retryStartAt)) return undefined;
    stopWhenIdle();
    const current = (helper ??= start());
    return (await current.ready) ? current : undefined;
  };
  /** Undefined when the helper is gone, which says nothing about the path. */
  const ask = async (request: ScannerFileRequest) => {
    const current = await running();
    if (current === undefined) return undefined;
    const answer = Promise.withResolvers<ScannerFileReply | undefined>();
    const id = nextId++;
    current.asked.set(id, answer.resolve);
    current.process.send({ id, request }, (error) => {
      if (error !== null && current.asked.delete(id)) answer.resolve(undefined);
    });
    return answer.promise;
  };

  const lookup =
    (method: Lookup) =>
    (path: string, ...rest: ReadonlyArray<unknown>) =>
      Effect.promise(() => ask({ op: "lookup", method, args: [path, ...rest] })).pipe(
        Effect.flatMap((reply) => {
          if (reply !== undefined && "value" in reply) return Effect.succeed(reply.value);
          const error = reply !== undefined && "error" in reply ? reply.error : undefined;
          return Effect.fail(
            PlatformError.systemError({
              _tag: error?.tag ?? "TimedOut",
              module: "FileSystem",
              method,
              pathOrDescriptor: path,
              ...(error === undefined
                ? {}
                : {
                    description: error.message,
                    cause: Object.assign(new Error(error.message), { code: error.code }),
                  }),
            }),
          );
        }),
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
      if (reply !== undefined && "value" in reply) return reply.value;
      const error = reply !== undefined && "error" in reply ? reply.error : undefined;
      throw Object.assign(new Error(error?.message ?? "The file helper process ended."), {
        code: error === undefined ? "ETIMEDOUT" : error.code,
        step: error?.step,
      });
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

  return {
    files,
    host: hostFunctions,
    slots: makeProbeSlots({ total: HELPER_SLOTS, perKind: HELPER_SLOTS }),
    ready: Effect.promise(async () => (await running()) !== undefined),
    close: () => {
      closed = true;
      clearTimeout(idleTimer);
      if (helper !== undefined) stop(helper);
    },
  };
};

/** Gives the process's probes a helper, which starts only once hanging calls take their slots. */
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
