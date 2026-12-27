import { expect, it } from "@effect/vitest";
import { CommandId, EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { fileCommandOutboxStorage, makeCommandOutboxStore } from "./commandOutboxStore.ts";
import type { CommandOutboxEntry } from "./storedAction.ts";

const OUTBOX = "command-outbox.json";
const LEGACY = "thread-triage-outbox.json";
const ENVIRONMENT = EnvironmentId.make("environment");

/** Stands in for the device: a store made anew on the same files is the app after a restart. */
const device = (initial: Record<string, string> = {}) => {
  const files = new Map(Object.entries(initial));
  const failing = new Set<"write" | "remove">();
  let reads = 0;
  const failIf = (step: "write" | "remove") => {
    if (failing.has(step)) throw new Error("disk full");
  };
  return {
    files,
    failing,
    reads: () => reads,
    start: () =>
      makeCommandOutboxStore(
        fileCommandOutboxStorage(
          {
            read: async (name) => {
              reads += 1;
              return files.get(name) ?? null;
            },
            write: async (name, text) => {
              failIf("write");
              files.set(name, text);
            },
            remove: async (name) => {
              failIf("remove");
              files.delete(name);
            },
          },
          "kept",
        ),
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
    expect(imported.unreadable).toEqual([unreadable]);
    expect(files.has(LEGACY)).toBe(false);

    // What cannot be read outlives every change, the removal of its environment included.
    yield* store.clearEnvironment(ENVIRONMENT);
    expect(yield* read(start())).toEqual({ entries: [], unreadable: [unreadable] });
  }),
);

it.effect("keeps text that is no document at all", () =>
  Effect.gen(function* () {
    const { start } = device({ [LEGACY]: "{ cut off" });
    expect((yield* read(start())).unreadable).toEqual(["{ cut off"]);
    expect((yield* read(start())).unreadable).toEqual(["{ cut off"]);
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
    expect(reads() - before).toBe(2);

    failing.add("write");
    const failed = yield* Effect.flip(store.update((stored) => [...stored, entry("b")]));
    expect(failed._tag).toBe("CommandOutboxStorageError");
    expect((yield* read(store)).entries.map(({ commandId }) => commandId)).toEqual(["a"]);
    expect(files.get(OUTBOX)).not.toContain('"b"');
  }),
);

it.effect("adds each run of the server that is reached to attempted entries only", () =>
  Effect.gen(function* () {
    const { start } = device();
    const before = start();
    yield* before.update(() => [
      entry("sent", { state: "attempted", cursors: [{ eventLogId: "one", sequence: 5 }] }),
      entry("waiting"),
      entry("elsewhere", { state: "attempted", environmentId: EnvironmentId.make("other") }),
    ]);
    yield* before.recordReached(ENVIRONMENT, { eventLogId: "one", snapshotSequence: 7 });
    yield* before.recordReached(ENVIRONMENT, { eventLogId: "one", snapshotSequence: 6 });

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
    ]);
  }),
);
