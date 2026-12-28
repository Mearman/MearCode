import { fileCommandOutboxStorage, makeCommandOutboxStore } from "@t3tools/client-runtime/platform";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { cacheOutboxFiles } from "./commandOutboxFiles.ts";

const LEGACY = "thread-triage-outbox.json";

it.effect("moves what the version before stored into its own file", () =>
  Effect.gen(function* () {
    const disk = new Map<string, string>();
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
    const files = cacheOutboxFiles(() => ({
      readCacheFile: async (name) => disk.get(name),
      writeCacheFile: async (name, text) => {
        disk.set(name, text);
      },
      removeCacheFiles: async (name) => {
        disk.delete(name);
      },
    }));
    const store = makeCommandOutboxStore(fileCommandOutboxStorage(files, "may-be-removed"));
    const { entries } = yield* store.update((stored) => stored);
    expect(entries).toMatchObject([{ commandId: "settle", state: "waiting" }]);
    expect([...disk.keys()]).toEqual(["command-outbox.json"]);
  }),
);
