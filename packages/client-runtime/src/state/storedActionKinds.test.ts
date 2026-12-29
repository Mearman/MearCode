import { describe, expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";

import type { CommandOutboxEntry, StoredAction } from "../platform/storedAction.ts";
import { afterLostHistory, storedCalls, type StoredActionKinds } from "./storedActionKinds.ts";

const commandId = CommandId.make("command");
const threadId = ThreadId.make("thread");
const messageId = MessageId.make("message");
const run = RunId.make("run");
const requestId = RuntimeRequestId.make("request");
const seen = {
  runtimeMode: "approval-required",
  interactionMode: "default",
  latestRunId: run,
  holdCauses: [],
  ownCommandIds: [],
} as const;
const message = {
  messageId,
  text: "/goal ship it",
  attachments: [],
  creationSource: "web",
  runtimeMode: "full-access",
  seen,
} as const;
const launch = {
  reuseExistingThread: true,
  projectId: ProjectId.make("project"),
  title: "Thread",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  workspaceStrategy: { type: "root" },
} as const;

const ids = { commandId, threadId };
const dispatched = {
  ...ids,
  type: "message.dispatch",
  createdBy: "user",
  creationSource: "web",
  messageId,
  text: "/goal ship it",
  attachments: [],
};
const setsMode = {
  type: "thread.runtime-mode.set",
  commandId: "command:runtime-mode",
  threadId,
  runtimeMode: "full-access",
};
/** The same message for both servers: a stock one takes neither modes nor what was seen with it. */
const sendsMessage = (dispatchMode: object) => ({
  mearcode: [{ ...dispatched, runtimeMode: "full-access", seen, dispatchMode }],
  stock: [setsMode, { ...dispatched, dispatchMode }],
});
const same = (...commands: ReadonlyArray<object>) => ({ mearcode: commands, stock: commands });

const TABLE: {
  readonly [Type in StoredAction["type"]]: {
    readonly action: Extract<StoredAction, { type: Type }>;
    readonly mearcode: ReadonlyArray<object>;
    readonly stock: ReadonlyArray<object>;
  };
} = {
  message: {
    action: { type: "message", ...message },
    ...sendsMessage({ type: "start_immediately" }),
  },
  "queued-message": {
    action: { type: "queued-message", ...message },
    ...sendsMessage({ type: "queue_after_active" }),
  },
  steer: {
    action: { type: "steer", targetRunId: run, ...message },
    ...sendsMessage({ type: "steer_active", targetRunId: run }),
  },
  restart: {
    action: { type: "restart", targetRunId: run, ...message },
    ...sendsMessage({ type: "restart_active", targetRunId: run }),
  },
  compact: {
    action: { type: "compact", messageId, creationSource: "web", seen },
    mearcode: [
      {
        ...dispatched,
        text: "/compact",
        idleCompaction: "onReturn",
        seen,
        dispatchMode: { type: "queue_after_active" },
      },
    ],
    stock: [
      {
        ...dispatched,
        text: "/compact",
        idleCompaction: "onReturn",
        dispatchMode: { type: "queue_after_active" },
      },
    ],
  },
  "new-thread": {
    action: { type: "new-thread", launch },
    ...same({ ...launch, ...ids }),
  },
  "new-thread-draft": {
    action: {
      type: "new-thread-draft",
      messageId,
      text: "/goal ship it",
      creationSource: "mobile",
    },
    ...same(),
  },
  answer: {
    action: { type: "answer", requestId, answers: { q: "yes" }, seen },
    mearcode: [{ ...ids, type: "runtime-request.respond", requestId, answers: { q: "yes" }, seen }],
    stock: [{ ...ids, type: "runtime-request.respond", requestId, answers: { q: "yes" } }],
  },
  dismiss: {
    action: { type: "dismiss", requestId },
    ...same({ ...ids, type: "thread.user-input.dismiss", requestId }),
  },
  stop: {
    action: { type: "stop", runId: run },
    mearcode: [{ ...ids, type: "run.interrupt", runId: run, holdQueue: true }],
    // The run is the latest and has ended.
    stock: [{ ...ids, type: "thread.stop" }],
  },
  settle: {
    action: { type: "settle" },
    ...same({ ...ids, type: "thread.settle", expectedLatestRunId: run }),
  },
  snooze: {
    action: { type: "snooze", snoozedUntil: "2099-01-01T00:00:00.000Z" },
    ...same({ ...ids, type: "thread.snooze", snoozedUntil: "2099-01-01T00:00:00.000Z" }),
  },
};

const entryFor = (action: StoredAction): CommandOutboxEntry => ({
  ...ids,
  environmentId: EnvironmentId.make("environment"),
  action,
  queuedAt: DateTime.makeUnsafe("2026-12-01T00:00:00.000Z"),
  shown: { thread: "[]", latestRunId: run },
  state: "waiting",
  cursors: [],
});
const sent = (
  action: StoredAction,
  storedCommands: boolean,
  latestRun: { readonly id: RunId; readonly working: boolean } | null = { id: run, working: false },
) =>
  storedCalls(entryFor(action), { storedCommands, latestRun }).map((call) =>
    call.type === "command" ? call.command : call.input,
  );

describe("what is sent for an entry that waited", () => {
  it.each(Object.values(TABLE))("$action.type", ({ action, mearcode, stock }) => {
    expect(sent(action, true)).toEqual(mearcode);
    expect(sent(action, false)).toEqual(stock);
    for (const command of [...sent(action, true), ...sent(action, false)]) {
      expect(command).not.toHaveProperty("deliveryIntent");
    }
  });

  it("stops only the named run on a stock server", () => {
    const stop = { type: "stop", runId: run } as const;
    expect(sent(stop, false, { id: run, working: true })).toEqual(TABLE.stop.mearcode);
    expect(sent(stop, false, { id: RunId.make("newer"), working: true })).toEqual([]);
  });

  it("compacts nothing once another run is the latest", () => {
    expect(sent(TABLE.compact.action, true, { id: RunId.make("newer"), working: false })).toEqual(
      [],
    );
  });
});

const live = {
  responseCapability: { type: "live", providerSessionId: ProviderSessionId.make("session") },
} as const;
const asMessage = { responseCapability: { type: "message" } } as const;

it("decides by whether the kind can start work what a lost history means", () => {
  const { answer } = TABLE;
  expect(
    Object.values(TABLE).map(({ action }) => [action.type, afterLostHistory(action, live)]),
  ).toEqual([
    ["message", "ask"],
    ["queued-message", "ask"],
    ["steer", "ask"],
    ["restart", "ask"],
    ["compact", "ask"],
    ["new-thread", "ask"],
    ["new-thread-draft", "ask"],
    ["answer", "repeat"],
    ["dismiss", "repeat"],
    ["stop", "repeat"],
    ["settle", "drop"],
    ["snooze", "drop"],
  ]);
  expect(afterLostHistory(answer.action, asMessage)).toBe("ask");
});

// Checked by the compiler alone.
export const kindsMustBeWhole = (kinds: StoredActionKinds) => {
  const { settle, ...others } = kinds;
  const { startsWork: _startsWork, ...undeclared } = settle;
  // @ts-expect-error A kind without a row.
  const withoutRow: StoredActionKinds = others;
  // @ts-expect-error A kind that does not say whether it can start work.
  const withoutDeclaration: StoredActionKinds = { ...others, settle: undeclared };
  // @ts-expect-error A steer without the run it names.
  const steer: StoredAction = { type: "steer", ...message };
  // @ts-expect-error A restart without the run it names.
  const restart: StoredAction = { type: "restart", ...message };
  return [withoutRow, withoutDeclaration, steer, restart];
};
