// oxlint-disable effecttsgo/node-builtin-import -- plain calls that a helper process answers as they are, with open flags and file types that Effect's FileSystem cannot pass.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

/** A `hostFiles` call that failed, with Node's error as its cause. */
export class HostCallError extends Schema.TaggedError<HostCallError>()("HostCallError", {
  path: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Could not read ${this.path}.`;
  }

  get code(): unknown {
    return Predicate.hasProperty(this.cause, "code") ? this.cause.code : undefined;
  }
}

export const isHostCallError = Schema.is(HostCallError);

type EntryKind = "file" | "directory" | "symlink" | "other";

/** What the callers here need of `Stats` and `Dirent`, whose methods do not survive a process channel. */
export interface HostStats {
  readonly kind: EntryKind;
  readonly size: number;
  readonly dev: number;
  readonly ino: number;
  readonly mtimeMs: number;
  readonly ctimeMs: number;
}

const kindOf = (entry: NodeFS.Stats | NodeFS.Dirent): EntryKind =>
  entry.isFile()
    ? "file"
    : entry.isDirectory()
      ? "directory"
      : entry.isSymbolicLink()
        ? "symlink"
        : "other";

const toStats = (stats: NodeFS.Stats): HostStats => ({
  kind: kindOf(stats),
  size: stats.size,
  dev: stats.dev,
  ino: stats.ino,
  mtimeMs: stats.mtimeMs,
  ctimeMs: stats.ctimeMs,
});

const readFrom = async (handle: NodeFSP.FileHandle, position: number, length: number) => {
  const buffer = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await handle.read(buffer, offset, length - offset, position + offset);
    if (bytesRead <= 0) break;
    offset += bytesRead;
  }
  return buffer.subarray(0, offset);
};

/**
 * How long one bounded call goes through a list before it returns what it has. A call has one
 * deadline, which a slow but live mount would otherwise miss for the length of the list alone.
 */
export const BATCH_TIME_MS = 2_000;

type ReadStep = "open" | "stat" | "read" | "close";

/** Names the step in the error, which also crosses the process channel. */
const during = <A>(step: ReadStep, call: Promise<A>): Promise<A> =>
  call.catch((error: unknown) => {
    throw error instanceof Error ? Object.assign(error, { step }) : error;
  });

/**
 * File system calls whose arguments and results can cross to a helper process. Each takes the path
 * it touches first. A call uses one thread of the pool at a time.
 */
export const hostFiles = {
  access: (path: string, mode?: number): Promise<void> => NodeFSP.access(path, mode),
  stat: async (path: string) => toStats(await NodeFSP.stat(path)),
  lstat: async (path: string) => toStats(await NodeFSP.lstat(path)),
  // Windows' native realpath fails with UNKNOWN on some FUSE drives (rclone over WinFsp)
  // whose files open fine; Node's JS realpath walks the path with lstat and resolves them.
  realpath: (path: string): Promise<string> =>
    NodeFSP.realpath(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") throw error;
      return new Promise<string>((resolve, reject) =>
        NodeFS.realpath(path, (cause, resolved) => (cause ? reject(cause) : resolve(resolved))),
      );
    }),
  readdir: async (path: string) =>
    (await NodeFSP.readdir(path, { withFileTypes: true })).map((entry) => ({
      name: entry.name,
      kind: kindOf(entry),
    })),
  /**
   * Stats of `names` in the folder `path`, in order; undefined for one that cannot be read. Stops
   * after `BATCH_TIME_MS`, so the result can be shorter than `names`, though never empty.
   */
  statEntries: async (path: string, names: ReadonlyArray<string>, followLinks: boolean) => {
    const read = followLinks ? NodeFSP.stat : NodeFSP.lstat;
    const stats: Array<HostStats | undefined> = [];
    const end = performance.now() + BATCH_TIME_MS;
    for (const name of names) {
      stats.push(await read(`${path}/${name}`).then(toStats, () => undefined));
      if (performance.now() >= end) break;
    }
    return stats;
  },
  /** The first `maxBytes` of a regular file; `bytes` is empty for anything else. */
  readStart: async (path: string, maxBytes: number, options?: { readonly noFollow: boolean }) => {
    const handle = await during(
      "open",
      NodeFSP.open(
        path,
        // O_NONBLOCK keeps a FIFO with no writer from hanging the open; Windows lacks both flags.
        NodeFS.constants.O_RDONLY |
          (NodeFS.constants.O_NONBLOCK ?? 0) |
          (options?.noFollow === true ? (NodeFS.constants.O_NOFOLLOW ?? 0) : 0),
      ),
    );
    try {
      const { kind, size } = toStats(await during("stat", handle.stat()));
      const length = kind === "file" ? Math.min(size, maxBytes) : 0;
      return { kind, size, bytes: await during("read", readFrom(handle, 0, length)) };
    } finally {
      await during("close", handle.close());
    }
  },
  /**
   * What the file holds from each of `offsets`, up to `length` bytes. An offset whose line is
   * already in the window before it gets that window.
   */
  readLineWindows: async (path: string, offsets: ReadonlyArray<number>, length: number) => {
    const handle = await NodeFSP.open(path, "r");
    try {
      const windows: Array<{ readonly start: number; readonly bytes: Buffer }> = [];
      for (const start of offsets) {
        const last = windows.at(-1);
        const inLast = last === undefined ? -1 : start - last.start;
        windows.push(
          last !== undefined &&
            inLast >= 0 &&
            inLast < last.bytes.length &&
            last.bytes.includes(0x0a, inLast)
            ? last
            : { start, bytes: await readFrom(handle, start, length) },
        );
      }
      return windows;
    } finally {
      await handle.close();
    }
  },
};
export type HostFiles = typeof hostFiles;
