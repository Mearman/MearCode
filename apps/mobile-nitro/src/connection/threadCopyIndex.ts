import {
  describeStoredThreadCopy,
  SavedThreadCopy,
  type SavedThreadCopy as SavedThreadCopyType,
} from "@t3tools/client-runtime/platform";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

const IndexFile = Schema.fromJsonString(
  Schema.Struct({
    /** Whether the copies from before the index were looked for. */
    complete: Schema.Boolean,
    copies: Schema.Array(SavedThreadCopy),
  }),
);
const decodeIndex = Schema.decodeUnknownOption(IndexFile);
const encodeIndex = Schema.encodeSync(IndexFile);

type Copies = Map<ThreadId, SavedThreadCopyType>;

/**
 * What each environment has saved, in one file per environment: the cache directory cannot be
 * listed. Only listing the copies checks them against their files, since the system may have
 * cleared some, and looks for copies from before there was an index, which it has to read.
 */
export function createThreadCopyIndex<E>(backend: {
  readonly read: (path: string) => Effect.Effect<string | undefined, E>;
  readonly write: (path: string, contents: string) => Effect.Effect<void, E>;
  readonly threadPath: (environmentId: EnvironmentId, threadId: ThreadId) => string;
  /** What the file takes; 0 when it is not there. */
  readonly size: (path: string) => Effect.Effect<number>;
  /** The threads that may have a copy from before there was an index. */
  readonly listedThreadIds: (
    environmentId: EnvironmentId,
  ) => Effect.Effect<ReadonlyArray<ThreadId>, E>;
}) {
  const path = (environmentId: EnvironmentId) =>
    `${encodeURIComponent(environmentId)}/thread-copies.json`;
  const loaded = new Map<EnvironmentId, { complete: boolean; copies: Copies }>();
  const checked = new Set<EnvironmentId>();
  // Two writes of one file can finish in either order.
  const lock = Semaphore.makeUnsafe(1);

  const save = (environmentId: EnvironmentId, index: { complete: boolean; copies: Copies }) =>
    backend.write(
      path(environmentId),
      encodeIndex({ complete: index.complete, copies: [...index.copies.values()] }),
    );

  const load = Effect.fn("NitroCache.loadThreadIndex")(function* (environmentId: EnvironmentId) {
    const known = loaded.get(environmentId);
    if (known !== undefined) return known;
    const stored = Option.getOrElse(decodeIndex(yield* backend.read(path(environmentId))), () => ({
      complete: false,
      copies: [],
    }));
    const index = {
      complete: stored.complete,
      copies: new Map(stored.copies.map((copy) => [copy.threadId, copy])),
    };
    loaded.set(environmentId, index);
    return index;
  });

  const check = Effect.fn("NitroCache.checkThreadIndex")(function* (environmentId: EnvironmentId) {
    const index = yield* load(environmentId);
    if (checked.has(environmentId)) return index;
    const sizeOf = (threadId: ThreadId) =>
      backend.size(backend.threadPath(environmentId, threadId));
    yield* Effect.forEach(
      [...index.copies.values()],
      (copy) =>
        Effect.map(sizeOf(copy.threadId), (bytes) => {
          if (bytes === 0) index.copies.delete(copy.threadId);
          else index.copies.set(copy.threadId, { ...copy, bytes });
        }),
      { concurrency: 8, discard: true },
    );
    const older = index.complete ? [] : yield* backend.listedThreadIds(environmentId);
    for (const threadId of older) {
      if (index.copies.has(threadId)) continue;
      const bytes = yield* sizeOf(threadId);
      const text =
        bytes === 0 ? undefined : yield* backend.read(backend.threadPath(environmentId, threadId));
      if (text === undefined) continue;
      const copy = describeStoredThreadCopy(text, bytes, yield* Clock.currentTimeMillis);
      if (copy !== undefined) index.copies.set(threadId, copy);
    }
    index.complete = true;
    checked.add(environmentId);
    yield* save(environmentId, index);
    return index;
  });

  return {
    list: (environmentId: EnvironmentId) =>
      lock.withPermits(1)(
        check(environmentId).pipe(
          Effect.map(({ copies }): ReadonlyArray<SavedThreadCopyType> => [...copies.values()]),
        ),
      ),
    /** Records a copy that was just written, and returns it with the size of its file. */
    put: (environmentId: EnvironmentId, copy: SavedThreadCopyType) =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const index = yield* load(environmentId);
          const bytes = yield* backend.size(backend.threadPath(environmentId, copy.threadId));
          const sized = { ...copy, bytes };
          index.copies.set(copy.threadId, sized);
          yield* save(environmentId, index);
          return sized;
        }),
      ),
    remove: (environmentId: EnvironmentId, threadId: ThreadId) =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const index = yield* load(environmentId);
          if (index.copies.delete(threadId)) yield* save(environmentId, index);
        }),
      ),
    /** Forgets an environment whose files are being removed. */
    forget: (environmentId: EnvironmentId) => {
      loaded.delete(environmentId);
      checked.delete(environmentId);
    },
  };
}
