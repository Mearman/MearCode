import { CommandId, EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { MarkedText, translatableMessage } from "../errors/translatable.ts";
import {
  type CommandOutboxEntries,
  CommandOutboxEntry,
  type HistoryCursor,
} from "./storedAction.ts";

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
  /** Entries this version cannot decode, as they are stored. They stay stored. */
  readonly unreadable: ReadonlyArray<unknown>;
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
  /** For an environment that a person removed. Entries that cannot be read stay. */
  readonly clearEnvironment: (
    environmentId: EnvironmentId,
  ) => Effect.Effect<void, CommandOutboxStorageError>;
  /** Emits when another writer, such as another tab, changed what is stored. */
  readonly changes: Stream.Stream<void>;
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

export interface CommandOutboxStorage {
  /** Replaces the stored text with `next(stored)`, or keeps it when that is null. */
  readonly modify: (
    next: (stored: string | null) => string | null,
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
  Schema.Struct({ entries: Schema.Array(Schema.Unknown) }),
);
const decodeDocument = Schema.decodeUnknownOption(StoredDocument);
const encodeDocument = Schema.encodeSync(StoredDocument);
const decodeEntry = Schema.decodeUnknownOption(CommandOutboxEntry);
const encodeEntry = Schema.encodeSync(CommandOutboxEntry);

/** The stored text's entries as they are stored. Text that is no document is one unreadable entry. */
const rawEntries = (text: string | null): ReadonlyArray<unknown> =>
  text === null
    ? []
    : Option.match(decodeDocument(text), {
        onNone: () => [text],
        onSome: ({ entries }) => entries,
      });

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
const decodeSeen = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.Unknown)),
);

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

const hasCommandId = Schema.is(Schema.Struct({ commandId: Schema.String }));
/** Tells whether an entry is already stored, also one that cannot be decoded. */
const identityOf = (raw: unknown) => (hasCommandId(raw) ? raw.commandId : JSON.stringify(raw));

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

export function makeCommandOutboxStore(storage: CommandOutboxStorage): CommandOutboxStoreShape {
  // Platforms whose `modify` reads and writes in separate steps rely on this to not interleave.
  const lock = Semaphore.makeUnsafe(1);
  const newest = new Map<EnvironmentId, HistoryCursor>();
  /** As this process last read or wrote it. */
  let known: CommandOutboxEntries = [];

  const { legacy } = storage;
  const importNow =
    legacy === undefined
      ? Effect.void
      : Effect.gen(function* () {
          const text = yield* legacy.read;
          if (text === null) return;
          yield* storage.modify((stored) => {
            const held = rawEntries(stored);
            const ids = new Set(held.map(identityOf));
            const added = rawEntries(text)
              .filter((raw) => !ids.has(identityOf(raw)))
              .map(importedEntry);
            return added.length === 0 ? null : encodeDocument({ entries: [...held, ...added] });
          });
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

  const update: CommandOutboxStoreShape["update"] = (change) =>
    lock.withPermits(1)(
      importLegacy.pipe(
        Effect.andThen(
          Effect.suspend(() => {
            let contents: CommandOutboxContents = { entries: [], unreadable: [] };
            return storage
              .modify((text) => {
                const raws = new Map<CommandOutboxEntry, unknown>();
                const unreadable: Array<unknown> = [];
                for (const raw of rawEntries(text)) {
                  const entry = Option.getOrUndefined(decodeEntry(raw));
                  if (entry === undefined) unreadable.push(raw);
                  else raws.set(entry, raw);
                }
                const stored = [...raws.keys()];
                const entries = change(stored);
                contents = { entries, unreadable };
                return entries === stored
                  ? null
                  : encodeDocument({
                      entries: [
                        ...entries.map((entry) => raws.get(entry) ?? encodeEntry(entry)),
                        ...unreadable,
                      ],
                    });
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

  return {
    update,
    changes: storage.changes ?? Stream.empty,
    keeping: storage.keeping,
    clearEnvironment: (environmentId) =>
      update((entries) =>
        entries.some((entry) => entry.environmentId === environmentId)
          ? entries.filter((entry) => entry.environmentId !== environmentId)
          : entries,
      ).pipe(Effect.asVoid),
    newestReached: (environmentId) => newest.get(environmentId),
    recordReached: (environmentId, { eventLogId, snapshotSequence }) =>
      Effect.suspend(() => {
        if (eventLogId === undefined) return Effect.void;
        const reached = { eventLogId: serverRunOf(eventLogId), sequence: snapshotSequence };
        const previous = newest.get(environmentId);
        const sameRun = previous?.eventLogId === reached.eventLogId;
        if (!sameRun || previous.sequence < reached.sequence) newest.set(environmentId, reached);
        const lacks = (entry: CommandOutboxEntry) =>
          entry.environmentId === environmentId &&
          entry.state === "attempted" &&
          withCursor(entry.cursors, reached) !== entry.cursors;
        // Every event of a working thread comes by here. Storage is read for a run that is new to
        // this process, where another tab or an earlier start may have attempted something.
        if (sameRun && !known.some(lacks)) return Effect.void;
        return update((entries) =>
          entries.some(lacks)
            ? entries.map((entry) =>
                lacks(entry) ? { ...entry, cursors: withCursor(entry.cursors, reached) } : entry,
              )
            : entries,
        ).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Could not store how far the environment was synced.").pipe(
              Effect.annotateLogs({ environmentId, cause: error.cause }),
            ),
          ),
          Effect.asVoid,
        );
      }),
  };
}

/** Storage for as long as the process runs, for tests and browsers that offer nothing else. */
export const memoryCommandOutboxStorage = (): CommandOutboxStorage => {
  let text: string | null = null;
  return {
    modify: (next) =>
      Effect.sync(() => {
        text = next(text) ?? text;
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
  const name = "command-outbox.json";
  const legacyName = "thread-triage-outbox.json";
  // Once read, memory matches the files, so the read on each shell status change (several per
  // resume) skips the disk.
  let stored: string | null | undefined;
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
        if (stored === undefined) stored = await files.read(name);
        const text = next(stored);
        if (text === null) return;
        await files.write(name, text);
        stored = text;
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
