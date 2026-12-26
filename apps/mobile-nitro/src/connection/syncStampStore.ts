import { decodeSyncStamp, encodeSyncStamp, type SyncStamp } from "@t3tools/client-runtime/platform";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

/** When each cached copy was last in step, one small file beside it. */
export function createSyncStampStore<E>(backend: {
  readonly read: (path: string) => Effect.Effect<string | undefined, E>;
  readonly write: (path: string, contents: string) => Effect.Effect<void, E>;
  readonly remove: (path: string) => Effect.Effect<void, E>;
  readonly waitUntilIdle: Effect.Effect<void>;
}) {
  const path = (environmentId: EnvironmentId, threadId: string | null) =>
    threadId === null
      ? `${encodeURIComponent(environmentId)}/shell.stamp.json`
      : `${encodeURIComponent(environmentId)}/stamps/${encodeURIComponent(threadId)}.json`;
  return {
    load: (environmentId: EnvironmentId, threadId: string | null) =>
      backend.read(path(environmentId, threadId)).pipe(Effect.map(decodeSyncStamp)),
    save: (environmentId: EnvironmentId, threadId: string | null, stamp: SyncStamp) =>
      backend.waitUntilIdle.pipe(
        Effect.andThen(
          Effect.suspend(() =>
            backend.write(path(environmentId, threadId), encodeSyncStamp(stamp)),
          ),
        ),
      ),
    remove: (environmentId: EnvironmentId, threadId: string) =>
      backend.remove(path(environmentId, threadId)),
  };
}
