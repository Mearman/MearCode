import * as NodeSqlite from "node:sqlite";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

const WAL_HEADER_BYTES = 32;
const FRAME_HEADER_BYTES = 24;

/** Where each transaction in a write-ahead log ends, in the order they were committed. See https://www.sqlite.org/fileformat2.html#the_write_ahead_log. */
const commitEnds = (wal: Uint8Array) => {
  const view = new DataView(wal.buffer, wal.byteOffset, wal.byteLength);
  const pageBytes = view.getUint32(8);
  const salt = view.getBigUint64(16);
  const ends: Array<number> = [];
  for (
    let frame = WAL_HEADER_BYTES, end = frame + FRAME_HEADER_BYTES + pageBytes;
    // Frames from before the log last started over have another salt.
    end <= wal.byteLength && view.getBigUint64(frame + 8) === salt;
    frame = end, end += FRAME_HEADER_BYTES + pageBytes
  ) {
    // Only the last frame of a transaction gives the size of the database.
    if (view.getUint32(frame + 4) !== 0) ends.push(end);
  }
  return ends;
};

const openToRead = (file: string) =>
  Effect.acquireRelease(
    Effect.sync(() => new NodeSqlite.DatabaseSync(file, { readOnly: true })),
    (database) => Effect.sync(() => database.close()),
  );

/** Keeps every transaction from now on out of the main file until the scope ends: a checkpoint stops at what the oldest reader sees. */
export const holdCheckpoints = Effect.fnUntraced(function* (file: string) {
  const reader = yield* openToRead(file);
  yield* Effect.sync(() => {
    reader.exec("BEGIN");
    reader.prepare("SELECT count(*) FROM sqlite_schema").get();
  });
});

/**
 * Drops the newest transactions of the database `file` until the SQL query `until` has rows, and returns those of `read` at that point. Undefined when no transaction since the last checkpoint gives `until` any. No process may have `file` open.
 */
export const dropNewestCommits = Effect.fnUntraced(function* (
  file: string,
  { until, read }: { readonly until: string; readonly read: string },
) {
  const fs = yield* FileSystem.FileSystem;
  const ends = commitEnds(yield* fs.readFile(`${file}-wal`));
  for (const end of ends.toReversed()) {
    yield* fs.truncate(`${file}-wal`, end);
    // This index of the log still lists what was cut off. SQLite makes a new one.
    yield* fs.remove(`${file}-shm`, { force: true });
    const rows = yield* openToRead(file).pipe(
      Effect.map((database) =>
        database.prepare(until).get() === undefined ? undefined : database.prepare(read).all(),
      ),
      Effect.scoped,
    );
    if (rows !== undefined) return rows;
  }
  return undefined;
});
