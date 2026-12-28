import { assert, describe, it } from "@effect/vitest";
import { ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";

const codexModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const altModel = { instanceId: ProviderInstanceId.make("codex_alt"), model: "gpt-5.5" };
const claudeModel = { instanceId: ProviderInstanceId.make("claude"), model: "claude-sonnet-4-6" };

describe("Spec: Queue and Holds", () => {
  it.effect.each(["provider_error", "usage_limit"] as const)(
    "holds a queued message after a %s failure until resumed or reset passes",
    (failureClass) => {
      const story = Story.make({ name: `queue-hold-${failureClass}` });
      const t1 = Thread.ref(`queue-hold-${failureClass}`);
      return story(
        Story.runningTurn(t1, "active"),
        Story.when(Thread.queue(t1, "queued")),
        Story.emit(
          Provider.turnFailed(t1, {
            message: "Provider failed",
            class: failureClass,
            code: "provider_failed",
            ...(failureClass === "usage_limit" ? { resetInMs: 60 * 60_000 } : {}),
          }),
        ),
        ...(failureClass === "provider_error"
          ? [
              Story.runs(t1, ["failed", "queued:held"]),
              Story.when(Thread.resumeQueue(t1)),
              Story.turnStarts(t1, "queued"),
              Story.emit(Provider.turnCompleted(t1)),
              Story.runs(t1, ["failed", "completed"]),
            ]
          : [
              Story.resumeQueuedRuns(),
              Story.runs(t1, ["failed", "queued"]),
              Story.projection(t1, (p) => {
                assert.isFalse(p.turnItems.some((item) => item.runId === p.runs[1]?.id));
              }),
              Story.when(Thread.resumeQueue(t1)),
              Story.rejected("OrchestratorDispatchError", /Continue the limited thread/),
              Story.runs(t1, ["failed", "queued"]),
            ]),
      );
    },
  );

  it.effect(
    "sends a message whose own compaction failed first, unless the user asked for it",
    () => {
      const story = Story.make({ name: "queue-behind-failed-compaction" });
      const chip = Thread.ref("compact-before-send");
      const asked = Thread.ref("compact-by-hand");
      const compacting = (
        thread: typeof chip,
        options: Parameters<typeof Thread.send>[2],
        ends: { readonly runEndsAs?: "completed" },
      ) => [
        Story.runningTurn(thread, "hello"),
        Story.emit(Provider.turnCompleted(thread)),
        Story.when(Thread.send(thread, "/compact", options)),
        Story.call(Provider.compactThread, { threadId: thread, text: "/compact" }),
        Story.succeed(Provider.compactThread),
        Story.emit(Provider.turnRunning(thread)),
        Story.when(Thread.queue(thread, "go on")),
        Story.emit(
          Provider.turnFailed(thread, { message: "Error during compaction: network", ...ends }),
        ),
      ];
      const named = (thread: typeof chip) =>
        Story.projection(thread, (p) => {
          const error = p.turnItems.find((item) => item.type === "error");
          assert.equal(
            error?.type === "error" ? error.failure.kind : undefined,
            "compaction_failed",
          );
        });
      return story(
        ...compacting(chip, { idleCompaction: "onReturn" }, { runEndsAs: "completed" }),
        Story.turnStarts(chip, "go on"),
        Story.runs(chip, ["completed", "completed", "running"]),
        named(chip),
        Story.emit(Provider.turnCompleted(chip)),

        ...compacting(asked, {}, {}),
        Story.runs(asked, ["completed", "failed", "queued:held"]),
        named(asked),
      );
    },
  );

  // However it ends, the conversation is as it was, so the message it was sent for goes on.
  describe.each([true, false])(
    "a compaction sent for a message, continuing lost turns: %s",
    (on) => {
      const story = Story.make({
        name: `lost-idle-compaction-${on ? "on" : "off"}`,
        continueThreadsAfterServerUpdate: on,
      });
      const sent = (thread: ReturnType<typeof Thread.ref>) => [
        Story.runningTurn(thread, "hello"),
        Story.emit(Provider.turnCompleted(thread)),
        Story.when(Thread.send(thread, "/compact", { idleCompaction: "onReturn" })),
        Story.call(Provider.compactThread, { threadId: thread, text: "/compact" }),
      ];
      const compacting = (thread: ReturnType<typeof Thread.ref>) => [
        ...sent(thread),
        Story.succeed(Provider.compactThread),
        Story.emit(Provider.turnRunning(thread)),
        Story.when(Thread.queue(thread, "go on")),
      ];
      const noTurnLeft = (p: OrchestrationV2ThreadProjection) =>
        assert.isFalse(
          p.providerTurns.some((turn) => turn.status === "running" || turn.status === "pending"),
        );
      const goesOn = (thread: ReturnType<typeof Thread.ref>) => [
        Story.turnStarts(thread, "go on"),
        Story.emit(Provider.turnCompleted(thread)),
        Story.runs(thread, ["completed", "completed", "completed"]),
        Story.projection(thread, (p) => {
          assert.lengthOf(
            p.turnItems.filter((item) => item.type === "error"),
            1,
          );
          noTurnLeft(p);
        }),
      ];

      it.effect("a lost provider that its adapter reports holds nothing back", () => {
        const t1 = Thread.ref("compaction-runtime-lost");
        return story(
          ...compacting(t1),
          Story.emit(
            Provider.turnFailed(t1, {
              message: "The agent process exited.",
              class: "transport_error",
              runtimeLost: true,
            }),
          ),
          ...goesOn(t1),
        );
      });

      it.effect("a lost provider that ends its stream holds nothing back", () => {
        const t1 = Thread.ref("compaction-stream-failed");
        return story(
          ...compacting(t1),
          Story.emit(Provider.streamFailed(t1, { cause: "provider process exited" })),
          Story.call(Provider.interruptTurn, { threadId: t1 }),
          Story.fail(Provider.interruptTurn, Provider.interruptError("provider already exited")),
          ...goesOn(t1),
        );
      });

      it.effect("one that does not start holds nothing back", () => {
        const t1 = Thread.ref("compaction-not-started");
        return story(
          ...sent(t1),
          Story.when(Thread.queue(t1, "go on")),
          Story.fail(Provider.compactThread, Provider.startError("session busy")),
          ...goesOn(t1),
        );
      });

      it.effect("the message waits until a turn left by a refused start was stopped", () => {
        const t1 = Thread.ref("compaction-refused-while-running");
        return story(
          ...sent(t1),
          Story.emit(Provider.turnRunning(t1)),
          Story.when(Thread.queue(t1, "go on")),
          Story.fail(Provider.compactThread, Provider.startError("connection lost")),
          Story.call(Provider.interruptTurn, { threadId: t1 }),
          Story.notCalled(Provider.startTurn),
          Story.succeed(Provider.interruptTurn),
          ...goesOn(t1),
        );
      });

      it.effect("one whose provider session does not open holds nothing back", () => {
        const opening = Story.make({
          name: `unopened-idle-compaction-${on ? "on" : "off"}`,
          continueThreadsAfterServerUpdate: on,
          providers: { codex: { scriptOpenSession: true } },
        });
        const t1 = Thread.ref("compaction-session-not-opened");
        const opens = [
          Story.call(Provider.openSession, { threadId: t1 }),
          Story.succeed(Provider.openSession),
        ];
        return opening(
          Story.when(Thread.create(t1)),
          Story.when(Thread.send(t1, "hello")),
          ...opens,
          Story.turnStarts(t1, "hello"),
          Story.emit(Provider.turnCompleted(t1)),
          // The process exits between the turns, so the compaction has to open a session.
          Story.emit(Provider.streamEnded(t1)),
          Story.when(Thread.send(t1, "/compact", { idleCompaction: "onReturn" })),
          Story.call(Provider.openSession, { threadId: t1 }),
          Story.when(Thread.queue(t1, "go on")),
          Story.fail(
            Provider.openSession,
            ({ driver, providerSessionId }) =>
              new ProviderAdapter.ProviderAdapterOpenSessionError({
                driver,
                providerSessionId,
                requiresSignIn: true,
                cause: new Error("Signed out"),
              }),
          ),
          ...opens,
          ...goesOn(t1),
        );
      });

      // Recovery notes the restart in the thread, so it leaves no error row.
      const goesOnAfterRestart = (thread: ReturnType<typeof Thread.ref>) => [
        Story.turnStarts(thread, "go on"),
        Story.emit(Provider.turnCompleted(thread)),
        Story.runs(thread, ["completed", "completed", "completed"]),
        Story.projection(thread, (p) => {
          assert.deepEqual(
            p.turnItems.flatMap((item) => (item.type === "system_notice" ? [item.title] : [])),
            ["Server restarted"],
          );
          noTurnLeft(p);
        }),
      ];

      it.effect("a server that crashes under it holds nothing back", () => {
        const t1 = Thread.ref("compaction-crash");
        return story(...compacting(t1), Story.reconcile("startup"), ...goesOnAfterRestart(t1));
      });

      it.effect("a server that shuts down and starts again holds nothing back", () => {
        const t1 = Thread.ref("compaction-shutdown");
        return story(
          ...compacting(t1),
          Story.reconcile("shutdown"),
          Story.advance("1 second"),
          Story.reconcile("startup"),
          ...goesOnAfterRestart(t1),
        );
      });

      it.effect("a server that restarts before it was accepted holds nothing back", () => {
        const t1 = Thread.ref("compaction-crash-unaccepted");
        return story(
          ...sent(t1),
          Story.when(Thread.queue(t1, "go on")),
          Story.reconcile("startup", { abortInFlightCalls: true }),
          ...goesOnAfterRestart(t1),
        );
      });

      it.effect("a server that restarts just after it ended holds nothing back", () => {
        const t1 = Thread.ref("compaction-ended-crash");
        return story(
          ...compacting(t1),
          // The message starts once the effects of the ended run have run.
          Story.emitBeforeEffects(Provider.turnCompleted(t1)),
          Story.runs(t1, ["completed", "completed", "queued"]),
          Story.reconcile("startup"),
          Story.turnStarts(t1, "go on"),
          Story.emit(Provider.turnCompleted(t1)),
          Story.runs(t1, ["completed", "completed", "completed"]),
        );
      });

      it.effect("a Stop still holds the message when the server then restarts", () => {
        const t1 = Thread.ref("compaction-stopped-crash");
        return story(
          ...compacting(t1),
          Story.when(Thread.stop(t1)),
          Story.call(Provider.interruptTurn, { threadId: t1 }),
          Story.reconcile("startup", { abortInFlightCalls: true }),
          Story.runs(t1, ["completed", "cancelled", "queued:held"]),
        );
      });

      it.effect.each(["transport_error", "permission_error"] as const)(
        "a %s holds nothing back",
        (failureClass) => {
          const t1 = Thread.ref(`compaction-${failureClass}`);
          return story(
            ...compacting(t1),
            Story.emit(
              Provider.turnFailed(t1, {
                message: "Could not reach the provider.",
                class: failureClass,
                runEndsAs: "completed",
              }),
            ),
            ...goesOn(t1),
          );
        },
      );

      it.effect("a Stop still holds the message when the provider then goes away", () => {
        const t1 = Thread.ref("compaction-stopped");
        return story(
          ...compacting(t1),
          Story.when(Thread.stop(t1)),
          Story.call(Provider.interruptTurn, { threadId: t1 }),
          Story.succeed(Provider.interruptTurn),
          Story.emit(
            Provider.turnFailed(t1, {
              message: "The agent process exited.",
              class: "transport_error",
              runtimeLost: true,
            }),
          ),
          Story.runs(t1, ["completed", "failed", "queued:held"]),
        );
      });
    },
  );

  it.effect("a restart under an unaccepted compaction still continues lost background work", () => {
    const story = Story.make({
      name: "idle-compaction-background-work",
      continueThreadsAfterServerUpdate: true,
      providers: { claudeAgent: { driver: "claudeAgent", backgroundTasksEndWithProcess: true } },
    });
    const t1 = Thread.ref("compaction-background-work");
    return story(
      Story.runningTurn(t1, "work"),
      Story.emit(
        Provider.backgroundTasks(t1, [
          { taskId: "b8sleep180", kind: "command", description: "sleep 180", awaited: true },
        ]),
      ),
      Story.emit(Provider.noWait(Provider.turnCompleted(t1))),
      Story.when(Thread.send(t1, "/compact", { idleCompaction: "onReturn" })),
      Story.call(Provider.compactThread, { threadId: t1, text: "/compact" }),
      Story.when(Thread.queue(t1, "go on")),
      Story.reconcile("startup", { abortInFlightCalls: true }),
      Story.turnStarts(t1, /b8sleep180/),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "go on"),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });

  it.effect("releases held agent messages once a later run completes, not the user's", () => {
    const story = Story.make({ name: "queue-release-held-agent" });
    const t1 = Thread.ref("held-agent");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(
        Thread.queue(t1, "agent-issue", { createdBy: "agent", creationSource: "server" }),
        Thread.queue(t1, "user-follow-up"),
      ),
      Story.emit(Provider.turnFailed(t1, { message: "transient 502" })),
      Story.runs(t1, ["failed", "queued:held", "queued:held"]),

      // A new turn completing releases the held agent message while leaving the user's held.
      Story.when(Thread.send(t1, "tick", { createdBy: "agent", creationSource: "server" })),
      Story.turnStarts(t1, "tick"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "agent-issue"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["failed", "queued:held", "completed", "completed"]),
    );
  });

  it.effect.each(["the reset passes", "the user resumes"] as const)(
    "holds a limited provider's queue through another provider's turn until %s",
    (release) => {
      const story = Story.make({
        name: `queue-limit-switch-${release}`,
        defaultModel: codexModel,
        providers: {
          codex: { driver: "codex" },
          codex_alt: { driver: "codex" },
        },
      });
      const t1 = Thread.ref(`limit-switch-${release}`);
      return story(
        Story.when(Thread.create(t1, { modelSelection: codexModel })),
        Story.when(Thread.send(t1, "limited")),
        Story.turnStarts(t1, "limited"),
        Story.when(Thread.queue(t1, "queued-codex", { modelSelection: codexModel })),
        Story.emit(
          Provider.turnFailed(t1, {
            message: "Usage limit reached",
            class: "usage_limit",
            code: "usage_limit",
            resetInMs: 60 * 60_000,
          }),
        ),

        // A turn on another provider unloads codex and completes while codex remains limited.
        Story.when(Thread.send(t1, "alt-turn", { modelSelection: altModel })),
        Story.call(story.providers.codex.unloadThread, { threadId: t1 }),
        Story.succeed(story.providers.codex.unloadThread),
        Story.call(story.providers.codex_alt.startTurn, { threadId: t1, text: /alt-turn/ }),
        Story.succeed(story.providers.codex_alt.startTurn),
        Story.emit(Provider.turnRunning(t1)),
        Story.emit(Provider.turnCompleted(t1)),
        Story.resumeQueuedRuns(),
        Story.runs(t1, ["failed", "queued", "completed"]),

        ...(release === "the reset passes"
          ? [Story.advance("61 minutes"), Story.resumeQueuedRuns()]
          : [
              Story.when(Thread.resumeQueue(t1)),
              Story.call(story.providers.codex_alt.unloadThread, { threadId: t1 }),
              Story.succeed(story.providers.codex_alt.unloadThread),
            ]),
        Story.call(story.providers.codex.startTurn, { threadId: t1, text: /queued-codex/ }),
        Story.succeed(story.providers.codex.startTurn),
        Story.emit(Provider.turnRunning(t1)),
        Story.emit(Provider.turnCompleted(t1)),
        Story.runs(t1, ["failed", "completed", "completed"]),
      );
    },
  );

  it.effect(
    "starts queued agent and scheduled deliveries on a model selection set while they waited",
    () => {
      const picked = { ...codexModel, model: "gpt-5.5" };
      const story = Story.make({
        name: "queue-later-model-pick",
        defaultModel: codexModel,
        providers: {
          codex: { driver: "codex" },
          codex_alt: { driver: "codex" },
        },
      });
      const t1 = Thread.ref("later-pick-agent");
      const t2 = Thread.ref("later-pick-scheduled");
      return story(
        // Agent message with no explicit model inherits the selection picked while waiting.
        Story.runningTurn(t1, "active"),
        Story.when(Thread.queue(t1, "agent msg", { createdBy: "agent", creationSource: "mcp" })),
        Story.when(Thread.setModel(t1, picked)),
        Story.emit(Provider.turnCompleted(t1)),
        Story.call(story.providers.codex.applyModelSelection, { threadId: t1 }),
        Story.succeed(story.providers.codex.applyModelSelection),
        Story.call(story.providers.codex.startTurn, { threadId: t1, text: /agent msg/ }),
        Story.succeed(story.providers.codex.startTurn),
        Story.emit(Provider.turnRunning(t1)),
        Story.emit(Provider.turnCompleted(t1)),
        Story.projection(t1, (p) => {
          assert.deepEqual(p.runs[1]?.modelSelection, picked);
          assert.deepEqual(p.thread.modelSelection, picked);
        }),

        // Scheduled task delivery follows a provider/model change made while the queue was held.
        Story.runningTurn(t2, "busy"),
        Story.when(
          Thread.queue(t2, "scheduled prompt", {
            scheduledTaskId: ScheduledTaskId.make("task:later-pick"),
          }),
        ),
        Story.when(Thread.stop(t2)),
        Story.call(story.providers.codex.interruptTurn, { threadId: t2 }),
        Story.succeed(story.providers.codex.interruptTurn),
        Story.emit(Provider.turnInterrupted(t2)),
        Story.when(Thread.setModel(t2, altModel)),
        Story.when(Thread.resumeQueue(t2)),
        Story.call(story.providers.codex.unloadThread, { threadId: t2 }),
        Story.succeed(story.providers.codex.unloadThread),
        Story.call(story.providers.codex_alt.startTurn, {
          threadId: t2,
          text: /scheduled prompt/,
        }),
        Story.succeed(story.providers.codex_alt.startTurn),
        Story.emit(Provider.turnRunning(t2)),
        Story.emit(Provider.turnCompleted(t2)),
        Story.projection(t2, (p) => {
          assert.deepEqual(p.runs[1]?.modelSelection, altModel);
          assert.equal(p.thread.providerInstanceId, altModel.instanceId);
        }),
      );
    },
  );

  it.effect("places held queued messages after a continuation that started first", () => {
    const story = Story.make({ name: "queue-continuation-order" });
    const t1 = Thread.ref("continuation-order");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.queue(t1, "first-queued"), Thread.queue(t1, "second-queued")),
      Story.when(Thread.stop(t1)),
      Story.call(Provider.interruptTurn, { threadId: t1 }),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnInterrupted(t1)),
      Story.runs(t1, ["interrupted", "queued:held", "queued:held"]),

      Story.when(Thread.send(t1, "continue")),
      Story.turnStarts(t1, "continue"),
      Story.when(Thread.resumeQueue(t1)),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "first-queued"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "second-queued"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.projection(t1, (p) => {
        const texts = p.runs.map(
          (run) => p.messages.find((msg) => msg.id === run.userMessageId)?.text,
        );
        assert.deepEqual(texts, ["active", "continue", "first-queued", "second-queued"]);
        const ordinals = p.runs.map((run) => run.ordinal);
        assert.deepEqual(
          ordinals,
          ordinals.toSorted((a, b) => a - b),
        );
      }),
    );
  });

  it.effect(
    "rejects moving a queued message ahead of a wake notification and starts wakes behind a failure",
    () => {
      const story = Story.make({ name: "queue-wake-ordering" });
      const t1 = Thread.ref("wake-ordering");
      return story(
        Story.runningTurn(t1, "active"),
        Story.when(
          Thread.queue(t1, "provider-wake", {
            createdBy: "agent",
            creationSource: "provider",
            notification: {
              source: { kind: "background_task" },
              outcome: "updated",
              summary: "Background activity updated",
            },
          }),
          Thread.queue(t1, "queued-user"),
        ),
        // Wake notifications stay ahead of user-queued messages.
        Story.when(Thread.reorderQueued(t1, 1, 0)),
        Story.rejected("OrchestratorDispatchError", /cannot be reordered ahead/),

        // When the active run fails, the provider wake still starts while the user's message is held.
        Story.emit(Provider.turnFailed(t1, { message: "HTTP 502" })),
        Story.turnStarts(t1, "provider-wake"),
        Story.emit(Provider.turnCompleted(t1)),
        Story.runs(t1, ["failed", "completed", "queued:held"]),
      );
    },
  );

  it.effect("edits, re-targets provider/model, and removes queued runs", () => {
    const story = Story.make({
      name: "queue-edit-remove",
      defaultModel: claudeModel,
      providers: {
        claude: { driver: "claudeAgent" },
        codex: { driver: "codex" },
        codex_alt: { driver: "codex" },
      },
    });
    const t1 = Thread.ref("queue-edit");
    const editedSelection = {
      ...altModel,
      options: [
        { id: "reasoningEffort", value: "medium" },
        { id: "fastMode", value: true },
      ],
    };
    return story(
      Story.when(Thread.create(t1, { modelSelection: claudeModel })),
      Story.when(Thread.send(t1, "active")),
      Story.call(story.providers.claude.startTurn, { threadId: t1, text: "active" }),
      Story.succeed(story.providers.claude.startTurn),
      Story.emit(Provider.turnRunning(t1)),
      Story.when(
        Thread.queue(t1, "original", { modelSelection: codexModel }),
        Thread.queue(t1, "to-remove", { modelSelection: codexModel }),
      ),

      Story.when(
        Thread.editQueued(t1, 0, {
          text: "edited prompt",
          modelSelection: editedSelection,
        }),
      ),
      Story.when(Thread.cancelQueued(t1, 1)),
      Story.projection(t1, (p) => {
        const edited = p.runs[1]!;
        const cancelled = p.runs[2]!;
        assert.deepEqual(edited.modelSelection, editedSelection);
        assert.equal(cancelled.status, "cancelled");
        assert.isFalse(
          p.visibleTurnItems.some(
            (row) => row.item.type === "user_message" && row.item.runId === cancelled.id,
          ),
        );
      }),

      Story.emit(Provider.turnCompleted(t1)),
      Story.call(story.providers.claude.unloadThread, { threadId: t1 }),
      Story.succeed(story.providers.claude.unloadThread),
      Story.call(story.providers.codex_alt.startTurn, {
        threadId: t1,
        text: /edited prompt/,
      }),
      Story.succeed(story.providers.codex_alt.startTurn),
      Story.emit(Provider.turnRunning(t1)),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed", "completed", "cancelled"]),
    );
  });
});
