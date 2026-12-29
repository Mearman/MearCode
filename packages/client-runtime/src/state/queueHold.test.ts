import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderThreadId,
  RunId,
  RuntimeRequestId,
  ScheduledTaskId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it } from "vite-plus/test";

import { v2Projection } from "./orchestrationV2TestFixtures.ts";
import {
  cancelHeldRuns,
  heldRunIdsStartedBySend,
  heldSendNotice,
  queueHoldCard,
} from "./queueHold.ts";
import { canResumeThread, deriveThreadPendingBackgroundTasks } from "./threadExecution.ts";

const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
const { providerInstanceId, modelSelection, projectId, id: threadId } = v2Projection.thread;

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

const config = (
  input: {
    readonly causes?: boolean;
    readonly disabled?: "machine" | "project" | "elsewhere";
  } = {},
) => {
  const off = { providerInstances: { [providerInstanceId]: { enabled: false } } };
  return {
    environment: { capabilities: { queueWaitReasons: input.causes ?? true } },
    settings: {
      providerInstances: {},
      ...(input.disabled === "machine" ? off : {}),
      projectSettingsOverrides:
        input.disabled === "project"
          ? { [projectId]: off }
          : input.disabled === "elsewhere"
            ? { "another-project": off }
            : {},
    },
    providers: [
      { instanceId: providerInstanceId, driver: "codex", continuation: { groupKey: "home" } },
      { instanceId: "same-history", driver: "codex", continuation: { groupKey: "home" } },
      { instanceId: "own-history", driver: "codex", continuation: { groupKey: "own" } },
      { instanceId: "own-history-too", driver: "codex", continuation: { groupKey: "own" } },
      { instanceId: "other-driver", driver: "claudeAgent", continuation: { groupKey: "home" } },
      { instanceId: "unknown-history", driver: "codex" },
    ],
  } as unknown as ServerConfig;
};

const environmentId = EnvironmentId.make("environment");

/** The card for `input`, with what its button runs recorded in `calls`. */
function shownCard(
  input: OrchestrationV2ThreadProjection,
  serverConfig: ServerConfig | null,
  options: { readonly workspaceMissing?: boolean; readonly canOperate?: boolean } = {},
) {
  const calls: Array<readonly [string, unknown]> = [];
  const record = (name: string) => async (request: { readonly input: unknown } | RunId) => {
    calls.push([name, typeof request === "string" ? request : request.input]);
    return AsyncResult.success(undefined);
  };
  const card = queueHoldCard<never>({
    environmentId,
    projection: input,
    config: serverConfig,
    workspaceMissing: options.workspaceMissing ?? false,
    canOperate: options.canOperate ?? true,
    commands: {
      resumeQueue: record("resume"),
      retryWorkspacePreparation: record("retry"),
      continueThread: record("continue"),
      openProviderSettings: (settings) => calls.push(["settings", settings]),
    },
  });
  return { card, calls };
}

const notice = (
  input: OrchestrationV2ThreadProjection,
  settings: Parameters<typeof config>[0] = {},
  workspaceMissing = false,
) => {
  const { card } = shownCard(input, config(settings), { workspaceMissing });
  return card && { title: card.title, hint: card.hint, button: card.button?.label ?? null };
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
      button: "Resume queue",
    });
  });

  it("names no reason that the server did not record", () => {
    const queued = projection([ended("interrupted"), held(2)]);
    const shown = { title: "Queue paused · 1 message waiting", hint: null, button: "Resume queue" };
    expect(notice(queued)).toEqual(shown);
    expect(notice(projection([held(2, "a_newer_cause")]))).toEqual(shown);
    expect(notice(projection([held(2, "stopped")]), { causes: false })).toEqual(shown);
    expect(shownCard(queued, null).card?.button?.label).toBe("Resume queue");
  });

  it("offers nothing that the server refuses while a setting cannot be read", () => {
    const refused = { hint: "Some settings of this thread cannot be read", button: null };
    const unreadable = (input: OrchestrationV2ThreadProjection, ...unreadableFields: string[]) =>
      notice({ ...input, thread: { ...input.thread, unreadableFields } });
    const stopped = projection([ended("interrupted"), held(2, "stopped")]);
    const limited = projection([ended("failed"), held(2)], { turnItems: [limitFailure] });
    expect(unreadable(stopped, "runtimeMode")).toMatchObject(refused);
    expect(unreadable(limited, "worktreePath")).toMatchObject(refused);
    // Continue saves the modes first.
    expect(unreadable(limited, "runtimeMode", "interactionMode")).toEqual(notice(limited));
    expect(notice(limited)?.button).toBe("Continue thread");
    expect(unreadable(stopped, "title")).toEqual(notice(stopped));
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
      button: "Resume queue",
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
      button: "Retry worktree setup",
    });
    // Continuing that run would only queue behind it.
    expect(canResumeThread(input, failedSetup.id, true)).toBe(false);
    // A later run had its workspace, so that one can still be continued.
    const later = run(3, { status: "interrupted", startedAt: now, completedAt: now });
    expect(canResumeThread(projection([failedSetup, held(2), later]), later.id, true)).toBe(true);
    const bound = { ...input, thread: { ...input.thread, worktreePath: "/worktree" } };
    expect(notice(bound)?.button).toBe("Resume queue");
  });

  it("offers to continue a thread at its usage limit, though no run is held", () => {
    const input = projection([ended("failed"), run(2)], { turnItems: [limitFailure] });
    expect(notice(input)).toEqual({
      title: "Queue waiting for the usage limit · 1 message waiting",
      hint: "Continue the thread first",
      button: "Continue thread",
    });
    const pending = [
      { id: RuntimeRequestId.make("request"), status: "pending" },
    ] as unknown as OrchestrationV2ThreadProjection["runtimeRequests"];
    expect(notice({ ...input, runtimeRequests: pending })).toMatchObject({
      hint: "Answer the open request first",
      button: null,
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
    ).toMatchObject({ hint: null, button: "Resume queue" });
  });

  it("offers the settings only while the provider is still disabled", () => {
    const input = projection([ended("completed"), held(2, "provider_disabled")]);
    expect(notice(input, { disabled: "machine" })).toMatchObject({
      hint: "Enable the provider, or edit the message to choose another model",
      button: "Open provider settings",
    });
    expect(notice(input)).toMatchObject({ hint: null, button: "Resume queue" });
  });

  describe("while background work that keeps the session still runs", () => {
    const onInstance = (instanceId: string) => ({
      ...modelSelection,
      instanceId: ProviderInstanceId.make(instanceId),
    });
    // The server resumes the native thread there, which needs the busy session to end first.
    const sameHistory = onInstance("same-history");
    const build = { taskId: "build", kind: "command" };
    const working = (
      model: typeof modelSelection,
      task: object = build,
    ): OrchestrationV2ThreadProjection => {
      const providerThreadId = ProviderThreadId.make("provider-thread");
      return projection(
        [
          ended("completed"),
          { ...held(2, "background_work"), modelSelection: model },
          { ...held(3, "background_work"), modelSelection: model },
        ],
        {
          thread: { ...v2Projection.thread, activeProviderThreadId: providerThreadId },
          providerThreads: [
            { id: providerThreadId, providerInstanceId, pendingBackgroundTasks: [task] },
          ] as unknown as OrchestrationV2ThreadProjection["providerThreads"],
        },
      );
    };

    it("says to end it before a message that restarts the session", () => {
      expect(notice(working(sameHistory))).toEqual({
        title: "Held because background work was running · 2 messages waiting",
        hint: "Stop the background work or wait for it to finish",
        button: null,
      });
      expect(startedBySend(working(sameHistory))).toEqual([]);
    });

    it.each([
      ["the session's model", modelSelection],
      ["a model the session switches to in place", { ...modelSelection, model: "another-model" }],
      ["an account with its own history", onInstance("own-history")],
      ["another driver", onInstance("other-driver")],
      ["an account of unknown history", onInstance("unknown-history")],
    ])("resumes once the message is on %s", (_, selection) => {
      expect(notice(working(selection))).toMatchObject({ hint: null, button: "Resume queue" });
      expect(startedBySend(working(selection))).toEqual(["run:2", "run:3"]);
    });

    // Each message moves the thread, so the next one is judged from there. The work stays behind.
    it.each([
      ["leave for another history", ["own-history", "same-history"], ["run:2", "run:3"]],
      [
        "switch within the history they moved to",
        ["own-history", "own-history-too"],
        ["run:2", "run:3"],
      ],
      [
        "come back to the busy session",
        ["own-history", providerInstanceId, "same-history"],
        ["run:2", "run:3"],
      ],
      ["start on the busy session", [providerInstanceId, "same-history"], ["run:2"]],
    ])("sends the held messages that %s", (_, instanceIds, started) => {
      const runs = instanceIds.map((instanceId, index) => ({
        ...held(index + 2, "background_work"),
        providerInstanceId: ProviderInstanceId.make(instanceId),
        modelSelection: onInstance(instanceId),
      }));
      const { thread, providerThreads } = working(modelSelection);
      const input = projection([ended("completed"), ...runs], { thread, providerThreads });
      expect(startedBySend(input)).toEqual(started);
    });

    // One message is fresh. The last one starts only if the busy session has ended by then.
    it.each<
      readonly [
        string,
        { readonly shared?: boolean; readonly scheduled?: boolean; readonly freshAt?: number },
        ReadonlyArray<string>,
        number,
      ]
    >([
      ["ends the session it leaves", {}, [providerInstanceId, "same-history"], 2],
      [
        "keeps a session that serves many threads",
        { shared: true },
        [providerInstanceId, "same-history"],
        1,
      ],
      [
        "ends no session for a schedule",
        { scheduled: true },
        [providerInstanceId, "same-history"],
        1,
      ],
      [
        "ends even a shared session when it moves to another history",
        { shared: true },
        ["own-history", providerInstanceId, "same-history"],
        3,
      ],
      [
        "ends even a shared session when it moves to another account of its history",
        { shared: true },
        ["same-history", providerInstanceId, "same-history"],
        3,
      ],
      [
        "takes the conversation from the busy session it moves back to",
        { freshAt: 1 },
        ["own-history", providerInstanceId, "same-history"],
        3,
      ],
    ])("%s", (_, { shared = false, scheduled = false, freshAt = 0 }, instanceIds, started) => {
      const runs = instanceIds.map((instanceId, index) => ({
        ...held(index + 2, "background_work"),
        providerInstanceId: ProviderInstanceId.make(instanceId),
        modelSelection: onInstance(instanceId),
        ...(index === freshAt ? { freshContext: true } : {}),
      }));
      const { thread, providerThreads } = working(modelSelection);
      const providerSessions = [
        {
          id: "provider-session",
          providerInstanceId,
          status: "ready",
          capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: shared } },
        },
      ] as unknown as OrchestrationV2ThreadProjection["providerSessions"];
      const input = projection([ended("completed"), ...runs], {
        thread,
        providerThreads,
        providerSessions,
      });
      const messages = input.messages.map((message) =>
        scheduled && message.id === "message:2"
          ? { ...message, scheduledTaskId: ScheduledTaskId.make("task") }
          : message,
      );
      expect(startedBySend({ ...input, messages })).toEqual(
        runs.slice(0, started).map(({ id }) => id),
      );
    });

    it("moves a message that follows the thread along with it", () => {
      const own = ProviderInstanceId.make("own-history");
      const input = working(modelSelection);
      const runs = input.runs.map((entry) =>
        entry.ordinal === 2 ? { ...entry, modelSelection: onInstance("own-history") } : entry,
      );
      const messages = input.messages.map((message) =>
        message.id === "message:3"
          ? { ...message, followsThreadSelection: true as const }
          : message,
      );
      const started = (disabled: typeof own) =>
        heldRunIdsStartedBySend({ ...input, runs, messages }, {
          ...config(),
          settings: {
            providerInstances: { [disabled]: { enabled: false } },
            projectSettingsOverrides: {},
          },
        } as unknown as ServerConfig);
      expect(started(providerInstanceId)).toEqual(["run:2", "run:3"]);
      expect(started(own)).toEqual([]);
    });

    const scheduled = { freshContext: true, scheduled: true } as const;
    it.each([
      ["a schedule, then a fresh message", [scheduled, { freshContext: true }], 3],
      ["a schedule, a reply, then a fresh message", [scheduled, {}, { freshContext: true }], 4],
      ["a schedule, then a reply", [scheduled, {}], 2],
    ] satisfies ReadonlyArray<
      readonly [string, ReadonlyArray<{ freshContext?: true; scheduled?: true }>, number]
    >)("judges a move to another account by the conversation after %s", (_, first, started) => {
      const base = working(modelSelection);
      const runs = [...first, {}].map((fields, index) => ({
        ...held(index + 2, "background_work"),
        modelSelection: index === first.length ? sameHistory : modelSelection,
        ...("freshContext" in fields ? { freshContext: true } : {}),
      }));
      const input = projection([ended("completed"), ...runs], {
        thread: base.thread,
        providerThreads: base.providerThreads,
        providerSessions: [
          {
            providerInstanceId,
            status: "ready",
            capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
          },
        ] as unknown as OrchestrationV2ThreadProjection["providerSessions"],
      });
      const messages = input.messages.map((message) =>
        message.id === "message:2"
          ? { ...message, scheduledTaskId: ScheduledTaskId.make("task") }
          : message,
      );
      expect(startedBySend({ ...input, messages })).toEqual(
        runs.slice(0, started).map(({ id }) => id),
      );
    });

    it("lists work that a live session behind the active one still does", () => {
      const input = working(sameHistory);
      const [busy] = input.providerThreads;
      const active = ProviderThreadId.make("schedule-thread");
      const providerSessionId = "provider-session";
      const behind = (status: "ready" | "stopped") => ({
        ...input,
        thread: { ...input.thread, activeProviderThreadId: active },
        providerThreads: [
          { ...busy, appThreadId: threadId, providerSessionId, ownerNodeId: null },
          { id: active, providerInstanceId, providerSessionId: "other", ownerNodeId: null },
        ] as unknown as OrchestrationV2ThreadProjection["providerThreads"],
        providerSessions: [
          { id: providerSessionId, providerInstanceId, status },
        ] as unknown as OrchestrationV2ThreadProjection["providerSessions"],
      });
      expect(notice(behind("ready"))?.hint).toBe(
        "Stop the background work or wait for it to finish",
      );
      expect(notice(behind("stopped"))?.button).toBe("Resume queue");
    });

    it.each([
      {
        move: "resumes the busy one",
        busyThread: "conversation",
        hint: "Stop the background work or wait for it to finish",
      },
      { move: "leaves the busy one alone", busyThread: "older", hint: null },
      {
        move: "resumes the busy one, though a steer replaced the schedule's prompt",
        busyThread: "conversation",
        steered: true,
        hint: "Stop the background work or wait for it to finish",
      },
      {
        move: "resumes the busy one, though the loaded history starts after the schedule's prompt",
        busyThread: "conversation",
        cut: true,
        hint: "Stop the background work or wait for it to finish",
      },
      {
        move: "resumes the busy one, though a steer followed a schedule's prompt that is not loaded",
        busyThread: "conversation",
        cut: true,
        steered: true,
        hint: "Stop the background work or wait for it to finish",
      },
      {
        // Nobody replied to the launch, so the schedule's latest run is all the thread has.
        move: "leaves the run alone with which the schedule launched the thread",
        threads: ["conversation", "schedule"],
        busyThread: "conversation",
        launched: true,
        hint: null,
      },
    ])("asks for Stop only if the move $move", (scenario) => {
      const { busyThread, hint, steered = false, launched = false, cut = false } = scenario;
      const threads = scenario.threads ?? ["older", "conversation", "schedule"];
      // A schedule on another account ran last, and the picker is already on the message's account.
      const base = working(sameHistory);
      const schedule = {
        ...ended("completed"),
        id: RunId.make("run:schedule"),
        userMessageId: MessageId.make("message:schedule"),
        ordinal: 5,
        freshContext: true,
      };
      const steer = MessageId.make("message:steer");
      const ordinals: Record<string, number> = { older: 0, conversation: 1, schedule: 5 };
      const prompt = (run: OrchestrationV2Run) => ({
        ...limitFailure,
        type: "user_message",
        id: TurnItemId.make(`prompt:${run.id}`),
        status: "completed",
        runId: run.id,
        ordinal: run.ordinal,
        messageId: run.userMessageId,
        inputIntent: "turn_start",
        scheduledTaskId: ScheduledTaskId.make("task"),
      });
      const input = projection(
        [...base.runs, steered ? { ...schedule, userMessageId: steer } : schedule],
        {
          thread: {
            ...base.thread,
            modelSelection: sameHistory,
            activeProviderThreadId: ProviderThreadId.make("schedule"),
          },
          providerThreads: threads.map((id) => ({
            id,
            appThreadId: threadId,
            providerInstanceId: id === "schedule" ? "own-history" : providerInstanceId,
            providerSessionId: `session:${id}`,
            ownerNodeId: null,
            firstRunOrdinal: ordinals[id],
            lastRunOrdinal: ordinals[id],
            pendingBackgroundTasks:
              id === busyThread ? [{ taskId: "wakeup", kind: "command" }] : [],
          })) as unknown as OrchestrationV2ThreadProjection["providerThreads"],
          providerSessions: threads.map((id, index) => ({
            id: `session:${id}`,
            providerInstanceId: id === "schedule" ? "own-history" : providerInstanceId,
            status: "ready",
            updatedAt: DateTime.makeUnsafe(index),
            capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
          })) as unknown as OrchestrationV2ThreadProjection["providerSessions"],
          turnItems: [
            ...(launched ? [prompt(base.runs[0]!)] : []),
            cut
              ? { ...limitFailure, type: "assistant_message", runId: schedule.id }
              : prompt(schedule),
          ] as unknown as OrchestrationV2ThreadProjection["turnItems"],
        },
      );
      const messages = [
        ...input.messages
          .filter(({ id }) => id !== schedule.userMessageId && id !== steer)
          .map((message) => ({ ...message, followsThreadSelection: true as const })),
        {
          ...input.messages[0]!,
          id: schedule.userMessageId,
          runId: schedule.id,
          role: "user" as const,
          createdAt: now,
          scheduledTaskId: ScheduledTaskId.make("task"),
        },
        {
          ...input.messages[0]!,
          id: steer,
          runId: schedule.id,
          role: "user" as const,
          createdAt: DateTime.add(now, { seconds: 1 }),
        },
      ];
      expect(notice({ ...input, messages })?.hint).toBe(hint);
    });

    it("ends the session that a fresh message following the thread leaves, not the picked one", () => {
      const picked = onInstance("own-history");
      const base = working(modelSelection);
      const selections = [picked, modelSelection, sameHistory];
      const runs = selections.map((selection, index) => ({
        ...held(index + 2, "background_work"),
        modelSelection: selection,
        ...(index === 0 ? { freshContext: true } : {}),
      }));
      const input = projection([ended("completed"), ...runs], {
        thread: { ...base.thread, modelSelection: picked },
        providerThreads: base.providerThreads,
      });
      const messages = input.messages.map((message) =>
        message.id === "message:2"
          ? { ...message, followsThreadSelection: true as const }
          : message,
      );
      expect(startedBySend({ ...input, messages })).toEqual(["run:2", "run:3", "run:4"]);
    });

    it("resumes once the work has ended", () => {
      const done = { ...working(sameHistory), providerThreads: [] };
      expect(notice(done)).toMatchObject({ hint: null, button: "Resume queue" });
    });

    it("does not wait for a pull request watch", () => {
      const watch = { taskId: "pull-request-watch:1", kind: "monitor" };
      const watching = working(sameHistory, watch);
      expect(deriveThreadPendingBackgroundTasks(watching)).toHaveLength(1);
      expect(notice(watching)?.button).toBe("Resume queue");
    });
  });

  it("opens the settings where the provider was turned off", async () => {
    const input = projection([ended("completed"), held(2, "provider_disabled")]);
    for (const [disabled, project] of [
      ["machine", null],
      ["project", projectId],
    ] as const) {
      const { card, calls } = shownCard(input, config({ disabled }));
      await card?.button?.press();
      expect(calls).toEqual([
        ["settings", { environmentId, instanceId: providerInstanceId, projectId: project }],
      ]);
    }
    expect(notice(input, { disabled: "elsewhere" })?.button).toBe("Resume queue");
  });

  it("offers no button while the workspace folder is missing", () => {
    expect(notice(projection([ended("failed"), held(2, "provider_failed")]), {}, true)).toEqual({
      title: "Held after the provider failed · 1 message waiting",
      hint: "The workspace folder has to be found first",
      button: null,
    });
  });

  it("runs the command that belongs to the step", async () => {
    for (const [input, expected] of [
      [projection([ended("interrupted"), held(2, "stopped")]), ["resume", { threadId }]],
      [
        projection([failedSetup, held(2, "restart")]),
        ["retry", { threadId, runId: failedSetup.id }],
      ],
      [projection([ended("failed"), run(2)], { turnItems: [limitFailure] }), ["continue", "run:1"]],
    ] as const) {
      const { card, calls } = shownCard(input, config());
      await card?.button?.press();
      expect(calls).toEqual([expected]);
    }
  });

  it("offers no button to a connection that may only read", () => {
    const input = projection([ended("interrupted"), held(2, "stopped")]);
    expect(shownCard(input, config(), { canOperate: false }).card).toEqual({
      title: "Held after Stop · 1 message waiting",
      hint: null,
      button: null,
    });
  });
});

const startedBySend = (
  input: OrchestrationV2ThreadProjection,
  settings: Parameters<typeof config>[0] = {},
) => heldRunIdsStartedBySend(input, config(settings));

describe("what a send runs with it", () => {
  it("leaves out what the server would hold again, and all behind it", () => {
    const other = ProviderInstanceId.make("other");
    const queued = [
      {
        ...held(2, "stopped"),
        providerInstanceId: other,
        modelSelection: { ...modelSelection, instanceId: other },
      },
      held(3, "stopped"),
      held(4, "stopped"),
    ];
    const input = projection([ended("interrupted"), ...queued]);
    expect(startedBySend(input)).toEqual(["run:2", "run:3", "run:4"]);
    expect(startedBySend(input, { disabled: "machine" })).toEqual(["run:2"]);
    expect(
      startedBySend(projection([ended("completed"), held(2, "provider_disabled")]), {
        disabled: "project",
      }),
    ).toEqual([]);
  });

  it("counts the held messages, and none while the worktree is missing", () => {
    const queued = [held(2, "stopped"), held(3, "stopped"), run(4)];
    expect(startedBySend(projection([ended("interrupted"), ...queued]))).toEqual([
      "run:2",
      "run:3",
    ]);
    const failedSetup = run(1, {
      status: "failed",
      workspacePreparation: { type: "worktree", baseRef: "main" },
    } as Partial<OrchestrationV2Run>);
    expect(startedBySend(projection([failedSetup, ...queued]))).toEqual([]);
    expect(heldSendNotice(1).text).toBe("Sending also runs 1 held message");
    expect(heldSendNotice(2).text).toBe("Sending also runs 2 held messages");
  });

  it("cancels the rest after one of them has already started", async () => {
    const cancelled: Array<string> = [];
    const failure = AsyncResult.failure(Cause.fail(new Error("started")));
    const result = await cancelHeldRuns({
      environmentId,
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
