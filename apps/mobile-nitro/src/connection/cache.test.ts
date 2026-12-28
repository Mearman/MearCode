import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";

import { createImageStore } from "./imageStore.ts";
import { createSyncStampStore } from "./syncStampStore.ts";
import { createThreadCopyIndex } from "./threadCopyIndex.ts";
import { createEnvironmentQueryStore, hashQueryKey } from "./queryCache.ts";

describe("createEnvironmentQueryStore", () => {
  const envA = EnvironmentId.make("env-a");
  const envB = EnvironmentId.make("env-b");

  it.effect("serves memory hits immediately and survives cold reloads from disk", () =>
    Effect.gen(function* () {
      const files = new Map<string, string>();
      let reads = 0;
      const backend = {
        readFile: async (path: string) => {
          reads += 1;
          return files.get(path);
        },
        writeFile: async (path: string, contents: string) => {
          files.set(path, contents);
        },
      };

      const first = createEnvironmentQueryStore(backend);
      yield* first.store.save(envA, '["pull-requests","list"]', '{"entries":[1]}');
      const memoryHit = yield* first.store.load(envA, '["pull-requests","list"]');
      expect(memoryHit).toEqual(Option.some('{"entries":[1]}'));
      expect(reads).toBe(0);

      // Simulate a cold restart with a fresh in-memory cache over the same disk files.
      const reopened = createEnvironmentQueryStore(backend);
      const diskHit = yield* reopened.store.load(envA, '["pull-requests","list"]');
      expect(diskHit).toEqual(Option.some('{"entries":[1]}'));
      expect(reads).toBe(1);
    }),
  );

  it.effect("clears only the target environment and ignores corrupt or mismatched files", () =>
    Effect.gen(function* () {
      const files = new Map<string, string>();
      const queryStore = createEnvironmentQueryStore({
        readFile: async (path) => files.get(path),
        writeFile: async (path, contents) => {
          files.set(path, contents);
        },
      });

      yield* queryStore.store.save(envA, "key-1", "payload-a");
      yield* queryStore.store.save(envB, "key-1", "payload-b");

      queryStore.clearEnvironment(envA);
      files.clear();

      expect(yield* queryStore.store.load(envA, "key-1")).toEqual(Option.none());
      expect(yield* queryStore.store.load(envB, "key-1")).toEqual(Option.some("payload-b"));

      // Corrupt disk payload returns None safely.
      const key = "corrupt-key";
      files.set(`${encodeURIComponent(envA)}/queries/${hashQueryKey(key)}.json`, "{bad json");
      expect(yield* queryStore.store.load(envA, key)).toEqual(Option.none());

      // Mismatched envelope key returns None safely (protects against hash collisions).
      files.set(
        `${encodeURIComponent(envA)}/queries/${hashQueryKey(key)}.json`,
        JSON.stringify({ key: "different-key", payload: "wrong" }),
      );
      expect(yield* queryStore.store.load(envA, key)).toEqual(Option.none());
    }),
  );
});

describe("createImageStore", () => {
  const environmentId = EnvironmentId.make("env-a");

  function setup(megabytes: number) {
    const image = new Uint8Array(megabytes * 1024 * 1024);
    image.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const files = new Map<string, ArrayBuffer>();
    let downloads = 0;
    const open = () => {
      const store = createImageStore({
        readFile: async (path) => {
          const bytes = files.get(path);
          if (bytes === undefined) throw new Error("No such file");
          return bytes;
        },
        writeFile: async (path, bytes) => {
          files.set(path, bytes);
        },
        removeFiles: async (path) => {
          for (const file of files.keys()) if (file.startsWith(`${path}/`)) files.delete(file);
        },
        filesSize: async (path) =>
          [...files].reduce(
            (size, [file, bytes]) => (file.startsWith(`${path}/`) ? size + bytes.byteLength : size),
            0,
          ),
        fileName: (key) => `${key}.image`,
      });
      const clear = () => store.clearEnvironment(environmentId);
      const load = async (key: string, meanwhile = () => {}, mayStay = () => true) => {
        await store.load(
          environmentId,
          key,
          async () => {
            downloads += 1;
            meanwhile();
            return image.buffer;
          },
          mayStay,
        );
        // Resolves once every write before it is done.
        await store.clearEnvironment(EnvironmentId.make("env-b"));
      };
      return { load, clear };
    };
    const stored = () => [...files.keys()].flatMap((file) => /(\w+)\.image$/.exec(file)?.[1] ?? []);
    return { open, stored, downloads: () => downloads };
  }

  it("stores no download of an environment that was cleared or removed meanwhile", async () => {
    const { open, stored, downloads } = setup(1);
    const { load, clear } = open();
    await load("kept");
    await load("kept");
    expect(downloads()).toBe(1);

    const lookup = load("clearedInLookup");
    await clear();
    await lookup;
    await load("clearedInDownload", clear);
    let registered = true;
    await load(
      "removed",
      () => {
        registered = false;
      },
      () => registered,
    );
    expect(stored()).toEqual(["kept"]);
  });

  it("keeps the newest images within its limit, also after an app start", async () => {
    const { open, stored } = setup(10);
    const { load } = open();
    for (const key of "abcdefghijkl") await load(key);
    // Both folders are full now, and only the older one may be emptied.
    await open().load("m");
    expect(stored().sort().join("")).toBe("ghijklm");
  });
});

describe("createThreadCopyIndex", () => {
  const environmentId = EnvironmentId.make("env-a");
  const copy = (id: string) => ({
    threadId: ThreadId.make(id),
    bytes: 1,
    savedAt: 1,
    runs: [{ id: "run", finished: true }],
    asks: [],
  });
  const text = (id: string) =>
    JSON.stringify({
      threadId: id,
      snapshot: {
        projection: {
          runs: [{ id: "run", ordinal: 1, completedAt: null }],
          runtimeRequests: [{ id: "request", status: "pending" }],
          turnItems: [],
        },
      },
    });
  const open = (files: Map<string, string>, reads: string[] = []) =>
    createThreadCopyIndex({
      read: (path) =>
        Effect.sync(() => {
          reads.push(path);
          return files.get(path);
        }),
      write: (path, contents) =>
        Effect.sync(() => {
          files.set(path, contents);
        }),
      threadPath: (_environmentId, threadId) => `threads/${threadId}`,
      size: (path) => Effect.sync(() => files.get(path)?.length ?? 0),
      listedThreadIds: () => Effect.succeed([ThreadId.make("old"), ThreadId.make("never-saved")]),
    });

  it.effect("reads no copy from before it until the copies are listed", () =>
    Effect.gen(function* () {
      const files = new Map([["threads/old", text("old")]]);
      const reads: string[] = [];
      const index = open(files, reads);
      files.set("threads/new", "page");
      yield* index.put(environmentId, copy("new"));
      yield* index.remove(environmentId, ThreadId.make("gone"));
      expect(reads.filter((path) => path.startsWith("threads/"))).toEqual([]);
      const listed = yield* open(files, reads).list(environmentId);
      expect(listed.map(({ threadId }) => threadId).toSorted()).toEqual(["new", "old"]);
    }),
  );

  it.effect("finds the copies from before it, and drops those that the system cleared", () =>
    Effect.gen(function* () {
      const files = new Map([["threads/old", text("old")]]);
      const first = open(files);
      expect(yield* first.list(environmentId)).toMatchObject([
        {
          threadId: "old",
          bytes: text("old").length,
          runs: [{ id: "run", finished: false }],
          asks: ["request"],
        },
      ]);
      for (const id of ["new", "removed", "cleared"]) {
        files.set(`threads/${id}`, "page");
        yield* first.put(environmentId, copy(id));
      }
      yield* first.remove(environmentId, ThreadId.make("removed"));

      files.delete("threads/cleared");
      const listed = yield* open(files).list(environmentId);
      expect(listed.map(({ threadId, bytes }) => [threadId, bytes])).toEqual([
        ["old", text("old").length],
        ["new", 4],
      ]);
    }),
  );
});

describe("createSyncStampStore", () => {
  const environmentId = EnvironmentId.make("env-a");
  const stamp = { confirmedAt: 1_000, snapshotSequence: 3, eventLogId: "log" };
  const backend = (files: Map<string, string>) => ({
    read: (path: string) => Effect.sync(() => files.get(path)),
    write: (path: string, contents: string) =>
      Effect.sync(() => {
        files.set(path, contents);
      }),
    remove: (path: string) =>
      Effect.sync(() => {
        files.delete(path);
      }),
  });

  it.effect("keeps shell and thread stamps apart, inside the environment's cache folder", () =>
    Effect.gen(function* () {
      const files = new Map<string, string>();
      const store = createSyncStampStore({ ...backend(files), waitUntilIdle: Effect.void });

      yield* store.save(environmentId, null, stamp);
      yield* store.save(environmentId, "thread/1", { ...stamp, confirmedAt: 2_000 });
      expect([...files.keys()].sort()).toEqual([
        "env-a/shell.stamp.json",
        "env-a/stamps/thread%2F1.json",
      ]);
      expect(yield* store.load(environmentId, null)).toEqual(Option.some(stamp));

      yield* store.remove(environmentId, "thread/1");
      expect(yield* store.load(environmentId, "thread/1")).toEqual(Option.none());
      expect(yield* store.load(environmentId, null)).toEqual(Option.some(stamp));
    }),
  );

  it.effect("writes only once scrolling is idle", () =>
    Effect.gen(function* () {
      const files = new Map<string, string>();
      const idle = yield* Deferred.make<void>();
      const store = createSyncStampStore({
        ...backend(files),
        waitUntilIdle: Deferred.await(idle),
      });

      const saving = yield* store
        .save(environmentId, null, stamp)
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Effect.yieldNow;
      expect(files.size).toBe(0);
      yield* Deferred.succeed(idle, undefined);
      yield* Fiber.join(saving);
      expect(files.size).toBe(1);
    }),
  );
});
