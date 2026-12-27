import { EnvironmentId, MessageId } from "@t3tools/contracts/baseSchemas";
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
} from "./openingThread.ts";
import { v2Now, v2Projection, v2ThreadId, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { EMPTY_ENVIRONMENT_THREAD_STATE, ThreadSyncError } from "./threadState.ts";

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

function openThread(shell: OrchestrationV2ThreadShell) {
  const state = Atom.make(EMPTY_ENVIRONMENT_THREAD_STATE);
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
    ...EMPTY_ENVIRONMENT_THREAD_STATE,
    status: "synchronizing",
    data: Option.some(v2Projection),
  });
  expect(thread.read()).toBeNull();
});

it("keeps the state of a thread whose server lists no message", () => {
  const opening = openThread({ ...listed, latestVisibleMessage: null }).read();
  expect(opening).toEqual({ status: null, rows: [] });
});

it("gives way to a failed load and has nothing to say of an empty thread", () => {
  const thread = openThread(listed);
  thread.registry.set(thread.state, {
    ...EMPTY_ENVIRONMENT_THREAD_STATE,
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
