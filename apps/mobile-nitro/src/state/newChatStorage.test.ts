import {
  type CommandOutboxEntry,
  fileCommandOutboxStorage,
  makeCommandOutboxStore,
} from "@t3tools/client-runtime/platform";
import { CommandId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { cacheOutboxFiles } from "./commandOutboxFiles.ts";
import { canReadNewChat, createNewChatStorage } from "./newChatStorage.ts";

const OLD_FILE = "thread-outbox.json";

/** Stands in for the device: `start` is the app after a restart. */
const device = (stored: Record<string, string>) => {
  const disk = new Map(Object.entries(stored));
  /** `ignore-remove` is Android, where a delete that fails still resolves. */
  const failing = new Set<"write" | "remove" | "ignore-remove">();
  const files = cacheOutboxFiles(() => ({
    readCacheFile: async (name) => disk.get(name),
    writeCacheFile: async (name, text) => {
      if (failing.has("write")) throw new Error("disk full");
      disk.set(name, text);
    },
    removeCacheFiles: async (name) => {
      if (failing.has("remove")) throw new Error("not permitted");
      // Only the old file: what the app can remove, it removes.
      if (failing.has("ignore-remove") && name === OLD_FILE) return;
      disk.delete(name);
    },
  }));
  return {
    disk,
    failing,
    start: () => {
      const store = makeCommandOutboxStore(
        fileCommandOutboxStorage(files, "may-be-removed"),
        canReadNewChat,
      );
      return { store, chats: createNewChatStorage(store, files) };
    },
  };
};

const oldFile = (chats: ReadonlyArray<unknown>) => ({ [OLD_FILE]: JSON.stringify({ chats }) });

/** A chat as the versions before the shared outbox stored it. */
const oldChat = (id: string, more: object = {}) => ({
  environmentId: "environment",
  threadId: `thread-${id}`,
  messageId: id,
  commandId: `command-${id}`,
  text: `Text of ${id}`,
  attachments: [],
  title: `Title of ${id}`,
  modelSelection: { instanceId: "codex", model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  projectId: "project",
  projectTitle: "Project",
  projectCwd: "/repo",
  workspaceMode: "worktree",
  branch: "main",
  startFromOrigin: true,
  createdAt: "2026-12-16T12:00:00.000Z",
  ...more,
});
const photo = {
  id: "photo",
  kind: "image",
  path: "composer-attachments/photo.png",
  name: "photo.png",
  mimeType: "image/png",
  sizeBytes: 10,
  width: 1,
  height: 1,
  thumbnailPath: "",
};
const chats = [
  oldChat("first"),
  oldChat("paired", {
    pairingId: "pairing",
    attachments: [photo],
    repositories: ["/repo/api"],
    pullRequestReference: "https://example.com/pull/123",
    group: { id: "group", name: "Group" },
  }),
  oldChat("refused", { failure: "The project is gone." }),
];
const settle: CommandOutboxEntry = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("settled"),
  commandId: CommandId.make("settle"),
  action: { type: "settle" },
  queuedAt: DateTime.makeUnsafe("2026-12-16T12:00:00.000Z"),
  shown: { thread: "[]", latestRunId: null },
  state: "waiting",
  cursors: [],
};

const load = (storage: ReturnType<typeof createNewChatStorage>) =>
  Effect.promise(() => storage.load());

it.effect("moves the chats that the version before stored into the shared outbox, once", () =>
  Effect.gen(function* () {
    const { disk, start } = device(oldFile(chats));
    const storage = start().chats;
    expect(yield* load(storage)).toEqual(chats);
    expect([...disk.keys()]).toEqual(["command-outbox.json"]);

    // One that was sent or deleted does not come back.
    const listed = yield* load(storage);
    yield* Effect.promise(() => storage.save(listed.slice(1)));
    expect(yield* load(start().chats)).toEqual(chats.slice(1));
  }),
);

it.effect.each(["remove", "ignore-remove"] as const)(
  "lists the chats of an old file that stays, and brings none of them back (%s)",
  (how) =>
    Effect.gen(function* () {
      const odd = oldChat("odd", { workspaceMode: "from-another-version" });
      const { disk, failing, start } = device(oldFile([odd, ...chats]));
      failing.add(how);
      const { store, chats: storage } = start();
      const listed = yield* load(storage);
      expect(listed).toEqual(chats);
      // Sent, and deleted from the notice about what cannot be read.
      yield* Effect.promise(() => storage.save(listed.slice(1)));
      yield* store.settleUnreadable(["command-odd"], "delete");

      const restarted = start();
      expect(yield* load(restarted.chats)).toEqual(chats.slice(1));
      expect((yield* restarted.store.update((stored) => stored)).unreadable).toEqual([]);
      failing.clear();
      expect(yield* load(start().chats)).toEqual(chats.slice(1));
      expect([...disk.keys()]).toEqual(["command-outbox.json"]);
    }),
);

it.effect("names an unreadable file shortly, and does not bring it back once deleted", () =>
  Effect.gen(function* () {
    const { failing, start } = device({ [OLD_FILE]: `{ cut off ${"x".repeat(5000)}` });
    failing.add("ignore-remove");
    const { store, chats: storage } = start();
    yield* load(storage);
    const { unreadable } = yield* store.update((stored) => stored);
    expect(unreadable).toHaveLength(1);
    expect(unreadable[0]!.id.length).toBeLessThan(40);
    yield* store.settleUnreadable([unreadable[0]!.id], "delete");
    const restarted = start();
    yield* load(restarted.chats);
    expect((yield* restarted.store.update((stored) => stored)).unreadable).toEqual([]);
  }),
);

it.effect("keeps the old file while the shared outbox cannot be written", () =>
  Effect.gen(function* () {
    const { failing, start } = device(oldFile(chats));
    failing.add("write");
    yield* Effect.promise(() => expect(start().chats.load()).rejects.toThrow());
    failing.clear();
    expect(yield* load(start().chats)).toEqual(chats);
  }),
);

it.effect("reports a stored chat that it cannot read, beside the ones that it can", () =>
  Effect.gen(function* () {
    const odd = oldChat("odd", { workspaceMode: "from-another-version" });
    const { disk, start } = device(oldFile([odd, ...chats]));
    const { store, chats: storage } = start();
    expect(yield* load(storage)).toEqual(chats);
    yield* Effect.promise(() => storage.save([]));
    const { unreadable } = yield* store.update((entries) => entries);
    expect(unreadable).toEqual([{ id: "command-odd", kept: false }]);
    expect(disk.get("command-outbox.json")).toContain("from-another-version");
  }),
);

it.effect("leaves the other entries of the shared outbox alone", () =>
  Effect.gen(function* () {
    const { store, chats: storage } = device(oldFile(chats)).start();
    yield* store.update(() => [settle]);
    const loaded = yield* load(storage);
    yield* Effect.promise(() => storage.save(loaded.slice(0, 1)));
    const ids = store
      .update((stored) => stored)
      .pipe(Effect.map(({ entries }) => entries.map(({ commandId }) => commandId)));
    expect(yield* ids).toEqual(["settle", "command-first"]);
    // The app deletes a removed environment's chats itself, with their files.
    yield* store.clearEnvironment(settle.environmentId, { machine: "Test" });
    expect(yield* ids).toEqual(["command-first"]);
  }),
);

it.effect("reads what an earlier version kept unread, as soon as it can", () =>
  Effect.gen(function* () {
    const odd = oldChat("odd", { workspaceMode: "from-another-version" });
    const entries = [oldChat("kept"), odd, JSON.stringify({ chats: [oldChat("whole")] })];
    const { start } = device({ "command-outbox.json": JSON.stringify({ entries }) });
    const { store, chats: storage } = start();
    expect(yield* load(storage)).toEqual([oldChat("kept"), oldChat("whole")]);
    const { unreadable } = yield* store.update((stored) => stored);
    expect(unreadable.map(({ id }) => id)).toEqual(["command-odd"]);
  }),
);

it.effect("reports a chat whose own part it cannot read, and lets the person delete it", () =>
  Effect.gen(function* () {
    const { disk, start } = device(oldFile(chats));
    yield* load(start().chats);
    const text = disk.get("command-outbox.json") ?? "";
    disk.set("command-outbox.json", text.replace('"startFromOrigin":true', '"startFromOrigin":1'));
    const { store, chats: storage } = start();
    expect(yield* load(storage)).toEqual(chats.slice(1));
    const read = store.update((stored) => stored);
    expect((yield* read).unreadable).toEqual([
      { id: "command-first", kept: false, hasLocal: true },
    ]);
    yield* store.settleUnreadable(["command-first"], "delete");
    expect((yield* read).unreadable).toEqual([]);
  }),
);

it.effect("has nothing to report about an empty old file", () =>
  Effect.gen(function* () {
    const { disk, start } = device({ [OLD_FILE]: "" });
    const { store, chats: storage } = start();
    expect(yield* load(storage)).toEqual([]);
    expect((yield* store.update((stored) => stored)).unreadable).toEqual([]);
    expect(disk.has(OLD_FILE)).toBe(false);
  }),
);
