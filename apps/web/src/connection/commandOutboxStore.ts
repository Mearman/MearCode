import {
  CommandOutboxStorageError,
  makeCommandOutboxStore,
  type OutboxChange,
  type OutboxDocuments,
  type OutboxKeeping,
} from "@t3tools/client-runtime/platform";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

const NAME = "t3code:command-outbox";
const KEYS = ["entries", "cursors"] as const;
/** The `localStorage` key and Web Lock of versions before this store. */
const LEGACY_NAME = "t3code:thread-triage-outbox";

const attempt = <A>(run: (signal: AbortSignal) => Promise<A> | A) =>
  Effect.tryPromise({
    try: async (signal) => run(signal),
    catch: (cause) => CommandOutboxStorageError.of(cause),
  });

const openDatabase = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(NAME);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });

/**
 * Replaces the documents in one transaction, and tells what it changed. IndexedDB runs read-write
 * transactions on one store in turn, across tabs and also on plain HTTP pages, which have no Web
 * Locks.
 */
const modifyIn = (
  database: IDBDatabase,
  signal: AbortSignal,
  next: (stored: OutboxDocuments) => OutboxChange,
) =>
  new Promise<OutboxChange>((resolve, reject) => {
    const transaction = database.transaction(NAME, "readwrite", { durability: "strict" });
    let change: OutboxChange = {};
    let failure: unknown;
    transaction.oncomplete = () => resolve(change);
    transaction.onabort = () => reject(failure ?? transaction.error);
    const store = transaction.objectStore(NAME);
    const entries: IDBRequest<unknown> = store.get("entries");
    const cursors: IDBRequest<unknown> = store.get("cursors");
    const textOf = ({ result }: IDBRequest<unknown>) =>
      typeof result === "string" ? result : null;
    // Requests of one transaction succeed in order, so both are read by now.
    cursors.onsuccess = () => {
      if (signal.aborted) return;
      try {
        change = next({ entries: textOf(entries), cursors: textOf(cursors) });
        for (const key of KEYS) {
          if (change[key] !== undefined) store.put(change[key], key);
        }
      } catch (cause) {
        failure = cause;
        transaction.abort();
      }
    };
  });

/** Exported for tests, which open one store for each tab they stand in for. */
export function makeBrowserCommandOutboxStore() {
  const keepingListeners = new Set<(keeping: OutboxKeeping) => void>();
  let keeping: OutboxKeeping = "kept";
  const setKeeping = (next: OutboxKeeping) => {
    if (keeping === next) return;
    keeping = next;
    for (const listener of keepingListeners) listener(next);
  };

  // Null where the browser offers no storage: `documents` then last as long as the page.
  let database: Promise<IDBDatabase | null> | undefined;
  let documents: OutboxDocuments = { entries: null, cursors: null };
  const forgetDatabase = () => {
    database = undefined;
  };
  const opened = () =>
    (database ??= openDatabase().then(
      async (open) => {
        // Another version of the app, or the browser clearing its data, needs it closed.
        open.onversionchange = () => {
          open.close();
          forgetDatabase();
        };
        open.onclose = forgetDatabase;
        // Plain HTTP pages have no storage manager to ask.
        const persisted = await navigator.storage?.persisted?.().catch(() => false);
        setKeeping(persisted === true ? "kept" : "may-be-removed");
        return open;
      },
      () => {
        setKeeping("until-closed");
        return null;
      },
    ));
  let asked = false;
  /** Asked once there is something to keep: some browsers put the question to the person. */
  const askToKeep = async () => {
    if (asked || keeping === "kept") return;
    asked = true;
    if ((await navigator.storage?.persist?.().catch(() => false)) === true) setKeeping("kept");
  };

  let channel: BroadcastChannel | undefined;
  const tabs = () =>
    typeof BroadcastChannel === "undefined" ? undefined : (channel ??= new BroadcastChannel(NAME));

  return makeCommandOutboxStore({
    modify: (next) =>
      attempt(async (signal) => {
        const open = await opened();
        if (open === null) {
          documents = { ...documents, ...next(documents) };
          return;
        }
        // Other tabs read the points again whenever they need them.
        if ((await modifyIn(open, signal, next)).entries === undefined) return;
        tabs()?.postMessage(null);
        void askToKeep();
      }),
    changes: Stream.callback<void>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const listener = () => Queue.offerUnsafe(queue, undefined);
          tabs()?.addEventListener("message", listener);
          return listener;
        }),
        (listener) => Effect.sync(() => tabs()?.removeEventListener("message", listener)),
      ).pipe(Effect.asVoid),
    ),
    keeping: Stream.callback<OutboxKeeping>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const listener = (next: OutboxKeeping) => {
            Queue.offerUnsafe(queue, next);
          };
          listener(keeping);
          keepingListeners.add(listener);
          return listener;
        }),
        (listener) => Effect.sync(() => keepingListeners.delete(listener)),
      ).pipe(Effect.asVoid),
    ),
    legacy: {
      // Left where it is while this page keeps nothing, for a later one that does.
      read: attempt(async () =>
        (await opened()) === null ? null : window.localStorage.getItem(LEGACY_NAME),
      ),
      remove: (imported) =>
        attempt(() => {
          if (window.localStorage.getItem(LEGACY_NAME) === imported) {
            window.localStorage.removeItem(LEGACY_NAME);
          }
        }),
      // A tab that still runs the version before writes under this lock.
      exclusive: (effect) =>
        "locks" in navigator
          ? Effect.acquireUseRelease(
              Effect.promise(
                () =>
                  new Promise<() => void>((resolve, reject) => {
                    navigator.locks
                      .request(LEGACY_NAME, () => new Promise<void>((done) => resolve(done)))
                      .catch(reject);
                  }),
              ),
              () => effect,
              (release) => Effect.sync(release),
            )
          : effect,
    },
  });
}

/** In IndexedDB, so tabs share it and clearing the environment cache keeps what was not sent. */
export const browserCommandOutboxStore = makeBrowserCommandOutboxStore();
