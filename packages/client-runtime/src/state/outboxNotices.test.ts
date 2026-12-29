import { expect, it } from "@effect/vitest";
import { CommandId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { mSource } from "gt-i18n";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { vi } from "vite-plus/test";

import type { CommandOutboxEntry } from "../platform/storedAction.ts";
import {
  type ClosedOutboxNotice,
  type OutboxNotice,
  type OutboxNoticeAnswer,
  outboxNoticeAnswer,
  outboxNotices,
  presentOutboxNotices,
  unsentRemovalNote,
} from "./outboxNotices.ts";

const failed = (id: string, failure: CommandOutboxEntry["failure"]): CommandOutboxEntry => ({
  commandId: CommandId.make(id),
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make(id),
  action: { type: "settle" },
  queuedAt: DateTime.makeUnsafe("2026-12-01T00:00:00.000Z"),
  shown: { thread: "[]", latestRunId: null, title: id },
  state: "failed",
  ...(failure === undefined ? {} : { failure }),
  cursors: [],
});
const texts = (notices: ReadonlyArray<OutboxNotice>) =>
  notices.map(({ title, description }) => [mSource(title), mSource(description)]);

it("words a known reason itself, and gives the text of a server that names none", () => {
  const entries = [
    failed("a", { reason: "thread-changed" }),
    failed("b", { reason: "not-allowed", detail: "Command not permitted for scope x." }),
    failed("c", { reason: "refused", detail: "The thread has a queued message." }),
    failed("d", { reason: "from-a-newer-server" }),
    // Went back to waiting: dismissing a notice would delete it.
    { ...failed("e", { reason: "history-lost" }), state: "waiting" as const },
    // An unsent message, which its app lists with its text.
    { ...failed("f", { reason: "refused" }), local: {} },
  ];
  expect(texts(outboxNotices({ entries, unreadable: [] }))).toEqual([
    ["“a” was not settled", "The thread changed in the meantime, so this was not applied."],
    ["“b” was not settled", "This connection does not allow it."],
    ["“c” was not settled", "The thread has a queued message."],
    ["“d” was not settled", "The environment refused it."],
  ]);
});

it("tells of unreadable entries until they are kept, and again beside a new one", () => {
  const about = (unreadable: ReadonlyArray<{ id: string; kept: boolean }>) =>
    outboxNotices({ entries: [], unreadable }).map((notice) => notice.about);
  expect(about([{ id: "x", kept: false }])).toEqual([{ type: "unreadable", ids: ["x"] }]);
  expect(about([{ id: "x", kept: true }])).toEqual([]);
  expect(
    about([
      { id: "x", kept: true },
      { id: "y", kept: false },
    ]),
  ).toEqual([{ type: "unreadable", ids: ["x", "y"] }]);
});

it("names what is unsent before a removal, and says nothing when there is none", () => {
  expect(unsentRemovalNote([], mSource)).toBeNull();
  const note = unsentRemovalNote(["one\nmore", "x".repeat(80), "three", "four"], mSource);
  expect(note?.split("\n").slice(1)).toEqual(["“one”", `“${"x".repeat(60)}…”`, "“three”", "…"]);
  expect(note).toContain("4 unsent texts");
});

it("takes an alert that nobody answered for one that nobody saw", () => {
  const failure = { type: "failed", commandId: CommandId.make("a") } as const;
  const unreadable = { type: "unreadable", ids: ["x"] } as const;
  expect([-1, 0].map((index) => outboxNoticeAnswer(failure, index))).toEqual([
    "not-shown",
    "dismiss",
  ]);
  expect([-1, 0, 1].map((index) => outboxNoticeAnswer(unreadable, index))).toEqual([
    "not-shown",
    "dismiss",
    "delete",
  ]);
});

const presenter = (answers: Array<OutboxNoticeAnswer | "not-shown" | "throws">) => {
  const registry = AtomRegistry.make();
  const noticesAtom = Atom.make(
    outboxNotices({
      entries: [failed("a", { reason: "ended" }), failed("b", { reason: "ended" })],
      unreadable: [],
    }),
  ).pipe(Atom.keepAlive);
  const shown: Array<string> = [];
  const closed: Array<ClosedOutboxNotice> = [];
  let foreground = () => {};
  const stop = presentOutboxNotices({
    registry,
    noticesAtom,
    close: {
      label: "close",
      run: (_registry, notice) =>
        Effect.suspend(() => {
          closed.push(notice);
          return closed.length === 1 ? Effect.fail("storage is full") : Effect.void;
        }),
    },
    show: async ({ id }) => {
      shown.push(id);
      const answer = answers.shift() ?? "dismiss";
      if (answer === "throws") throw new Error("no window");
      return answer;
    },
    onForeground: (listener) => {
      foreground = listener;
      return () => {};
    },
  });
  return { shown, closed, stop, foreground: () => foreground() };
};

it.each(["not-shown", "throws"] as const)(
  "keeps a notice that nobody saw (%s) and shows it in the foreground",
  async (unseen) => {
    const { shown, closed, stop, foreground } = presenter([unseen]);
    await vi.waitFor(() => expect(shown).toEqual(["a"]));
    expect(closed).toEqual([]);
    await vi.waitFor(() => {
      foreground();
      expect(shown.slice(0, 3)).toEqual(["a", "a", "b"]);
    });
    stop();
  },
);

it("goes on to the next notice when one could not be closed", async () => {
  const { shown, closed, stop, foreground } = presenter([]);
  await vi.waitFor(() => expect(closed).toHaveLength(2));
  foreground();
  expect(shown).toEqual(["a", "b"]);
  expect(closed.map(({ answer }) => answer)).toEqual(["dismiss", "dismiss"]);
  stop();
});
