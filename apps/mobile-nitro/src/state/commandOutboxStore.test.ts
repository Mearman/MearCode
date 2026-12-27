import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

const cache = vi.hoisted(() => new Map<string, string>());
vi.mock("../platform/native.ts", () => ({
  t3Platform: () => ({
    readCacheFile: async (name: string) => cache.get(name),
    writeCacheFile: async (name: string, contents: string) => {
      cache.set(name, contents);
    },
    removeCacheFiles: async (name: string) => {
      cache.delete(name);
    },
  }),
}));

import { nitroCommandOutboxStore } from "./commandOutboxStore.ts";

it.effect("moves what the version before stored into its own file", () =>
  Effect.gen(function* () {
    cache.set(
      "thread-triage-outbox.json",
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
    const { entries } = yield* nitroCommandOutboxStore.update((stored) => stored);
    expect(entries).toMatchObject([{ commandId: "settle", state: "waiting" }]);
    expect([...cache.keys()]).toEqual(["command-outbox.json"]);
  }),
);
