import { Persistence } from "@t3tools/client-runtime/platform";
import { EnvironmentQueryStore } from "@t3tools/client-runtime/state/query-persistence";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { makeThreadProjectionFixture } from "../test-fixtures";
import * as ConnectionStorage from "./storage";

describe("IndexedDB query cache", () => {
  it.effect("round trips per environment and clears with the environment", () =>
    Effect.gen(function* () {
      const store = (yield* EnvironmentQueryStore)!;
      const first = EnvironmentId.make("query-first");
      yield* store.save(first, "pr", "cached");
      expect(yield* store.load(first, "pr")).toEqual(Option.some("cached"));
      expect(yield* store.load(EnvironmentId.make("query-second"), "pr")).toEqual(Option.none());
      yield* (yield* Persistence.EnvironmentCacheStore).clear(first);
      expect(yield* store.load(first, "pr")).toEqual(Option.none());
    }).pipe(Effect.provide(ConnectionStorage.layer)),
  );
});

describe("IndexedDB thread cache", () => {
  it.effect("a background save fills a missing copy and replaces only an older one", () =>
    Effect.gen(function* () {
      const cache = yield* Persistence.EnvironmentCacheStore;
      const environmentId = EnvironmentId.make("thread-background-save");
      const projection = makeThreadProjectionFixture();
      const sequenceAfter = (snapshotSequence: number, wanted = true) =>
        cache
          .saveThreadIfNewer(environmentId, { snapshotSequence, projection }, () => wanted)
          .pipe(
            Effect.andThen(cache.loadThread(environmentId, projection.thread.id)),
            Effect.map(Option.map((snapshot) => snapshot.snapshotSequence)),
          );
      expect(yield* sequenceAfter(11, false)).toEqual(Option.none());
      expect(yield* sequenceAfter(11)).toEqual(Option.some(11));
      yield* cache.saveThread(environmentId, { snapshotSequence: 12, projection });
      expect(yield* sequenceAfter(11)).toEqual(Option.some(12));
      expect(yield* sequenceAfter(13)).toEqual(Option.some(13));

      // Only the copy is listed, not what is stored beside it.
      const threadId = projection.thread.id;
      yield* cache.saveSyncStamp(environmentId, threadId, { confirmedAt: 1, snapshotSequence: 13 });
      const [copy, ...others] = yield* cache.listThreads(environmentId);
      expect(copy?.threadId).toBe(threadId);
      expect(copy?.bytes).toBeGreaterThan(0);
      expect(others).toEqual([]);
      yield* cache.removeThread(environmentId, threadId);
      expect(yield* cache.listThreads(environmentId)).toEqual([]);
      yield* cache.clear(environmentId);
    }).pipe(Effect.provide(ConnectionStorage.layer)),
  );

  it.effect("keeps sync stamps beside copies and removes them with the copies", () =>
    Effect.gen(function* () {
      const cache = yield* Persistence.EnvironmentCacheStore;
      const environmentId = EnvironmentId.make("sync-stamps");
      const threadId = makeThreadProjectionFixture().thread.id;
      const stamp = { confirmedAt: 1_000, snapshotSequence: 3, eventLogId: "log" };
      const both = Effect.all([
        cache.loadSyncStamp(environmentId, null),
        cache.loadSyncStamp(environmentId, threadId),
      ]);
      const save = Effect.andThen(
        cache.saveSyncStamp(environmentId, null, stamp),
        cache.saveSyncStamp(environmentId, threadId, stamp),
      );
      yield* save;
      expect(yield* both).toEqual([Option.some(stamp), Option.some(stamp)]);
      yield* cache.removeThread(environmentId, threadId);
      expect(yield* both).toEqual([Option.some(stamp), Option.none()]);
      yield* save;
      yield* cache.clear(environmentId);
      expect(yield* both).toEqual([Option.none(), Option.none()]);
    }).pipe(Effect.provide(ConnectionStorage.layer)),
  );

  it.effect("a background save replaces a copy from before the server's backup was restored", () =>
    Effect.gen(function* () {
      const cache = yield* Persistence.EnvironmentCacheStore;
      const environmentId = EnvironmentId.make("thread-restored-backup");
      const projection = makeThreadProjectionFixture();
      yield* cache.saveThread(environmentId, {
        snapshotSequence: 500,
        eventLogId: "log-before-restore",
        projection,
      });
      const restored = { snapshotSequence: 100, eventLogId: "log-restored", projection };
      yield* cache.saveThreadIfNewer(environmentId, restored, () => true);
      const saved = yield* cache.loadThread(environmentId, projection.thread.id);
      expect(Option.map(saved, (snapshot) => snapshot.snapshotSequence)).toEqual(Option.some(100));
      yield* cache.clear(environmentId);
    }).pipe(Effect.provide(ConnectionStorage.layer)),
  );
});
