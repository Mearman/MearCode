import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Predicate from "effect/Predicate";
import * as Scope from "effect/Scope";
import * as Cause from "effect/Cause";
import * as ByteSize from "effect/ByteSize";

import { queryRows } from "./sqliteRows.ts";

export type ScannerFileRequest =
  | { readonly op: "stat" | "realPath" | "exists" | "readDirectoryEntries"; readonly path: string }
  | { readonly op: "readDirectory" | "readFileString" | "open"; readonly path: string }
  | { readonly op: "fstat" | "close"; readonly handle: number }
  | { readonly op: "read"; readonly handle: number; readonly offset: bigint; readonly size: number }
  /** Answers once the path can be read at all: lists a folder, reads a byte of a file. */
  | { readonly op: "touch"; readonly path: string }
  | {
      readonly op: "rows";
      readonly path: string;
      readonly query: string;
      readonly limit: number;
    };

export interface ScannerFileError {
  readonly tag: PlatformError.SystemErrorTag;
  readonly method: string;
  readonly message: string;
  readonly code?: string;
}

export type ScannerFileReply =
  | { readonly ready: true }
  | { readonly id: number; readonly value: unknown }
  | { readonly id: number; readonly error: ScannerFileError };

/** `File.Info` without the `Option`s, which do not survive the process channel. */
export const encodeInfo = (info: FileSystem.File.Info) => ({
  type: info.type,
  mtime: Option.getOrNull(info.mtime),
  atime: Option.getOrNull(info.atime),
  birthtime: Option.getOrNull(info.birthtime),
  dev: info.dev,
  rdev: Option.getOrNull(info.rdev),
  ino: Option.getOrNull(info.ino),
  mode: info.mode,
  nlink: Option.getOrNull(info.nlink),
  uid: Option.getOrNull(info.uid),
  gid: Option.getOrNull(info.gid),
  size: ByteSize.toBigInt(info.size),
  blksize: Option.getOrNull(Option.map(info.blksize, ByteSize.toBigInt)),
  blocks: Option.getOrNull(info.blocks),
});

export const decodeInfo = (info: ReturnType<typeof encodeInfo>): FileSystem.File.Info => ({
  type: info.type,
  mtime: Option.fromNullOr(info.mtime),
  atime: Option.fromNullOr(info.atime),
  birthtime: Option.fromNullOr(info.birthtime),
  dev: info.dev,
  rdev: Option.fromNullOr(info.rdev),
  ino: Option.fromNullOr(info.ino),
  mode: info.mode,
  nlink: Option.fromNullOr(info.nlink),
  uid: Option.fromNullOr(info.uid),
  gid: Option.fromNullOr(info.gid),
  size: ByteSize.bytes(info.size),
  blksize: Option.map(Option.fromNullOr(info.blksize), ByteSize.bytes),
  blocks: Option.fromNullOr(info.blocks),
});

const encodeError = (cause: Cause.Cause<unknown>): ScannerFileError => {
  const error = Cause.squash(cause);
  return error instanceof PlatformError.PlatformError
    ? {
        tag: error.reason._tag as PlatformError.SystemErrorTag,
        method: error.reason.method,
        message: error.message,
        ...(Predicate.hasProperty(error.reason.cause, "code") &&
        typeof error.reason.cause.code === "string"
          ? { code: error.reason.cause.code }
          : {}),
      }
    : { tag: "Unknown", method: "scannerFiles", message: String(error) };
};

/**
 * Reads what the session scanner asks for. A call that never returns keeps this process's thread,
 * not the server's, and the server ends the process.
 */
export function runScannerFilesWorker(): void {
  const handles = new Map<
    number,
    { readonly file: FileSystem.File; readonly scope: Scope.Closeable }
  >();
  let nextHandle = 0;

  const handleOf = (handle: number) => {
    const open = handles.get(handle);
    return open === undefined
      ? Effect.die(new Error("Unknown file handle."))
      : Effect.succeed(open);
  };

  const answer = Effect.fnUntraced(function* (request: ScannerFileRequest) {
    const fileSystem = yield* FileSystem.FileSystem;
    switch (request.op) {
      case "stat":
        return encodeInfo(yield* fileSystem.stat(request.path));
      case "realPath":
        return yield* fileSystem.realPath(request.path);
      case "exists":
        return yield* fileSystem.exists(request.path);
      case "readDirectoryEntries":
        return yield* fileSystem.readDirectoryEntries(request.path);
      case "readDirectory":
        return yield* fileSystem.readDirectory(request.path);
      case "readFileString":
        return yield* fileSystem.readFileString(request.path);
      case "touch":
        if ((yield* fileSystem.stat(request.path)).type === "Directory") {
          yield* fileSystem.readDirectory(request.path);
        } else {
          yield* Effect.scoped(
            Effect.flatMap(fileSystem.open(request.path, { flag: "r" }), (file) =>
              file.readAlloc(1),
            ),
          );
        }
        return null;
      case "open": {
        const scope = yield* Scope.make();
        const file = yield* fileSystem.open(request.path, { flag: "r" }).pipe(Scope.provide(scope));
        handles.set(++nextHandle, { file, scope });
        return nextHandle;
      }
      case "fstat":
        return encodeInfo(yield* (yield* handleOf(request.handle)).file.stat);
      case "read": {
        const { file } = yield* handleOf(request.handle);
        yield* file.seek(request.offset, "start");
        return Option.getOrNull(yield* file.readAlloc(request.size));
      }
      case "close": {
        const { scope } = yield* handleOf(request.handle);
        handles.delete(request.handle);
        return yield* Scope.close(scope, Exit.void);
      }
      case "rows":
        return queryRows(request.path, request.query, request.limit);
    }
  });

  const send = (reply: ScannerFileReply) => {
    if (process.connected) process.send?.(reply);
  };
  process.on("message", (message) => {
    const { id, request } = message as { id: number; request: ScannerFileRequest };
    void Effect.runPromiseExit(answer(request).pipe(Effect.provide(NodeFileSystem.layer))).then(
      (exit) =>
        send(
          Exit.isSuccess(exit) ? { id, value: exit.value } : { id, error: encodeError(exit.cause) },
        ),
    );
  });
  // The server ended or gave up on this process; a stuck call must not keep it alive.
  // Exiting normally would wait for that thread.
  process.on("disconnect", () => process.kill(process.pid, "SIGKILL"));
  send({ ready: true });
}
