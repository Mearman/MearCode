import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { outboxNotices } from "../state/outboxNotices.ts";
import { fileCommandOutboxStorage, makeCommandOutboxStore } from "./commandOutboxStore.ts";
import type { CommandOutboxEntry } from "./storedAction.ts";

const OUTBOX = "command-outbox.json";
const LEGACY = "thread-triage-outbox.json";
const ENVIRONMENT = EnvironmentId.make("environment");

/** Stands in for the device: a store made anew on the same files is the app after a restart. */
const device = (initial: Record<string, string> = {}) => {
  const files = new Map(Object.entries(initial));
  const failing = new Set<"write" | "remove">();
  const written: Array<string> = [];
  let reads = 0;
  const failIf = (step: "write" | "remove") => {
    if (failing.has(step)) throw new Error("disk full");
  };
  return {
    files,
    failing,
    written,
    reads: () => reads,
    start: (canReadLocal?: (entry: CommandOutboxEntry) => boolean) =>
      makeCommandOutboxStore(
        fileCommandOutboxStorage(
          {
            read: async (name) => {
              reads += 1;
              return files.get(name) ?? null;
            },
            write: async (name, text) => {
              failIf("write");
              written.push(name);
              files.set(name, text);
            },
            remove: async (name) => {
              failIf("remove");
              files.delete(name);
            },
          },
          "kept",
        ),
        canReadLocal,
      ),
  };
};

const entry = (id: string, more: Partial<CommandOutboxEntry> = {}): CommandOutboxEntry => ({
  environmentId: ENVIRONMENT,
  threadId: ThreadId.make(`thread-${id}`),
  commandId: CommandId.make(id),
  action: { type: "settle" },
  queuedAt: DateTime.makeUnsafe("2026-12-01T12:00:00.000Z"),
  shown: { thread: "[]", latestRunId: null },
  state: "waiting",
  cursors: [],
  ...more,
});
const read = (store: ReturnType<typeof makeCommandOutboxStore>) => store.update((stored) => stored);

/** As the version before this outbox wrote it. */
const oldEntry = (id: string, more: object = {}) => ({
  environmentId: "environment",
  threadId: `thread-${id}`,
  commandId: id,
  action: { type: "settle" },
  queuedAt: "2026-12-01T12:00:00.000Z",
  seen: '["run-1","completed",3,null,null,null,null,null,null,null,[null,null]]',
  attempted: false,
  ...more,
});

it.effect("imports what the version before stored, once, and keeps what it cannot read", () =>
  Effect.gen(function* () {
    const unreadable = { commandId: "odd", action: { type: "archive" } };
    const { files, failing, start } = device({
      [LEGACY]: JSON.stringify({
        entries: [
          oldEntry("settle"),
          oldEntry("sent", {
            action: { type: "snooze", snoozedUntil: "2099-01-01T00:00:00.000Z" },
            attempted: true,
          }),
          unreadable,
        ],
      }),
    });
    // Killed after the new store was written and before the old one was removed.
    failing.add("remove");
    expect((yield* Effect.exit(read(start())))._tag).toBe("Failure");
    expect(files.has(LEGACY)).toBe(true);
    failing.clear();

    const store = start();
    const imported = yield* read(store);
    expect(imported.entries).toMatchObject([
      {
        commandId: "settle",
        state: "waiting",
        cursors: [],
        shown: { thread: oldEntry("").seen, latestRunId: RunId.make("run-1") },
      },
      { commandId: "sent", state: "attempted", cursors: [] },
    ]);
    expect(imported.unreadable).toEqual([{ id: "odd", kept: false }]);
    expect(files.has(LEGACY)).toBe(false);

    // What cannot be read outlives every change, the removal of its environment included.
    yield* store.clearEnvironment(ENVIRONMENT, { machine: "Laptop" });
    expect(yield* read(start())).toEqual({
      entries: [],
      unreadable: [{ id: "odd", kept: false }],
    });
    expect(files.get(OUTBOX)).toContain(JSON.stringify(unreadable));

    // Told of it, the person keeps it, and deletes it after all.
    yield* store.settleUnreadable(["odd"], "keep");
    expect((yield* read(start())).unreadable).toEqual([{ id: "odd", kept: true }]);
    expect(files.get(OUTBOX)).toContain(JSON.stringify(unreadable));
    yield* store.settleUnreadable(["odd"], "delete");
    expect(files.get(OUTBOX)).not.toContain("odd");
  }),
);

it.effect("keeps text that is no document at all", () =>
  Effect.gen(function* () {
    const { start } = device({ [LEGACY]: "{ cut off" });
    const unreadable = [{ id: JSON.stringify("{ cut off"), kept: false }];
    expect((yield* read(start())).unreadable).toEqual(unreadable);
    expect((yield* read(start())).unreadable).toEqual(unreadable);
  }),
);

it.effect(
  "counts an outbox that is no document, and a payload its app cannot read, as a message",
  () =>
    Effect.gen(function* () {
      const { files, start } = device({ [OUTBOX]: "{ cut off" });
      const store = start();
      const found = [{ id: JSON.stringify({ local: "{ cut off" }), kept: false, hasLocal: true }];
      expect((yield* read(store)).unreadable).toEqual(found);
      yield* store.update(() => [entry("a")]);
      // Still so once the text is kept beside a new entry.
      expect((yield* read(start())).unreadable).toEqual(found);
      expect(files.get(OUTBOX)).toContain("{ cut off");

      yield* store.update((stored) => [...stored, entry("b", { local: "from another version" })]);
      const strict = start((local) => typeof local.local !== "string");
      const contents = yield* read(strict);
      expect(contents.entries.map(({ commandId }) => commandId)).toEqual(["a"]);
      expect(new Set(contents.unreadable)).toEqual(
        new Set([...found, { id: "b", kept: false, hasLocal: true }]),
      );
      yield* strict.settleUnreadable(["b"], "delete");
      expect(files.get(OUTBOX)).not.toContain("from another version");
    }),
);

it.effect("keeps a message when its machine leaves, and gives it back only to its account", () =>
  Effect.gen(function* () {
    const { start } = device();
    const message = (id: string) =>
      entry(id, {
        action: {
          type: "message",
          messageId: MessageId.make(id),
          text: id,
          attachments: [],
          creationSource: "web",
        },
      });
    const store = start();
    yield* store.update(() => [message("removed"), entry("settle")]);
    yield* store.clearEnvironment(ENVIRONMENT, { machine: "Laptop" });
    yield* store.update((stored) => [...stored, message("signed out")]);
    yield* store.clearEnvironment(ENVIRONMENT, { machine: "Laptop", account: "a" });
    const states = Effect.suspend(() => read(start())).pipe(
      Effect.map(({ entries }) => entries.map(({ commandId, state }) => [commandId, state])),
    );
    expect(yield* states).toEqual([
      ["removed", "failed"],
      ["signed out", "failed"],
    ]);
    const notices = Effect.suspend(() => read(start())).pipe(Effect.map(outboxNotices));
    // The text that nobody was asked about is told of, and another account's is not.
    expect((yield* notices).map(({ description }) => description)).toEqual(["removed"]);

    yield* start().restoreAccount("b");
    yield* start().restoreAccount("a");
    expect(yield* states).toEqual([
      ["removed", "failed"],
      ["signed out", "waiting"],
    ]);
  }),
);

it.effect("keeps a draft of a removed machine to be shown, and never sends it", () =>
  Effect.gen(function* () {
    const { start } = device();
    const store = start();
    yield* store.keepTexts(ENVIRONMENT, ["  "], { machine: "Laptop" });
    yield* store.keepTexts(ENVIRONMENT, ["a draft"], { machine: "Laptop", account: "a" });
    const shown = Effect.suspend(() => read(start())).pipe(
      Effect.map((contents) => outboxNotices(contents).map(({ description }) => description)),
    );
    expect(yield* shown).toEqual([]);
    yield* start().restoreAccount("a");
    expect(yield* shown).toEqual(["a draft"]);
    expect((yield* read(start())).entries).toMatchObject([{ state: "failed" }]);
  }),
);

it.effect("imports an entry once, also when one import has it twice", () =>
  Effect.gen(function* () {
    const store = device().start();
    const odd = { commandId: "odd" };
    yield* store.importEntries([odd, odd, "cut off", "cut off"]);
    expect((yield* read(store)).unreadable).toHaveLength(2);
  }),
);

it.effect("reads the files once, and a failed write is reported and changes nothing", () =>
  Effect.gen(function* () {
    const { files, failing, reads, start } = device();
    yield* start().update(() => [entry("a")]);
    const store = start();
    const before = reads();
    yield* read(store);
    yield* read(store);
    expect(reads() - before).toBe(3);

    failing.add("write");
    const failed = yield* Effect.flip(store.update((stored) => [...stored, entry("b")]));
    expect(failed._tag).toBe("CommandOutboxStorageError");
    expect((yield* read(store)).entries.map(({ commandId }) => commandId)).toEqual(["a"]);
    expect(files.get(OUTBOX)).not.toContain('"b"');
  }),
);

it.effect("adds each run of the server that is reached to attempted entries only", () =>
  Effect.gen(function* () {
    const { start, written } = device();
    const before = start();
    yield* before.update(() => [
      entry("sent", { state: "attempted", cursors: [{ eventLogId: "one", sequence: 5 }] }),
      entry("waiting"),
      entry("imported", { state: "attempted" }),
      entry("elsewhere", { state: "attempted", environmentId: EnvironmentId.make("other") }),
    ]);
    yield* before.recordReached(ENVIRONMENT, { eventLogId: "one", snapshotSequence: 7 });
    yield* before.recordReached(ENVIRONMENT, { eventLogId: "one", snapshotSequence: 6 });
    // A thread at work adds a point with every batch, which does not write the entries again.
    expect(written).toEqual([OUTBOX, "command-outbox-cursors.json"]);

    // After a restart, the first sync is with a restored server: its history is shorter.
    const store = start();
    yield* store.recordReached(ENVIRONMENT, { eventLogId: "two@links", snapshotSequence: 4 });
    expect(store.newestReached(ENVIRONMENT)).toEqual({ eventLogId: "two", sequence: 4 });
    expect((yield* read(start())).entries.map(({ cursors }) => cursors)).toEqual([
      [
        { eventLogId: "one", sequence: 7 },
        { eventLogId: "two", sequence: 4 },
      ],
      [],
      [],
      [],
    ]);

    // Later attempts of an entry that went back to waiting start from nothing.
    yield* store.update((stored) =>
      stored.map((stale) => ({ ...stale, state: "waiting" as const, cursors: [] })),
    );
    expect((yield* read(start())).entries.map(({ cursors }) => cursors)).toEqual([[], [], [], []]);
  }),
);
