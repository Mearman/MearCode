import { EnvironmentId, MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource } from "gt-i18n";
import { expect, it } from "vite-plus/test";

import { presentThreadShell } from "./models.ts";
import {
  createOpeningThreadAtoms,
  isProvisionalTurnItem,
  openingThreadLabel,
  openingThreadRows,
  provisionalRowPlacement,
} from "./openingThread.ts";
import { v2Now, v2Projection, v2ThreadId, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
  ThreadSyncError,
} from "./threadState.ts";

const environmentId = EnvironmentId.make("env");
const ref = { environmentId, threadId: v2ThreadId };
const messageId = MessageId.make("message-newest");
const listed: OrchestrationV2ThreadShell = {
  ...v2ThreadShell,
  itemCount: 4,
  visibleItemCount: 4,
  latestVisibleMessage: {
    id: messageId,
    role: "assistant",
    text: "The build is fixed.",
    updatedAt: v2Now,
  },
};

/** Nothing saved on this device, and no detail yet. */
const NO_SAVED_COPY: EnvironmentThreadState = {
  ...EMPTY_ENVIRONMENT_THREAD_STATE,
  savedCopyRead: true,
};

function openThread(shell: OrchestrationV2ThreadShell, initial = NO_SAVED_COPY) {
  const state = Atom.make(initial);
  const shellAtom = Atom.make(presentThreadShell(environmentId, shell));
  const atom = createOpeningThreadAtoms({
    threadShellAtom: () => shellAtom,
    detail: { stateAtom: () => state },
  }).openingThreadAtom(ref);
  const registry = AtomRegistry.make();
  registry.mount(atom);
  return { registry, state, read: () => registry.get(atom) };
}

it("shows the listed message under its own id until the thread's detail arrives", () => {
  const thread = openThread(listed);
  const opening = thread.read();
  expect(opening?.rows.map(({ item }) => item)).toMatchObject([
    { type: "assistant_message", messageId, text: "The build is fixed." },
  ]);
  expect(opening?.rows.every(({ item }) => isProvisionalTurnItem(item))).toBe(true);

  thread.registry.set(thread.state, {
    ...NO_SAVED_COPY,
    status: "synchronizing",
    data: Option.some(v2Projection),
  });
  expect(thread.read()).toBeNull();
});

it("waits to learn whether this device has a saved copy", () => {
  const thread = openThread(listed, EMPTY_ENVIRONMENT_THREAD_STATE);
  expect(thread.read()).toBeNull();
  thread.registry.set(thread.state, NO_SAVED_COPY);
  expect(thread.read()?.rows).toHaveLength(1);
});

it("carries a reply's attachments, and the run it is part of only while that runs", () => {
  const attachment = {
    type: "file" as const,
    id: "report",
    name: "report.pdf",
    mimeType: "application/pdf",
    sizeBytes: 10,
  };
  const row = (activeRunId: RunId | null) =>
    openThread({
      ...listed,
      activeRunId,
      latestVisibleMessage: { ...listed.latestVisibleMessage!, attachments: [attachment] },
    }).read()?.rows[0]?.item;
  const runId = RunId.make("run-active");
  expect(row(null)).toMatchObject({ runId: null, attachments: [attachment] });
  expect(row(runId)).toMatchObject({ runId, attachments: [attachment] });
});

it("holds a provisional message in place only when loaded rows follow it", () => {
  const rows = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `${index}` }));
  const place = (count: number, messageId: string, hasMoreHistory = false) =>
    provisionalRowPlacement({ rows: rows(count), messageId, hasMoreHistory });
  expect(place(3, "2")).toEqual({ held: false, needsSpace: true });
  expect(place(3, "1")).toEqual({ held: true, needsSpace: true });
  expect(place(3, "1", true)).toEqual({ held: true, needsSpace: false });
  expect(place(200, "150")).toEqual({ held: true, needsSpace: false });
  expect(place(3, "folded away")).toEqual({ held: false, needsSpace: false });
});

it("keeps the state of a thread whose server lists no message", () => {
  const opening = openThread({ ...listed, latestVisibleMessage: null }).read();
  expect(opening).toEqual({ status: null, rows: [] });
});

it("gives way to a failed load and has nothing to say of an empty thread", () => {
  const thread = openThread(listed);
  thread.registry.set(thread.state, {
    ...NO_SAVED_COPY,
    error: Option.some(new ThreadSyncError({})),
  });
  expect(thread.read()).toBeNull();
  expect(openThread({ ...listed, visibleItemCount: 0 }).read()).toBeNull();
});

it("leaves out a message this client still shows as one it sent", () => {
  const opening = openThread(listed).read()!;
  expect(openingThreadRows(opening, [{ messageId }])).toEqual([]);
  expect(openingThreadRows(opening, [{ messageId: "another" }])).toBe(opening.rows);
});

it("names the thread's state, and the connection's only once", () => {
  const label = (status: "working" | "reconnecting" | null, detail: string | null) =>
    openingThreadLabel({ status, rows: [] }, detail, mSource);
  expect(label("working", "Loading")).toBe("Working · Loading");
  expect(label("reconnecting", "Reconnecting to host")).toBe("Reconnecting to host");
  expect(label("reconnecting", null)).toBe("Reconnecting");
  expect(label(null, null)).toBeNull();
});
