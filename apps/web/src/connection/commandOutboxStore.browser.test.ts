import type { OutboxKeeping } from "@t3tools/client-runtime/platform";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";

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
const deleteOutbox = () =>
  new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase("t3code:command-outbox");
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
type Store = ReturnType<typeof makeBrowserCommandOutboxStore>;
const ids = async (store: Store) =>
  (await Effect.runPromise(store.update((stored) => stored))).entries.map(
    ({ commandId }) => commandId as string,
  );
const keepingOf = (store: Store, matches: (keeping: OutboxKeeping) => boolean) =>
  Effect.runPromise(store.keeping.pipe(Stream.filter(matches), Stream.runHead));

it("imports the old store once for all tabs, and tells other tabs of a change", async () => {
  await deleteOutbox();
  localStorage.setItem(LEGACY, JSON.stringify({ entries: [oldEntry("a"), oldEntry("b")] }));
  const [one, two] = [makeBrowserCommandOutboxStore(), makeBrowserCommandOutboxStore()];
  expect(await Promise.all([ids(one), ids(two)])).toEqual([
    ["a", "b"],
    ["a", "b"],
  ]);
  expect(localStorage.getItem(LEGACY)).toBeNull();

  const told = Effect.runFork(Stream.runHead(two.changes));
  // Repeated, as the listener may not be attached yet.
  await vi.waitFor(async () => {
    await Effect.runPromise(one.update((stored) => stored.slice(1).concat(stored.slice(0, 1))));
    expect(told.pollUnsafe()).toBeDefined();
  });
  await Effect.runPromise(one.update((stored) => stored.slice(1)));
  expect(await ids(two)).toHaveLength(1);
  await Effect.runPromise(one.update(() => []));
});

it("says that nothing outlives the page without storage, and leaves the old store alone", async () => {
  localStorage.setItem(LEGACY, JSON.stringify({ entries: [oldEntry("a")] }));
  using _open = vi.spyOn(indexedDB, "open").mockImplementation(() => {
    const request = { error: new DOMException("private window") } as IDBOpenDBRequest;
    queueMicrotask(() => request.onerror?.(new Event("error")));
    return request;
  });
  const store = makeBrowserCommandOutboxStore();
  expect(await ids(store)).toEqual([]);
  expect(await keepingOf(store, (keeping) => keeping === "until-closed")).toBeDefined();
  expect(localStorage.getItem(LEGACY)).not.toBeNull();
  localStorage.removeItem(LEGACY);
});
