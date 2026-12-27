import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

const disk = vi.hoisted(() => new Map<string, string>());
vi.mock("expo-file-system", () => ({
  Paths: { document: "documents" },
  File: class {
    readonly path: string;
    constructor(...parts: ReadonlyArray<string>) {
      this.path = parts.join("/");
    }
    get exists() {
      return disk.has(this.path);
    }
    async text() {
      return disk.get(this.path) ?? "";
    }
    delete() {
      if (!disk.delete(this.path)) throw new Error("There is no such file.");
    }
  },
}));
vi.mock("../lib/atomic-file", () => ({
  writeFileAtomically: async (file: { readonly path: string }, contents: string) => {
    disk.set(file.path, contents);
  },
}));

import { mobileCommandOutboxStore } from "./command-outbox-storage";

it.effect("moves what the version before stored into its own file among the documents", () =>
  Effect.gen(function* () {
    disk.set(
      "documents/thread-triage-outbox.json",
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
    const { entries } = yield* mobileCommandOutboxStore.update((stored) => stored);
    expect(entries).toMatchObject([{ commandId: "settle", state: "waiting" }]);
    expect([...disk.keys()]).toEqual(["documents/command-outbox.json"]);
  }),
);
