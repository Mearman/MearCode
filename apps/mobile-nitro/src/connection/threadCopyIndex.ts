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

const IndexFile = Schema.fromJsonString(Schema.Struct({ copies: Schema.Array(SavedThreadCopy) }));
const decodeIndex = Schema.decodeUnknownOption(IndexFile);
const encodeIndex = Schema.encodeSync(IndexFile);

type Copies = Map<ThreadId, SavedThreadCopyType>;

/**
 * What each environment has saved, in one file per environment: the cache directory cannot be
 * listed. The first use in each run checks every file, since the system may have cleared some.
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
  const loaded = new Map<EnvironmentId, Copies>();
  // Two writes of one file can finish in either order.
  const lock = Semaphore.makeUnsafe(1);

  const save = (environmentId: EnvironmentId, copies: Copies) =>
    backend.write(path(environmentId), encodeIndex({ copies: [...copies.values()] }));

  const load = Effect.fn("NitroCache.loadThreadIndex")(function* (environmentId: EnvironmentId) {
    const known = loaded.get(environmentId);
    if (known !== undefined) return known;
    const stored = decodeIndex(yield* backend.read(path(environmentId)));
    const entries = Option.isSome(stored)
      ? yield* Effect.forEach(
          stored.value.copies,
          (copy) =>
            backend
              .size(backend.threadPath(environmentId, copy.threadId))
              .pipe(Effect.map((bytes) => (bytes === 0 ? [] : [{ ...copy, bytes }]))),
          { concurrency: 8 },
        )
      : yield* Effect.forEach(yield* backend.listedThreadIds(environmentId), (threadId) =>
          Effect.gen(function* () {
            const file = backend.threadPath(environmentId, threadId);
            const bytes = yield* backend.size(file);
            const text = bytes === 0 ? undefined : yield* backend.read(file);
            if (text === undefined) return [];
            const copy = describeStoredThreadCopy(text, bytes, yield* Clock.currentTimeMillis);
            return copy === undefined ? [] : [copy];
          }),
        );
    const copies: Copies = new Map(entries.flat().map((copy) => [copy.threadId, copy]));
    loaded.set(environmentId, copies);
    if (Option.isNone(stored)) yield* save(environmentId, copies);
    return copies;
  });

  return {
    list: (environmentId: EnvironmentId) =>
      lock.withPermits(1)(
        load(environmentId).pipe(
          Effect.map((copies): ReadonlyArray<SavedThreadCopyType> => [...copies.values()]),
        ),
      ),
    /** Records a copy that was just written, and returns it with the size of its file. */
    put: (environmentId: EnvironmentId, copy: SavedThreadCopyType) =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const copies = yield* load(environmentId);
          const bytes = yield* backend.size(backend.threadPath(environmentId, copy.threadId));
          const sized = { ...copy, bytes };
          copies.set(copy.threadId, sized);
          yield* save(environmentId, copies);
          return sized;
        }),
      ),
    remove: (environmentId: EnvironmentId, threadId: ThreadId) =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const copies = yield* load(environmentId);
          if (copies.delete(threadId)) yield* save(environmentId, copies);
        }),
      ),
    /** Forgets an environment whose files are being removed. */
    forget: (environmentId: EnvironmentId) => {
      loaded.delete(environmentId);
    },
  };
}
