import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { vi } from "vite-plus/test";

import { makeBrowserCommandOutboxStore } from "./commandOutboxStore";

const LEGACY = "t3code:thread-triage-outbox";
const oldEntry = (id: string) => ({
  environmentId: "environment",
  threadId: `thread-${id}`,
  commandId: id,
  action: { type: "settle" },
  queuedAt: "2026-12-01T12:00:00.000Z",
  seen: "[null]",
  attempted: false,
});
const deleteOutbox = Effect.promise(
  () =>
    new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase("t3code:command-outbox");
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    }),
);
const ids = (store: ReturnType<typeof makeBrowserCommandOutboxStore>) =>
  store
    .update((stored) => stored)
    .pipe(Effect.map(({ entries }) => entries.map(({ commandId }) => String(commandId))));

it.effect("imports the old store once for all tabs, and tells other tabs of a change", () =>
  Effect.gen(function* () {
    yield* deleteOutbox;
    localStorage.setItem(LEGACY, JSON.stringify({ entries: [oldEntry("a"), oldEntry("b")] }));
    const [one, two] = [makeBrowserCommandOutboxStore(), makeBrowserCommandOutboxStore()];
    expect(yield* Effect.all([ids(one), ids(two)], { concurrency: "unbounded" })).toEqual([
      ["a", "b"],
      ["a", "b"],
    ]);
    expect(localStorage.getItem(LEGACY)).toBeNull();

    const listening = yield* Deferred.make<void>();
    const told = yield* two.changes.pipe(
      Stream.merge(Stream.fromEffectDrain(Deferred.succeed(listening, undefined))),
      Stream.runHead,
      Effect.forkChild({ startImmediately: true }),
    );
    yield* Deferred.await(listening);
    yield* one.update((stored) => stored.slice(1));
    yield* Fiber.join(told);
    expect(yield* ids(two)).toEqual(["b"]);
    yield* one.update(() => []);
  }),
);

it.effect("says that nothing outlives the page without storage, and leaves the old one", () =>
  Effect.gen(function* () {
    localStorage.setItem(LEGACY, JSON.stringify({ entries: [oldEntry("a")] }));
    using _open = vi.spyOn(indexedDB, "open").mockImplementation(() => {
      const request = { error: new DOMException("private window") } as IDBOpenDBRequest;
      queueMicrotask(() => request.onerror?.(new Event("error")));
      return request;
    });
    const store = makeBrowserCommandOutboxStore();
    expect(yield* ids(store)).toEqual([]);
    yield* store.keeping.pipe(
      Stream.filter((keeping) => keeping === "until-closed"),
      Stream.runHead,
    );
    expect(localStorage.getItem(LEGACY)).not.toBeNull();
    localStorage.removeItem(LEGACY);
  }),
);
