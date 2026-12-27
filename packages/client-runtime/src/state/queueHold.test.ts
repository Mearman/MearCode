import {
  MessageId,
  NodeId,
  RunId,
  RuntimeRequestId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it } from "vite-plus/test";

import { v2Projection } from "./orchestrationV2TestFixtures.ts";
import {
  cancelHeldRuns,
  heldRunIdsReleasedBySend,
  heldSendNotice,
  queueHoldNotice,
  releaseQueueHold,
} from "./queueHold.ts";
import { canResumeThread, deriveThreadPendingBackgroundTasks } from "./threadExecution.ts";

const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
const { providerInstanceId, modelSelection, id: threadId } = v2Projection.thread;

function run(ordinal: number, fields: Partial<OrchestrationV2Run> = {}): OrchestrationV2Run {
  return {
    id: RunId.make(`run:${ordinal}`),
    threadId,
    ordinal,
    providerInstanceId,
    modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make(`message:${ordinal}`),
    rootNodeId: NodeId.make(`node:${ordinal}`),
    activeAttemptId: null,
    status: "queued",
    requestedAt: now,
    startedAt: null,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
    ...fields,
  };
}

const held = (ordinal: number, queueHoldCause?: string) =>
  run(ordinal, { queueHeld: true, ...(queueHoldCause === undefined ? {} : { queueHoldCause }) });
const ended = (status: "interrupted" | "failed" | "completed" | "cancelled") =>
  run(1, { status, startedAt: now, completedAt: now });

function projection(
  runs: ReadonlyArray<OrchestrationV2Run>,
  fields: Partial<OrchestrationV2ThreadProjection> = {},
): OrchestrationV2ThreadProjection {
  return {
    ...v2Projection,
    runs,
    messages: runs.map(
      (entry) =>
        ({
          id: entry.userMessageId,
          role: "user",
          text: "text",
          createdBy: "user",
          creationSource: "web",
        }) as unknown as OrchestrationV2ConversationMessage,
    ),
    ...fields,
  };
}

const limitFailure = {
  type: "error",
  status: "failed",
  id: TurnItemId.make("limit"),
  threadId,
  startedAt: now,
  completedAt: now,
  updatedAt: now,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  title: null,
  runId: "run:1",
  nodeId: "node:1",
  ordinal: 1,
  failure: { class: "usage_limit", message: "limit", resetAt: null },
} as unknown as OrchestrationV2ThreadProjection["turnItems"][number];

const config = (input: { readonly causes?: boolean; readonly disabled?: boolean } = {}) =>
  ({
    environment: { capabilities: { queueWaitReasons: input.causes ?? true } },
    settings: {
      providerInstances: input.disabled ? { [providerInstanceId]: { enabled: false } } : {},
      projectSettingsOverrides: {},
    },
  }) as unknown as Parameters<typeof queueHoldNotice>[1];

const notice = (
  input: OrchestrationV2ThreadProjection,
  settings: Parameters<typeof config>[0] = {},
  workspaceMissing = false,
) => {
  const shown = queueHoldNotice(input, config(settings), workspaceMissing);
  return shown && { title: shown.title, hint: shown.hint, action: shown.action?.kind ?? null };
};

describe("the hold of a thread with nothing running", () => {
  it.each([
    ["stopped", ended("interrupted"), "Held after Stop"],
    ["provider_failed", ended("failed"), "Held after the provider failed"],
    ["provider_disabled", ended("completed"), "Held because the provider is disabled"],
    ["restart", ended("cancelled"), "Held after a restart"],
    ["steer_unconfirmed", ended("cancelled"), "Held because it may already have reached the agent"],
    ["background_work", ended("completed"), "Held because background work was running"],
    ["worktree_missing", ended("completed"), "Held because the worktree is missing"],
  ])("shows a %s hold with its reason, count and release", (cause, last, reason) => {
    expect(notice(projection([last, held(2, cause), held(3, cause)]))).toEqual({
      title: `${reason} · 2 messages waiting`,
      hint: null,
      action: "resume",
    });
  });

  it("names no reason that the server did not record", () => {
    const queued = projection([ended("interrupted"), held(2)]);
    const shown = { title: "Queue paused · 1 message waiting", hint: null, action: "resume" };
    expect(notice(queued)).toEqual(shown);
    expect(notice(projection([held(2, "a_newer_cause")]))).toEqual(shown);
    expect(notice(projection([held(2, "stopped")]), { causes: false })).toEqual(shown);
    expect(queueHoldNotice(queued, null, false)?.action?.kind).toBe("resume");
  });

  it("shows nothing while a run is active or nothing waits for a person", () => {
    const active = run(1, { status: "running", startedAt: now });
    expect(notice(projection([active, held(2, "stopped")]))).toBeNull();
    expect(notice(projection([ended("completed"), run(2)]))).toBeNull();
    expect(notice(projection([ended("completed")]))).toBeNull();
  });

  it("shows a hold on automatic notices alone, without counting them as messages", () => {
    const input = projection([ended("interrupted"), held(2, "stopped")]);
    const messages = input.messages.map((message) => ({
      ...message,
      notification: { summary: "Checks passed", source: { kind: "monitor" } },
    })) as unknown as typeof input.messages;
    expect(notice({ ...input, messages })).toEqual({
      title: "Held after Stop",
      hint: null,
      action: "resume",
    });
  });
});

describe("the step that has to come before the queue can go on", () => {
  const failedSetup = run(1, {
    status: "interrupted",
    workspacePreparation: { type: "worktree", baseRef: "main" },
  } as Partial<OrchestrationV2Run>);

  it("offers Retry while the worktree is missing, whatever held the queue", () => {
    const input = projection([failedSetup, held(2, "restart")]);
    expect(notice(input)).toEqual({
      title: "Held after a restart · 1 message waiting",
      hint: "The worktree has to be set up first",
      action: "retry_worktree",
    });
    expect(queueHoldNotice(input, config(), false)?.action).toMatchObject({ runId: "run:1" });
    // Continuing that run would only queue behind it.
    expect(canResumeThread(input, failedSetup.id, true)).toBe(false);
    // A later run had its workspace, so that one can still be continued.
    const later = run(3, { status: "interrupted", startedAt: now, completedAt: now });
    expect(canResumeThread(projection([failedSetup, held(2), later]), later.id, true)).toBe(true);
    const bound = { ...input, thread: { ...input.thread, worktreePath: "/worktree" } };
    expect(notice(bound)?.action).toBe("resume");
  });

  it("offers to continue a thread at its usage limit, though no run is held", () => {
    const input = projection([ended("failed"), run(2)], { turnItems: [limitFailure] });
    expect(notice(input)).toEqual({
      title: "Queue waiting for the usage limit · 1 message waiting",
      hint: "Continue the thread first",
      action: "continue_limited_run",
    });
    const pending = [
      { id: RuntimeRequestId.make("request"), status: "pending" },
    ] as unknown as OrchestrationV2ThreadProjection["runtimeRequests"];
    expect(notice({ ...input, runtimeRequests: pending })).toMatchObject({
      hint: "Answer the open request first",
      action: null,
    });
  });

  it("resumes a limited provider's queue directly once another provider has run", () => {
    const limited = {
      ...limitFailure,
      failure: { class: "usage_limit", message: "limit", resetAt: "2999-01-01T00:00:00.000Z" },
    } as typeof limitFailure;
    const other = run(3, {
      status: "completed",
      startedAt: now,
      completedAt: now,
      providerInstanceId: "other" as typeof providerInstanceId,
    });
    expect(
      notice(projection([ended("failed"), run(2), other], { turnItems: [limited] })),
    ).toMatchObject({ hint: null, action: "resume" });
  });

  it("offers the settings only while the provider is still disabled", () => {
    const input = projection([ended("completed"), held(2, "provider_disabled")]);
    expect(notice(input, { disabled: true })).toMatchObject({
      hint: "Enable the provider, or edit the message to choose another model",
      action: "open_provider_settings",
    });
    expect(notice(input)).toMatchObject({ hint: null, action: "resume" });
  });

  it("does not wait for a pull request watch to end", () => {
    const watching = {
      ...v2Projection.thread,
      pullRequests: [
        {
          host: "example.com",
          repository: "owner/repo",
          number: 1,
          url: "https://example.com/owner/repo/pull/1",
          source: "manual",
          linkedAt: "2026-01-01T00:00:00.000Z",
          snapshot: null,
          stack: null,
          watch: {
            startedAt: "2026-01-01T00:00:00.000Z",
            headSha: "a",
            failedChecks: [],
            passed: false,
            passedChecks: [],
          },
        },
      ],
    } as unknown as OrchestrationV2ThreadProjection["thread"];
    const input = projection([ended("completed"), held(2, "background_work")], {
      thread: watching,
    });
    expect(deriveThreadPendingBackgroundTasks(input)).toHaveLength(1);
    expect(notice(input)?.action).toBe("resume");
  });

  it("offers no button while the workspace folder is missing", () => {
    expect(notice(projection([ended("failed"), held(2, "provider_failed")]), {}, true)).toEqual({
      title: "Held after the provider failed · 1 message waiting",
      hint: "The workspace folder has to be found first",
      action: null,
    });
  });

  it("runs the command that belongs to the step", async () => {
    const calls: Array<string> = [];
    const record = (name: string) => (request?: { readonly input: unknown }) => {
      calls.push(`${name} ${JSON.stringify(request?.input ?? null)}`);
      return Promise.resolve(AsyncResult.success(undefined));
    };
    const runId = RunId.make("run:1");
    for (const action of [
      { kind: "resume" },
      { kind: "retry_worktree", runId },
      { kind: "continue_limited_run", runId },
    ] as const) {
      await releaseQueueHold({
        environmentId: "environment" as never,
        threadId,
        action,
        resumeQueue: record("resume"),
        retryWorkspacePreparation: record("retry"),
        continueThread: record("continue"),
      });
    }
    expect(calls).toEqual([
      `resume {"threadId":"${threadId}"}`,
      `retry {"threadId":"${threadId}","runId":"run:1"}`,
      "continue null",
    ]);
  });
});

describe("what a send runs with it", () => {
  it("counts the held messages, and none while the worktree is missing", () => {
    const queued = [held(2, "stopped"), held(3, "stopped"), run(4)];
    expect(heldRunIdsReleasedBySend(projection([ended("interrupted"), ...queued]))).toEqual([
      "run:2",
      "run:3",
    ]);
    const failedSetup = run(1, {
      status: "failed",
      workspacePreparation: { type: "worktree", baseRef: "main" },
    } as Partial<OrchestrationV2Run>);
    expect(heldRunIdsReleasedBySend(projection([failedSetup, ...queued]))).toEqual([]);
    expect(heldSendNotice(1).text).toBe("Sending also runs 1 held message");
    expect(heldSendNotice(2).text).toBe("Sending also runs 2 held messages");
  });

  it("cancels the rest after one of them has already started", async () => {
    const cancelled: Array<string> = [];
    const failure = AsyncResult.failure(Cause.fail(new Error("started")));
    const result = await cancelHeldRuns({
      environmentId: "environment" as never,
      threadId,
      runIds: [RunId.make("run:2"), RunId.make("run:3")],
      cancel: ({ input }) => {
        cancelled.push(input.runId);
        return Promise.resolve(input.runId === "run:2" ? failure : AsyncResult.success(undefined));
      },
    });
    expect(cancelled).toEqual(["run:2", "run:3"]);
    expect(result).toBe(failure);
  });
});
