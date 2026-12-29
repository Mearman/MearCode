import {
  CommandId,
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { MarkedText, translatableMessage } from "../errors/translatable.ts";
import { type CommandOutboxEntries, CommandOutboxEntry, HistoryCursor } from "./storedAction.ts";

export class CommandOutboxStorageError extends Schema.TaggedError<CommandOutboxStorageError>()(
  "CommandOutboxStorageError",
  { cause: Schema.Defect(), message: Schema.String, i18nMessage: Schema.optionalKey(MarkedText) },
) {
  static of(cause: unknown) {
    return new CommandOutboxStorageError({
      cause,
      ...translatableMessage(msg("Could not save the change on this device for later sync.")),
    });
  }
}

/**
 * How long the device keeps what is stored: until it is sent, until a browser that promised
 * nothing removes it, or until this page closes.
 */
export type OutboxKeeping = "kept" | "may-be-removed" | "until-closed";

export interface CommandOutboxContents {
  readonly entries: CommandOutboxEntries;
  /** Entries this version cannot decode. They stay stored until the person deletes them. */
  readonly unreadable: ReadonlyArray<UnreadableEntry>;
}

export interface UnreadableEntry {
  readonly id: string;
  /** The person was told of it and chose to keep it. */
  readonly kept: boolean;
  /** It has `local`, so it can be a message that still owns files on this device. */
  readonly hasLocal?: true;
}

/**
 * What a person did that the server has not confirmed, kept apart from the environment cache so
 * clearing the cache does not drop it.
 */
export interface CommandOutboxStoreShape {
  /** Stores `change(entries)` in one step. Returning `entries` itself only reads. */
  readonly update: (
    change: (entries: CommandOutboxEntries) => CommandOutboxEntries,
  ) => Effect.Effect<CommandOutboxContents, CommandOutboxStorageError>;
  /** Applies what the person chose for entries that cannot be read, and leaves any other alone. */
  readonly settleUnreadable: (
    ids: ReadonlyArray<string>,
    choice: "keep" | "delete",
  ) => Effect.Effect<CommandOutboxContents, CommandOutboxStorageError>;
  /**
   * Adds what an app kept in a queue of its own. One that is no entry is stored as it is and counts
   * as unreadable. One that is already stored is left alone, so that a cut-off import can be
   * repeated.
   */
  readonly importEntries: (
    raws: ReadonlyArray<unknown>,
  ) => Effect.Effect<void, CommandOutboxStorageError>;
  /**
   * Replaces each unreadable entry with what `revise` makes of it, for an app that can read by now
   * what it once imported as it was. Undefined leaves the entry alone.
   */
  readonly reviseUnreadable: (
    revise: (raw: unknown) => ReadonlyArray<unknown> | undefined,
  ) => Effect.Effect<void, CommandOutboxStorageError>;
  /**
   * For an environment that a person removed. Entries that cannot be read stay, and so do those
   * with `local`: their app removes them, with the files they own. Messages are set aside with
   * their text, for `account` if the machine left because that account signed out.
   */
  readonly clearEnvironment: (
    environmentId: EnvironmentId,
    left: { readonly machine: string; readonly account?: string | undefined },
  ) => Effect.Effect<void, CommandOutboxStorageError>;
  /** Keeps text that was written for a machine that leaves the list and never sent. */
  readonly keepTexts: (
    environmentId: EnvironmentId,
    texts: ReadonlyArray<string>,
    left: { readonly machine: string; readonly account?: string | undefined },
  ) => Effect.Effect<void, CommandOutboxStorageError>;
  /** Puts back what waited when the account signed out, and tells it of the text kept for it. */
  readonly restoreAccount: (account: string) => Effect.Effect<void, CommandOutboxStorageError>;
  /** Emits when another writer, such as another tab, changed what is stored. */
  readonly changes: Stream.Stream<void>;
  /** Emits after a change of the store that bypasses the outbox. */
  readonly rewrites: Stream.Stream<void>;
  readonly keeping: Stream.Stream<OutboxKeeping>;
  /**
   * Adds a point the device is about to reach to the environment's attempted entries. It has to
   * finish before that point is applied: after a sync with a restored server, only the points kept
   * from before tell that the history was lost.
   */
  readonly recordReached: (
    environmentId: EnvironmentId,
    snapshot: { readonly snapshotSequence: number; readonly eventLogId?: string | undefined },
  ) => Effect.Effect<void>;
  /** The newest point reached in the server's current run, as far as this process knows. */
  readonly newestReached: (environmentId: EnvironmentId) => HistoryCursor | undefined;
}

/**
 * What is stored. The points that attempted entries reached are apart from the entries, because a
 * thread at work adds to them with every batch of events.
 */
export interface OutboxDocuments {
  readonly entries: string | null;
  readonly cursors: string | null;
}
export type OutboxChange = { readonly [Name in keyof OutboxDocuments]?: string };

export interface CommandOutboxStorage {
  /** Replaces the documents that `next(stored)` names, in one step and the entries first. */
  readonly modify: (
    next: (stored: OutboxDocuments) => OutboxChange,
  ) => Effect.Effect<void, CommandOutboxStorageError>;
  readonly changes?: Stream.Stream<void>;
  readonly keeping: Stream.Stream<OutboxKeeping>;
  /** Where versions before this outbox kept settles and snoozes. */
  readonly legacy?: {
    readonly read: Effect.Effect<string | null, CommandOutboxStorageError>;
    /** Removes `text`, or nothing when something else is stored by now. */
    readonly remove: (text: string) => Effect.Effect<void, CommandOutboxStorageError>;
    /** Keeps other writers of the old store out while it is imported. */
    readonly exclusive?: <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, E>;
  };
}

const StoredDocument = Schema.fromJsonString(
  Schema.Struct({
    entries: Schema.Array(Schema.Unknown),
    /** Ids of unreadable entries that the person chose to keep. */
    kept: Schema.optionalKey(Schema.Array(Schema.String)),
    /**
     * What was ever imported, so that an old store that outlives its import brings nothing back that
     * was sent or deleted since. Written in one step with the entries.
     */
    imported: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
);
const StoredCursors = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Array(HistoryCursor)),
);
const decodeCursors = Schema.decodeUnknownOption(StoredCursors);
const encodeCursors = Schema.encodeSync(StoredCursors);
const decodeDocument = Schema.decodeUnknownOption(StoredDocument);
const encodeDocument = Schema.encodeSync(StoredDocument);
const decodeEntry = Schema.decodeUnknownOption(CommandOutboxEntry);
const encodeEntry = Schema.encodeSync(CommandOutboxEntry);

/** The stored text with its entries as they are, or none for text that is no document. */
const documentIn = (text: string | null): Option.Option<typeof StoredDocument.Type> =>
  text === null ? Option.some({ entries: [] }) : decodeDocument(text);
/**
 * What the outbox stored. Text that is no document is one unreadable entry, and has `local` because
 * the messages in it can own files.
 */
const rawDocument = (text: string | null) =>
  Option.getOrElse(documentIn(text), () => ({ entries: [{ local: text }] }));

const LegacyTriage = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  commandId: CommandId,
  action: Schema.Union([
    Schema.Struct({ type: Schema.Literal("settle") }),
    Schema.Struct({ type: Schema.Literal("snooze"), snoozedUntil: Schema.String }),
  ]),
  queuedAt: Schema.DateTimeUtcFromString,
  seen: Schema.String,
  attempted: Schema.optionalKey(Schema.Boolean),
});
const decodeLegacyTriage = Schema.decodeUnknownOption(LegacyTriage);
const decodeSeen = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.Unknown)));

/** An entry of the store before this one, or its stored form when that cannot be decoded. */
const importedEntry = (raw: unknown): unknown =>
  Option.match(decodeLegacyTriage(raw), {
    onNone: () => raw,
    onSome: ({ seen, attempted, ...entry }) => {
      const latestRunId = Option.getOrUndefined(decodeSeen(seen))?.[0];
      return encodeEntry({
        ...entry,
        shown: {
          thread: seen,
          latestRunId: typeof latestRunId === "string" ? RunId.make(latestRunId) : null,
        },
        // Versions that did not store it may have sent the entry.
        state: attempted === false ? "waiting" : "attempted",
        cursors: [],
      });
    },
  });

const hasLocal = Schema.is(Schema.Struct({ local: Schema.Unknown }));
/** A short name for what has no command id, which can be a whole unreadable file. */
const digestOf = (raw: unknown) => {
  const text = JSON.stringify(raw);
  // cyrb53: two 32-bit lanes, so that two different records hardly ever share a name.
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const hash = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return `raw-${text.length}-${hash.toString(36)}`;
};
const hasCommandId = Schema.is(Schema.Struct({ commandId: Schema.String }));
/** Tells whether an entry is already stored, also one that cannot be decoded. */
const identityOf = (raw: unknown) => (hasCommandId(raw) ? raw.commandId : digestOf(raw));

const storedCursors = (text: string | null): typeof StoredCursors.Type =>
  text === null ? {} : Option.getOrElse(decodeCursors(text), () => ({}));

/** The server's run. A shell's log id also names the policy that its rows were read under. */
export const serverRunOf = (eventLogId: string) => eventLogId.replace(/@.*$/, "");

/** `cursors` with `reached`, one for each server run and the newest of it. */
export const withCursor = (
  cursors: ReadonlyArray<HistoryCursor>,
  reached: HistoryCursor,
): ReadonlyArray<HistoryCursor> => {
  const held = cursors.find(({ eventLogId }) => eventLogId === reached.eventLogId);
  if (held === undefined) return [...cursors, reached];
  return held.sequence >= reached.sequence
    ? cursors
    : cursors.map((cursor) => (cursor === held ? reached : cursor));
};

/**
 * `canReadLocal` tells whether the app can read the `local` of an entry. One that it cannot read
 * counts as unreadable, since nothing would send or show it.
 */
export function makeCommandOutboxStore(
  storage: CommandOutboxStorage,
  canReadLocal: (entry: CommandOutboxEntry) => boolean = () => true,
): CommandOutboxStoreShape {
  const readEntry = (raw: unknown) =>
    decodeEntry(raw).pipe(
      Option.filter((entry) => entry.local === undefined || canReadLocal(entry)),
      Option.getOrUndefined,
    );
  let parsed: { readonly text: string | null; readonly document: typeof StoredDocument.Type } = {
    text: null,
    document: { entries: [] },
  };
  /** Parses a text once: each shell status reads it, and old messages can hold whole images. */
  const documentOf = (text: string | null) => {
    if (parsed.text !== text) parsed = { text, document: rawDocument(text) };
    return parsed.document;
  };
  // Platforms whose `modify` reads and writes in separate steps rely on this to not interleave.
  const lock = Semaphore.makeUnsafe(1);
  const newest = new Map<EnvironmentId, HistoryCursor>();
  const rewriteListeners = new Set<() => void>();
  const announceRewrite = Effect.sync(() => {
    for (const listener of rewriteListeners) listener();
  });
  /** As this process last read or wrote it. */
  let known: CommandOutboxEntries = [];

  /** Adds those of `raws` that are not stored yet, each as `entryOf` makes it. */
  const addRaws = (raws: ReadonlyArray<unknown>, entryOf: (raw: unknown) => unknown) =>
    storage.modify((stored) => {
      const held = documentOf(stored.entries);
      const imported = new Set(held.imported);
      const ids = new Set(held.entries.map(identityOf));
      const added: Array<unknown> = [];
      const before = imported.size;
      for (const raw of raws) {
        const id = identityOf(raw);
        if (!imported.has(id) && !ids.has(id)) added.push(entryOf(raw));
        ids.add(id);
        imported.add(id);
      }
      return imported.size === before
        ? {}
        : {
            entries: encodeDocument({
              ...held,
              entries: [...held.entries, ...added],
              imported: [...imported],
            }),
          };
    });

  const { legacy } = storage;
  const importNow =
    legacy === undefined
      ? Effect.void
      : Effect.gen(function* () {
          const text = yield* legacy.read;
          if (text === null) return;
          const { entries } = Option.getOrElse(documentIn(text), () => ({ entries: [text] }));
          yield* addRaws(entries, importedEntry);
          yield* legacy.remove(text);
        });
  // Before every read, so that nothing is delivered while its old copy could be imported again.
  const importLegacy =
    legacy === undefined
      ? Effect.void
      : legacy.read.pipe(
          Effect.flatMap((text) =>
            text === null ? Effect.void : (legacy.exclusive?.(importNow) ?? importNow),
          ),
        );

  const modify = (
    change: (contents: CommandOutboxContents) => {
      readonly entries: CommandOutboxEntries;
      readonly unreadable: ReadonlyArray<UnreadableEntry>;
    },
  ) =>
    lock.withPermits(1)(
      importLegacy.pipe(
        Effect.andThen(
          Effect.suspend(() => {
            let contents: CommandOutboxContents = { entries: [], unreadable: [] };
            return storage
              .modify((texts) => {
                const document = documentOf(texts.entries);
                const reached = storedCursors(texts.cursors);
                const raws = new Map<CommandOutboxEntry, unknown>();
                const unreadable = new Map<UnreadableEntry, unknown>();
                for (const raw of document.entries) {
                  const entry = readEntry(raw);
                  if (entry === undefined) {
                    const id = identityOf(raw);
                    unreadable.set(
                      {
                        id,
                        kept: document.kept?.includes(id) === true,
                        ...(hasLocal(raw) ? { hasLocal: true as const } : {}),
                      },
                      raw,
                    );
                    continue;
                  }
                  const cursors = (reached[entry.commandId] ?? []).reduce(
                    withCursor,
                    entry.cursors,
                  );
                  raws.set(cursors === entry.cursors ? entry : { ...entry, cursors }, raw);
                }
                const stored = { entries: [...raws.keys()], unreadable: [...unreadable.keys()] };
                contents = change(stored);
                if (
                  contents.entries === stored.entries &&
                  contents.unreadable === stored.unreadable
                ) {
                  return {};
                }
                const kept = contents.unreadable.flatMap((entry) => (entry.kept ? entry.id : []));
                const isAttempted = new Set<string>(
                  contents.entries.flatMap((entry) =>
                    entry.state === "attempted" ? entry.commandId : [],
                  ),
                );
                const cursors = Object.entries(reached).filter(([id]) => isAttempted.has(id));
                return {
                  entries: encodeDocument({
                    entries: [
                      ...contents.entries.map((entry) => raws.get(entry) ?? encodeEntry(entry)),
                      ...contents.unreadable.map(
                        (entry) =>
                          unreadable.get(entry) ??
                          document.entries.find((raw) => identityOf(raw) === entry.id),
                      ),
                    ],
                    ...(kept.length === 0 ? {} : { kept }),
                    ...(document.imported === undefined ? {} : { imported: document.imported }),
                  }),
                  ...(cursors.length === Object.keys(reached).length
                    ? {}
                    : { cursors: encodeCursors(Object.fromEntries(cursors)) }),
                };
              })
              .pipe(
                Effect.map(() => {
                  known = contents.entries;
                  return contents;
                }),
              );
          }),
        ),
      ),
    );
  const update: CommandOutboxStoreShape["update"] = (change) =>
    modify((contents) => ({ ...contents, entries: change(contents.entries) }));

  /** Adds `reached` to the cursors of `ids`, without touching the entries. */
  const addCursor = (ids: ReadonlyArray<CommandId>, reached: HistoryCursor) =>
    lock.withPermits(1)(
      storage.modify(({ cursors }) => {
        const held = storedCursors(cursors);
        const added = ids.flatMap((id) => {
          const before = held[id] ?? [];
          const after = withCursor(before, reached);
          return after === before ? [] : [[id, after] as const];
        });
        return added.length === 0
          ? {}
          : { cursors: encodeCursors({ ...held, ...Object.fromEntries(added) }) };
      }),
    );

  // Untraced: every event of a working thread comes by here.
  const recordReached: CommandOutboxStoreShape["recordReached"] = Effect.fnUntraced(
    function* (environmentId, { eventLogId, snapshotSequence }) {
      if (eventLogId === undefined) return;
      const reached = { eventLogId: serverRunOf(eventLogId), sequence: snapshotSequence };
      const previous = newest.get(environmentId);
      const isKnownRun = previous?.eventLogId === reached.eventLogId;
      if (!isKnownRun || previous.sequence < reached.sequence) newest.set(environmentId, reached);
      // Another tab or an earlier start may have attempted something before this run.
      if (!isKnownRun) yield* update((entries) => entries);
      const lacking = known
        .filter(
          (entry) =>
            entry.environmentId === environmentId &&
            entry.state === "attempted" &&
            // One without a point from its first attempt, such as an imported entry, can never tell
            // whether the history is whole. A later point would hide that.
            entry.cursors.length > 0 &&
            withCursor(entry.cursors, reached) !== entry.cursors,
        )
        .map((entry) => entry.commandId);
      if (lacking.length === 0) return;
      yield* addCursor(lacking, reached);
      known = known.map((entry) =>
        lacking.includes(entry.commandId)
          ? { ...entry, cursors: withCursor(entry.cursors, reached) }
          : entry,
      );
    },
    (effect, environmentId) =>
      effect.pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not store how far the environment was synced.").pipe(
            Effect.annotateLogs({ environmentId, cause: error.cause }),
          ),
        ),
      ),
  );

  return {
    update,
    changes: storage.changes ?? Stream.empty,
    keeping: storage.keeping,
    settleUnreadable: (ids, choice) =>
      modify((contents) => ({
        ...contents,
        unreadable:
          choice === "delete"
            ? contents.unreadable.filter(({ id }) => !ids.includes(id))
            : contents.unreadable.map((entry) =>
                ids.includes(entry.id) ? { ...entry, kept: true } : entry,
              ),
      })),
    rewrites: Stream.callback<void>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const listener = () => void Queue.offerUnsafe(queue, undefined);
          rewriteListeners.add(listener);
          return listener;
        }),
        (listener) => Effect.sync(() => rewriteListeners.delete(listener)),
      ).pipe(Effect.asVoid),
    ),
    importEntries: (raws) =>
      raws.length === 0
        ? Effect.void
        : lock
            .withPermits(1)(addRaws(raws, (raw) => raw))
            .pipe(Effect.andThen(announceRewrite)),
    reviseUnreadable: (revise) =>
      lock
        .withPermits(1)(
          storage.modify((stored) => {
            const held = documentOf(stored.entries);
            const revised = new Map(
              held.entries.flatMap((raw) => {
                const next = readEntry(raw) === undefined ? revise(raw) : undefined;
                return next === undefined ? [] : [[raw, next] as const];
              }),
            );
            if (revised.size === 0) return {};
            const ids = new Set(
              held.entries.flatMap((raw) => (revised.has(raw) ? [] : identityOf(raw))),
            );
            const entries = held.entries.flatMap(
              (raw) => revised.get(raw)?.filter((next) => !ids.has(identityOf(next))) ?? [raw],
            );
            return { entries: encodeDocument({ ...held, entries }) };
          }),
        )
        .pipe(Effect.andThen(announceRewrite)),
    clearEnvironment: (environmentId, { machine, account }) =>
      update((entries) => {
        const isCleared = (entry: CommandOutboxEntry) =>
          entry.environmentId === environmentId &&
          entry.local === undefined &&
          entry.setAside === undefined;
        if (!entries.some(isCleared)) return entries;
        return entries.flatMap((entry): CommandOutboxEntries => {
          if (!isCleared(entry)) return [entry];
          if (!("text" in entry.action)) return [];
          const setAside = {
            machine,
            state: entry.state,
            ...(account === undefined ? {} : { account }),
          };
          return [{ ...entry, state: "failed", setAside }];
        });
      }).pipe(Effect.andThen(announceRewrite)),
    keepTexts: Effect.fnUntraced(function* (environmentId, texts, { machine, account }) {
      const written = texts.filter((text) => text.trim() !== "");
      if (written.length === 0) return;
      const queuedAt = yield* DateTime.now;
      const kept = written.map((text, index): CommandOutboxEntry => {
        const id = `kept:${environmentId}:${DateTime.toEpochMillis(queuedAt)}:${index}`;
        return {
          commandId: CommandId.make(id),
          environmentId,
          threadId: ThreadId.make(id),
          action: {
            type: "message",
            messageId: MessageId.make(id),
            text,
            attachments: [],
            creationSource: "web",
          },
          queuedAt,
          shown: { thread: null, latestRunId: null },
          state: "failed",
          cursors: [],
          setAside: {
            machine,
            state: "failed",
            draft: true,
            ...(account === undefined ? {} : { account }),
          },
        };
      });
      yield* update((entries) => [...entries, ...kept]);
      yield* announceRewrite;
    }),
    restoreAccount: (account) =>
      update((entries) =>
        entries.some((entry) => entry.setAside?.account === account)
          ? entries.map((entry) => {
              if (entry.setAside?.account !== account) return entry;
              const { setAside, ...rest } = entry;
              const { account: _account, ...kept } = setAside;
              return setAside.draft === true
                ? { ...rest, setAside: kept }
                : { ...rest, state: setAside.state };
            })
          : entries,
      ).pipe(Effect.andThen(announceRewrite)),
    newestReached: (environmentId) => newest.get(environmentId),
    recordReached,
  };
}

/** Storage for as long as the process runs, for tests and browsers that offer nothing else. */
export const memoryCommandOutboxStorage = (): CommandOutboxStorage => {
  let documents: OutboxDocuments = { entries: null, cursors: null };
  return {
    modify: (next) =>
      Effect.sync(() => {
        documents = { ...documents, ...next(documents) };
      }),
    keeping: Stream.make("until-closed"),
  };
};

/** Files that only this process writes. */
export interface CommandOutboxFiles {
  readonly read: (name: string) => Promise<string | null>;
  /** Replaces the whole file, or leaves it as it was. */
  readonly write: (name: string, text: string) => Promise<void>;
  readonly remove: (name: string) => Promise<void>;
}

/** The outbox of an app that has its files to itself. */
export const fileCommandOutboxStorage = (
  files: CommandOutboxFiles,
  keeping: OutboxKeeping,
): CommandOutboxStorage => {
  const names = { entries: "command-outbox.json", cursors: "command-outbox-cursors.json" };
  const legacyName = "thread-triage-outbox.json";
  // Once read, memory matches the files, so the read on each shell status change (several per
  // resume) skips the disk.
  let stored: OutboxDocuments | undefined;
  let legacy: string | null | undefined;
  // An interrupted step's promise keeps running, so steps queue here rather than on the fiber.
  let settled: Promise<void> = Promise.resolve();
  const inOrder = <A>(step: () => Promise<A>) =>
    Effect.tryPromise({
      try: () => {
        const run = settled.then(step);
        settled = run.then(
          () => undefined,
          () => undefined,
        );
        return run;
      },
      catch: (cause) => CommandOutboxStorageError.of(cause),
    });
  return {
    keeping: Stream.make(keeping),
    modify: (next) =>
      inOrder(async () => {
        stored ??= {
          entries: await files.read(names.entries),
          cursors: await files.read(names.cursors),
        };
        const { entries, cursors } = next(stored);
        if (entries !== undefined) {
          await files.write(names.entries, entries);
          stored = { ...stored, entries };
        }
        if (cursors !== undefined) {
          await files.write(names.cursors, cursors);
          stored = { ...stored, cursors };
        }
      }),
    legacy: {
      read: Effect.suspend(() =>
        legacy === undefined
          ? inOrder(async () => (legacy ??= await files.read(legacyName)))
          : Effect.succeed(legacy),
      ),
      remove: () =>
        inOrder(async () => {
          await files.remove(legacyName);
          legacy = null;
        }),
    },
  };
};

export class CommandOutboxStore extends Context.Reference<CommandOutboxStoreShape>(
  "@t3tools/client-runtime/platform/CommandOutboxStore",
  { defaultValue: () => makeCommandOutboxStore(memoryCommandOutboxStorage()) },
) {}
