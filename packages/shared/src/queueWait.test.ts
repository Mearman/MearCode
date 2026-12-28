import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { QUEUE_HOLD_CAUSES } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  describeQueue,
  holdQueuedRun,
  type QueueWaitFacts,
  type QueueWaitProjection,
  type QueueWaitReason,
  queueStartBlock,
  releaseQueuedRun,
} from "./queueWait.ts";

const at = (time: string) => DateTime.makeUnsafe(`2026-01-01T${time}Z`);
const now = at("12:00:00");

function run(id: string, fields: Record<string, unknown> = {}) {
  return {
    id: `run:${id}`,
    ordinal: Number(id),
    status: "queued",
    queuePosition: Number(id),
    userMessageId: `message:${id}`,
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "model" },
    requestedAt: at(`00:00:0${id}`),
    ...fields,
  } as unknown as OrchestrationV2Run;
}

function message(id: string, fields: Record<string, unknown> = {}) {
  return {
    id: `message:${id}`,
    text: "text",
    createdBy: "user",
    creationSource: "web",
    ...fields,
  } as unknown as OrchestrationV2ConversationMessage;
}

function projection(overrides: {
  readonly thread?: Record<string, unknown>;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly messages?: ReadonlyArray<OrchestrationV2ConversationMessage>;
  readonly turnItems?: ReadonlyArray<unknown>;
}) {
  return {
    thread: {
      archivedAt: null,
      deletedAt: null,
      runtimeMode: "full-access",
      modelSelection: { instanceId: "codex", model: "model" },
      ...overrides.thread,
    },
    runs: overrides.runs,
    messages: overrides.messages ?? overrides.runs.map((entry) => message(String(entry.ordinal))),
    turnItems: overrides.turnItems ?? [],
    providerSessions: [],
  } as unknown as QueueWaitProjection;
}

const facts: QueueWaitFacts = {
  now,
  runtimeModeCeiling: undefined,
  isProviderDisabled: () => false,
  pullRequests: {
    threadPullRequestsOf: (thread) => thread.pullRequests ?? [],
    threadPullRequestKeysEqual: () => true,
  },
};

// A wake for a head that no watch has read since the push.
const watchStartedAt = "2026-01-01T00:00:00.000Z";
const unreadWake = message("2", {
  createdBy: "agent",
  creationSource: "provider",
  notification: {
    summary: "Checks failed",
    source: { kind: "monitor", pullRequest: { headSha: "old", watchStartedAt } },
  },
});
const watched = {
  pullRequests: [{ source: "manual", watch: { startedAt: watchStartedAt, headSha: "old" } }],
};

const lastWait = (input: QueueWaitProjection, override: Partial<QueueWaitFacts> = {}) =>
  describeQueue(input, { ...facts, ...override }).at(-1)!.wait;

const running = run("1", { status: "running", queuePosition: null });
const waiting = run("2");
const limitFailure = {
  type: "error",
  status: "failed",
  updatedAt: now,
  runId: "run:1",
  nodeId: "node:1",
  ordinal: 1,
  failure: { class: "usage_limit", message: "limit", resetAt: null },
};

// One case per reason: a reason added without a case fails to compile.
const CASES: Record<
  QueueWaitReason,
  { readonly input: QueueWaitProjection; readonly facts?: Partial<QueueWaitFacts> }
> = {
  held: { input: projection({ runs: [run("2", { queueHeld: true })] }) },
  thread_archived: { input: projection({ thread: { archivedAt: now }, runs: [waiting] }) },
  thread_deleted: { input: projection({ thread: { deletedAt: now }, runs: [waiting] }) },
  thread_moving: {
    input: projection({ thread: { handoff: { state: "waiting" } }, runs: [waiting] }),
  },
  preparing_workspace: {
    input: projection({ runs: [run("1", { status: "preparing" }), waiting] }),
  },
  active_run: { input: projection({ runs: [running, waiting] }) },
  awaiting_checks: {
    input: projection({ thread: watched, runs: [waiting], messages: [unreadWake] }),
  },
  usage_limit: {
    input: projection({
      runs: [run("1", { status: "failed", rootNodeId: "node:1" }), waiting],
      turnItems: [limitFailure],
    }),
  },
  runtime_mode: {
    input: projection({ runs: [waiting] }),
    facts: { runtimeModeCeiling: "approval-required" },
  },
  provider_disabled: {
    input: projection({ runs: [waiting] }),
    facts: { isProviderDisabled: () => true },
  },
  rewinding: { input: projection({ runs: [run("2", { queueRewinding: true })] }) },
  starting: { input: projection({ runs: [waiting] }) },
  behind_queue: { input: projection({ runs: [waiting, run("3")] }) },
};

describe("queue wait reason", () => {
  it.each(Object.entries(CASES))("reports %s", (reason, scenario) => {
    expect(lastWait(scenario.input, scenario.facts).reason).toBe(reason);
  });

  it.each(QUEUE_HOLD_CAUSES)("reports a hold caused by %s", (cause) => {
    const held = holdQueuedRun(waiting, cause);
    expect(lastWait(projection({ runs: [running, held] }))).toEqual({ reason: "held", cause });
  });

  it("claims no cause for a hold recorded without one, or by a newer server", () => {
    for (const fields of [{ queueHeld: true }, { queueHeld: true, queueHoldCause: "new_cause" }]) {
      expect(lastWait(projection({ runs: [run("2", fields)] }))).toEqual({
        reason: "held",
        cause: null,
      });
    }
  });

  it("skips a wake awaiting a read when it explains the messages behind it", () => {
    const input = projection({
      thread: watched,
      runs: [waiting, run("3")],
      messages: [unreadWake, message("3")],
    });
    expect(lastWait(input, { isProviderDisabled: () => true }).reason).toBe("provider_disabled");
    expect(lastWait(input).reason).toBe("starting");
  });

  it("shows the rewind for a run chosen from behind the next one", () => {
    const input = projection({ runs: [waiting, run("3", { queueRewinding: true })] });
    expect(describeQueue(input, facts).map((entry) => entry.wait.reason)).toEqual([
      "rewinding",
      "rewinding",
    ]);
  });

  it("shows the rewind over a limit that a Send now has lifted", () => {
    const limited = run("1", {
      status: "failed",
      rootNodeId: "node:1",
      completedAt: at("01:00:00"),
    });
    const elsewhere = run("2", {
      status: "completed",
      providerInstanceId: "claude",
      completedAt: at("02:00:00"),
    });
    const turnItems = [
      { ...limitFailure, failure: { ...limitFailure.failure, resetAt: "2026-01-01T13:00:00Z" } },
    ];
    const reasonOf = (next: OrchestrationV2Run) =>
      lastWait(projection({ runs: [limited, elsewhere, next], turnItems })).reason;
    expect(reasonOf(run("3"))).toBe("usage_limit");
    expect(reasonOf(run("3", { queueRewinding: true }))).toBe("rewinding");
  });

  it("lets a timed run past the thread's own limit once that has reset", () => {
    const limitedBy = (resetAt: string | null) =>
      projection({
        runs: [run("1", { status: "failed", rootNodeId: "node:1" }), waiting],
        turnItems: [{ ...limitFailure, failure: { ...limitFailure.failure, resetAt } }],
      });
    const blockAt = (resetAt: string | null, afterReset?: true) =>
      queueStartBlock(limitedBy(resetAt), waiting, {
        now: DateTime.makeUnsafe("2026-01-01T12:00:00Z"),
        runtimeModeCeiling: undefined,
        afterReset,
      });
    expect(blockAt("2026-01-01T11:59:00Z")).toBe("usage_limit");
    expect(blockAt("2026-01-01T11:59:00Z", true)).toBeNull();
    expect(blockAt(null, true)).toBeNull();
    expect(blockAt("2026-01-01T12:01:00Z", true)).toBe("usage_limit");
  });

  it("forgets the cause on release", () => {
    const released = releaseQueuedRun(holdQueuedRun(waiting, "stopped"));
    expect(released.queueHeld).toBe(false);
    expect(released).not.toHaveProperty("queueHoldCause");
  });

  // Resume can follow a Send now while the rewind that run waits for is still pending.
  it("keeps the rewind mark through a release", () => {
    expect(releaseQueuedRun(run("2", { queueRewinding: true })).queueRewinding).toBe(true);
  });

  it("counts every lane and names the automatic notices ahead", () => {
    const entries = describeQueue(
      projection({
        runs: [run("1"), run("2"), run("3")],
        messages: [
          message("1", {
            createdBy: "agent",
            creationSource: "provider",
            notification: { source: { kind: "monitor" }, summary: "Checks passed" },
          }),
          message("2", { delegatedCompletion: { taskIds: [] } }),
          message("3"),
        ],
      }),
      facts,
    );
    expect(entries.map((entry) => entry.position)).toEqual([1, 2, 3]);
    expect(entries[2]!.ahead).toEqual([
      { kind: "notification", summary: "Checks passed" },
      { kind: "completion", summary: null },
    ]);
  });

  it.each([
    [{}, { kind: "user" }],
    [
      { createdBy: "agent", creationSource: "mcp", senderThreadId: "thread:a" },
      { kind: "agent", threadId: "thread:a" },
    ],
    [{ scheduledTaskId: "task:a" }, { kind: "automation", scheduledTaskId: "task:a" }],
    [{ context: { guest: { name: "Sam", text: "hi" } } }, { kind: "guest", name: "Sam" }],
    [{ createdBy: "system" }, { kind: "system" }],
  ])("names who sent %j", (fields, sender) => {
    const input = projection({ runs: [waiting], messages: [message("2", fields)] });
    expect(describeQueue(input, facts)[0]!.sender).toEqual(sender);
  });
});
