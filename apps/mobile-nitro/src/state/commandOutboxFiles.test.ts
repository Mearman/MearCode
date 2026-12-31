import { fileCommandOutboxStorage, makeCommandOutboxStore } from "@t3tools/client-runtime/platform";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { documentOutboxFiles } from "./commandOutboxFiles.ts";

const LEGACY = "thread-triage-outbox.json";

it.effect("moves what the version before stored into its own file", () =>
  Effect.gen(function* () {
    const disk = new Map<string, string>();
    const documents = new Map<string, string>();
    disk.set(
      LEGACY,
      JSON.stringify({
        entries: [
          {
            environmentId: "environment",
            threadId: "thread",
            commandId: "settle",
            action: { type: "settle" },
            queuedAt: "2026-12-01T12:00:00.000Z",
            seen: "[null]",
            attempted: false,
          },
        ],
      }),
    );
    const files = documentOutboxFiles(() => ({
      readCacheFile: async (name) => disk.get(name),
      readDocumentFile: async (name) => documents.get(name),
      writeDocumentFile: async (name, text) => {
        documents.set(name, text);
      },
      removeCacheFiles: async (name) => {
        disk.delete(name);
      },
    }));
    const store = makeCommandOutboxStore(fileCommandOutboxStorage(files, "kept"));
    const { entries } = yield* store.update((stored) => stored);
    expect(entries).toMatchObject([{ commandId: "settle", state: "waiting" }]);
    expect([...documents.keys()]).toEqual(["command-outbox.json"]);
    expect(disk.size).toBe(0);
  }),
);

it("moves the outbox that an earlier version kept in the cache", async () => {
  const cache = new Map([["command-outbox.json", "saved"]]);
  const documents = new Map<string, string>();
  const files = documentOutboxFiles(() => ({
    readCacheFile: async (name) => cache.get(name),
    readDocumentFile: async (name) => documents.get(name),
    writeDocumentFile: async (name, text) => void documents.set(name, text),
    removeCacheFiles: async (name) => void cache.delete(name),
  }));
  expect(await files.read("command-outbox.json")).toBe("saved");
  expect([...documents]).toEqual([["command-outbox.json", "saved"]]);
  expect(cache.size).toBe(0);
});
