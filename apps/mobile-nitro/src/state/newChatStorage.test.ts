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
import { createNewChatStorage } from "./newChatStorage.ts";

const OLD_FILE = "thread-outbox.json";

/** Stands in for the device: `start` is the app after a restart. */
const device = (chats: ReadonlyArray<unknown>) => {
  const disk = new Map([[OLD_FILE, JSON.stringify({ chats })]]);
  const failing = new Set<"write" | "remove">();
  const files = cacheOutboxFiles(() => ({
    readCacheFile: async (name) => disk.get(name),
    writeCacheFile: async (name, text) => {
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
      const store = makeCommandOutboxStore(fileCommandOutboxStorage(files, "may-be-removed"));
      return { store, chats: createNewChatStorage(store, files) };
    },
  };
};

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

it.effect("moves the chats that the version before stored into the shared outbox, once", () =>
  Effect.gen(function* () {
    const { disk, failing, start } = device(chats);
    // Killed after the shared outbox was written and before the old file was removed.
    failing.add("remove");
    expect((yield* Effect.exit(Effect.tryPromise(() => start().chats.load())))._tag).toBe(
      "Failure",
    );
    expect(disk.has(OLD_FILE)).toBe(true);
    failing.clear();

    const storage = start().chats;
    const loaded = yield* Effect.promise(() => storage.load());
    expect(loaded).toEqual(chats);
    expect(disk.has(OLD_FILE)).toBe(false);

    // One that was sent or deleted does not come back.
    yield* Effect.promise(() => storage.save(loaded.slice(1)));
    expect(yield* Effect.promise(() => start().chats.load())).toEqual(chats.slice(1));
  }),
);

it.effect("keeps the old file while the shared outbox cannot be written", () =>
  Effect.gen(function* () {
    const { failing, start } = device(chats);
    failing.add("write");
    expect((yield* Effect.exit(Effect.tryPromise(() => start().chats.load())))._tag).toBe(
      "Failure",
    );
    failing.clear();
    expect(yield* Effect.promise(() => start().chats.load())).toEqual(chats);
  }),
);

it.effect("reports a stored chat that it cannot read, beside the ones that it can", () =>
  Effect.gen(function* () {
    const odd = oldChat("odd", { workspaceMode: "from-another-version" });
    const { disk, start } = device([odd, ...chats]);
    const { store, chats: storage } = start();
    expect(yield* Effect.promise(() => storage.load())).toEqual(chats);
    yield* Effect.promise(() => storage.save([]));
    const { unreadable } = yield* store.update((entries) => entries);
    expect(unreadable).toEqual([{ id: "command-odd", kept: false }]);
    expect(disk.get("command-outbox.json")).toContain("from-another-version");
  }),
);

it.effect("leaves the other entries of the shared outbox alone", () =>
  Effect.gen(function* () {
    const { store, chats: storage } = device(chats).start();
    yield* store.update(() => [settle]);
    const loaded = yield* Effect.promise(() => storage.load());
    yield* Effect.promise(() => storage.save(loaded.slice(0, 1)));
    const ids = store
      .update((stored) => stored)
      .pipe(Effect.map(({ entries }) => entries.map(({ commandId }) => commandId)));
    expect(yield* ids).toEqual(["settle", "command-first"]);
    // The app deletes a removed environment's chats itself, with their files.
    yield* store.clearEnvironment(settle.environmentId);
    expect(yield* ids).toEqual(["command-first"]);
  }),
);
