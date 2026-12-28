import { fileCommandOutboxStorage, makeCommandOutboxStore } from "@t3tools/client-runtime/platform";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { documentOutboxFiles } from "./command-outbox-files";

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
    const files = documentOutboxFiles(
      async (name) => ({
        name,
        exists: disk.has(name),
        text: async () => disk.get(name) ?? "",
        // As Expo's file, which throws for one that is not there.
        delete: () => {
          if (!disk.delete(name)) throw new Error("There is no such file.");
        },
      }),
      async (file, text) => {
        disk.set(file.name, text);
      },
    );
    const store = makeCommandOutboxStore(fileCommandOutboxStorage(files, "kept"));
    const { entries } = yield* store.update((stored) => stored);
    expect(entries).toMatchObject([{ commandId: "settle", state: "waiting" }]);
    expect([...disk.keys()]).toEqual(["command-outbox.json"]);
  }),
);
