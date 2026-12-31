import {
  type CommandOutboxEntry,
  fileCommandOutboxStorage,
  makeCommandOutboxStore,
} from "@t3tools/client-runtime/platform";
import { CommandId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { documentOutboxFiles } from "./commandOutboxFiles.ts";
import { canReadNewChat, createNewChatStorage } from "./newChatStorage.ts";

const OLD_FILE = "thread-outbox.json";

/** Stands in for the device: `start` is the app after a restart. */
const device = (stored: Record<string, string>) => {
  const disk = new Map(Object.entries(stored));
  const failing = new Set<"write" | "remove">();
  const files = documentOutboxFiles(() => ({
    readCacheFile: async (name) => disk.get(name),
    readDocumentFile: async (name) => disk.get(name),
    writeDocumentFile: async (name, text) => {
      if (failing.has("write")) throw new Error("disk full");
      disk.set(name, text);
    },
    removeCacheFiles: async (name) => {
      if (failing.has("remove")) throw new Error("not permitted");
      disk.delete(name);
    },
  }));
  return {
    disk,
    failing,
    start: () => {
      const store = makeCommandOutboxStore(fileCommandOutboxStorage(files, "kept"), canReadNewChat);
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
const allOf = (loaded: ReadonlyArray<unknown>) => ({ chats: loaded, held: false });

it.effect("moves the chats that the version before stored into the shared outbox, once", () =>
  Effect.gen(function* () {
    const { disk, failing, start } = device(oldFile(chats));
    // The old file outlives the import. Its chats wait, since it would bring them back later.
    failing.add("remove");
    const { store, chats: blocked } = start();
    expect(yield* load(blocked)).toEqual({ chats: [], held: true });
    expect(disk.has(OLD_FILE)).toBe(true);
    // A new chat is saved meanwhile, and does not push out the ones that wait.
    const added = oldChat("added");
    const [asChat] = (yield* load(device(oldFile([added])).start().chats)).chats;
    yield* Effect.promise(() => blocked.save(asChat === undefined ? [] : [asChat]));
    expect((yield* store.update((stored) => stored)).entries).toHaveLength(4);
    expect(yield* load(blocked)).toEqual({ chats: [added], held: true });
    expect(yield* Effect.promise(() => blocked.loadHeld())).toEqual({ chats: [], held: true });
    failing.clear();
    // Only what waited: a chat that was sent since could still be stored.
    expect(yield* Effect.promise(() => blocked.loadHeld())).toEqual(allOf(chats));

    const storage = start().chats;
    const loaded = yield* load(storage);
    expect(loaded).toEqual(allOf([...chats, added]));
    expect(disk.has(OLD_FILE)).toBe(false);

    // One that was sent or deleted does not come back.
    yield* Effect.promise(() => storage.save(loaded.chats.slice(1)));
    expect(yield* load(start().chats)).toEqual(allOf([...chats.slice(1), added]));
  }),
);

it.effect("keeps the old file while the shared outbox cannot be written", () =>
  Effect.gen(function* () {
    const { failing, start } = device(oldFile(chats));
    failing.add("write");
    yield* Effect.promise(() => expect(start().chats.load()).rejects.toThrow());
    failing.clear();
    expect(yield* load(start().chats)).toEqual(allOf(chats));
  }),
);

it.effect("reports a stored chat that it cannot read, beside the ones that it can", () =>
  Effect.gen(function* () {
    const odd = oldChat("odd", { workspaceMode: "from-another-version" });
    const { disk, start } = device(oldFile([odd, ...chats]));
    const { store, chats: storage } = start();
    expect(yield* load(storage)).toEqual(allOf(chats));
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
    yield* Effect.promise(() => storage.save(loaded.chats.slice(0, 1)));
    const ids = store
      .update((stored) => stored)
      .pipe(Effect.map(({ entries }) => entries.map(({ commandId }) => commandId)));
    expect(yield* ids).toEqual(["settle", "command-first"]);
    // The app deletes a removed environment's chats itself, with their files.
    yield* store.clearEnvironment(settle.environmentId);
    expect(yield* ids).toEqual(["command-first"]);
  }),
);

it.effect("reads what an earlier version kept unread, as soon as it can", () =>
  Effect.gen(function* () {
    const odd = oldChat("odd", { workspaceMode: "from-another-version" });
    const entries = [oldChat("kept"), odd, JSON.stringify({ chats: [oldChat("whole")] })];
    const { start } = device({ "command-outbox.json": JSON.stringify({ entries }) });
    const { store, chats: storage } = start();
    expect(yield* load(storage)).toEqual(allOf([oldChat("kept"), oldChat("whole")]));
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
    expect(yield* load(storage)).toEqual(allOf(chats.slice(1)));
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
    expect(yield* load(storage)).toEqual(allOf([]));
    expect((yield* store.update((stored) => stored)).unreadable).toEqual([]);
    expect(disk.has(OLD_FILE)).toBe(false);
  }),
);
