import { assert, describe, it } from "@effect/vitest";
import {
  type ProviderThreadId,
  ScheduledTaskId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
  QueueHoldCause,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  describeQueueHold,
  type QueueHoldFacts,
  type QueueReleaseStep,
} from "@t3tools/shared/queueHold";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { ProviderEventBuilder } from "../testkit/story/ProviderEvents.ts";
import type { Step } from "../testkit/story/Step.ts";
import type { StoryProviderConfig } from "../testkit/story/StubAdapter.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

const codexModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const altModel = { instanceId: ProviderInstanceId.make("codex_alt"), model: "gpt-5.5" };
const claudeModel = { instanceId: ProviderInstanceId.make("claude"), model: "claude-sonnet-4-6" };

/** What every client shows for the thread's queue while nothing runs in it. */
const holdShows = (
  threadId: ThreadId,
  expected: {
    readonly cause: QueueHoldCause | null;
    readonly messageCount: number;
    readonly step: QueueReleaseStep["kind"];
  },
  facts: Omit<QueueHoldFacts, "now"> = {},
): Step =>
  Story.projection(threadId, (p) => {
    const hold = describeQueueHold(p, { now: DateTime.nowUnsafe(), ...facts });
    assert.deepEqual(
      hold && { cause: hold.cause, messageCount: hold.messageCount, step: hold.step.kind },
      expected,
    );
  });

/** A question whose turn cannot go on without the answer, and that can still be answered later. */
const blockingQuestion = (threadId: ThreadId): ProviderEventBuilder => {
  const request = Provider.userInputRequest(threadId, { id: "kept", responseMode: "message" });
  const questions = [{ id: "q", header: "Clean up", question: "Delete these?", options: [] }];
  return {
    ...request,
    build: (turn, ctx) =>
      Effect.map(request.build(turn, ctx), (built) => ({
        ...built,
        events: built.events.map((event) => {
          if (event.type === "runtime_request.updated") {
            const responseCapability = {
              type: "live" as const,
              providerSessionId: turn.providerSessionId,
            };
            return { ...event, runtimeRequest: { ...event.runtimeRequest, responseCapability } };
          }
          return event.type === "turn_item.updated" && event.turnItem.type === "user_input_request"
            ? { ...event, turnItem: { ...event.turnItem, questions } }
            : event;
        }),
      })),
  };
};

describe("Spec: Queue and Holds", () => {
  it.effect.each(["provider_error", "usage_limit"] as const)(
    "holds a queued message after a %s failure until resumed or reset passes",
    (failureClass) => {
      const story = Story.make({
        name: `queue-hold-${failureClass}`,
        providers: { codex: { supportsResumeTurn: true } },
      });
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
              holdShows(t1, { cause: "provider_failed", messageCount: 1, step: "resume" }),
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
              holdShows(t1, { cause: null, messageCount: 1, step: "continue_limited_run" }),

              // Continuing the thread is the way out, and the queue then goes on by itself.
              Story.when(Thread.continue(t1)),
              Story.call(Provider.resumeTurn, { threadId: t1 }),
              Story.succeed(Provider.resumeTurn),
              Story.emit(Provider.turnRunning(t1)),
              Story.emit(Provider.turnCompleted(t1)),
              Story.turnStarts(t1, "queued"),
              Story.emit(Provider.turnCompleted(t1)),
              Story.projection(t1, (p) => {
                assert.isTrue(p.runs.slice(1).every((run) => run.status === "completed"));
              }),
            ]),
      );
    },
  );

  it.effect.each(["a resume", "a new message"] as const)(
    "runs what Stop held in order after %s",
    (release) => {
      const story = Story.make({ name: "queue-stop-release" });
      const t1 = Thread.ref("stop-release");
      return story(
        Story.runningTurn(t1, "active"),
        Story.when(Thread.queue(t1, "first"), Thread.queue(t1, "second")),
        Story.when(Thread.stop(t1)),
        Story.turnInterrupts(t1),
        Story.runs(t1, ["interrupted", "queued:held", "queued:held"]),
        holdShows(t1, { cause: "stopped", messageCount: 2, step: "resume" }),
        ...(release === "a resume"
          ? [Story.when(Thread.resumeQueue(t1))]
          : [
              // The same command that a stock client sends.
              Story.when(Thread.send(t1, "carry on")),
              Story.turnStarts(t1, "carry on"),
              Story.emit(Provider.turnCompleted(t1)),
            ]),
        Story.turnStarts(t1, "first"),
        Story.emit(Provider.turnCompleted(t1)),
        Story.turnStarts(t1, "second"),
        Story.emit(Provider.turnCompleted(t1)),
      );
    },
  );

  it.effect("puts back a message whose start a restart cut, ahead of the next one", () => {
    const story = Story.make({
      name: "queue-restart-starting",
      continueThreadsAfterServerUpdate: true,
    });
    const t1 = Thread.ref("restart-starting");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.queue(t1, "first"), Thread.queue(t1, "second")),
      Story.emit(Provider.turnCompleted(t1)),
      Story.call(Provider.startTurn, { threadId: t1, text: "first" }),
      Story.reconcile("startup", { abortInFlightCalls: true }),
      Story.runs(t1, ["completed", "queued:held", "queued:held"]),
      holdShows(t1, { cause: "restart", messageCount: 2, step: "resume" }),

      Story.when(Thread.resumeQueue(t1)),
      Story.turnStarts(t1, "first"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "second"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed", "completed", "completed"]),
    );
  });

  it.effect("holds a message for a disabled provider until it names one that is on", () => {
    const story = Story.make({
      name: "queue-provider-disabled",
      defaultModel: codexModel,
      providers: { codex: { driver: "codex" }, codex_alt: { driver: "codex", enabled: false } },
    });
    const t1 = Thread.ref("provider-disabled");
    const facts = { isProviderDisabled: (id: ProviderInstanceId) => id === altModel.instanceId };
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.queue(t1, "elsewhere", { modelSelection: altModel })),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed", "queued:held"]),
      holdShows(
        t1,
        { cause: "provider_disabled", messageCount: 1, step: "enable_provider" },
        facts,
      ),

      Story.when(Thread.editQueued(t1, 0, { text: "here", modelSelection: codexModel })),
      holdShows(t1, { cause: "provider_disabled", messageCount: 1, step: "resume" }, facts),
      Story.when(Thread.resumeQueue(t1)),
      Story.turnStarts(t1, "here"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed", "completed"]),
    );
  });

  it.effect.each([
    { target: "the busy account's model", modelSelection: codexModel },
    {
      target: "another model of the busy account",
      modelSelection: { ...codexModel, model: "gpt-5.5" },
    },
    { target: "a provider with its own history", modelSelection: claudeModel },
  ])(
    "holds a message that restarts a busy session until it is for $target",
    ({ modelSelection }) => {
      // Two accounts over one native history: the other one resumes the busy session's thread.
      const account = {
        driver: "codex",
        continuationKey: "codex:home:/shared",
        capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
        hasPendingBackgroundWork: () => Effect.succeed(true),
      } as const;
      const story = Story.make({
        name: "queue-background-work",
        defaultModel: codexModel,
        providers: { codex: account, codex_alt: account, claude: { driver: "claudeAgent" } },
      });
      const t1 = Thread.ref("background-work");
      const codexAccounts: ReadonlyArray<string> = [codexModel.instanceId, altModel.instanceId];
      const facts = {
        hasBackgroundWork: () => true,
        sharesNativeThread: (from: ProviderInstanceId, to: ProviderInstanceId) =>
          codexAccounts.includes(from) && codexAccounts.includes(to),
      };
      return story(
        Story.runningTurn(t1, "active"),
        Story.when(Thread.queue(t1, "other account", { modelSelection: altModel })),
        Story.emit(Provider.turnCompleted(t1)),
        Story.runs(t1, ["completed", "queued:held"]),
        holdShows(
          t1,
          { cause: "background_work", messageCount: 1, step: "end_background_work" },
          facts,
        ),

        // The work still runs, but it does not have to end for this message.
        Story.when(Thread.editQueued(t1, 0, { text: "elsewhere", modelSelection })),
        holdShows(t1, { cause: "background_work", messageCount: 1, step: "resume" }, facts),
        Story.when(Thread.resumeQueue(t1)),
        Story.turnStarts(t1, /elsewhere/),
        Story.emit(Provider.turnCompleted(t1)),
        Story.runs(t1, ["completed", "completed"]),
      );
    },
  );

  describe("a session that still works beside a newer idle one on the same account", () => {
    const twoSessions = (
      name: string,
      work = { running: true },
      config: Partial<StoryProviderConfig> = {},
    ) => {
      const sessions: Array<string> = [];
      const account = {
        driver: "codex",
        continuationKey: "codex:home:/shared",
        capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
        // The first session opened on the account is the busy one.
        hasPendingBackgroundWork: (id: string) => {
          sessions.push(id);
          return Effect.sync(() => work.running && sessions[0] === id);
        },
        ...config,
      } as const;
      return Story.make({
        name,
        defaultModel: codexModel,
        providers: {
          codex: account,
          codex_alt: account,
          claude: { driver: "claudeAgent", capabilities: account.capabilities },
        },
      });
    };

    /** The provider threads of the thread's runs, in order, for calls that a later step expects. */
    const providerThreads = (t: ThreadId) => {
      let ids: ReadonlyArray<ProviderThreadId | null> = [];
      return {
        read: Story.projection(t, ({ runs }) => {
          ids = runs.map((run) => run.providerThreadId);
          assert.lengthOf(new Set(ids), ids.length);
        }),
        // The story builds its steps before any id exists.
        interruptOf: (index: number) =>
          Story.call(Provider.interruptTurn, {
            threadId: t,
            get providerThreadId() {
              return ids[index] ?? /(?!)/;
            },
          }),
      };
    };
    /** A switch is refused until Stop has reached the first run's session, then the message runs. */
    const stopsTheWork = (
      t: ThreadId,
      work: { running: boolean },
      opensSession: ReadonlyArray<Step> = [],
    ) => {
      const threads = providerThreads(t);
      return [
        threads.read,
        Story.when(Thread.switchProvider(t, altModel)),
        Story.rejected("OrchestratorDispatchError", /background agents or commands/),
        Story.when(Thread.stop(t)),
        threads.interruptOf(0),
        Story.projection(t, ({ providerTurns, turnItems }) => {
          // Without this turn, an agent that stops the thread is told that nothing was running.
          assert.deepEqual(
            turnItems.flatMap((item) =>
              item.type === "run_interrupt_request" && item.providerTurnId !== null
                ? [item.providerTurnId]
                : [],
            ),
            providerTurns.map(({ id }) => id),
          );
          work.running = false;
        }),
        Story.succeed(Provider.interruptTurn),
        Story.when(Thread.switchProvider(t, altModel)),
        Story.when(Thread.send(t, "after")),
        ...opensSession,
        ...Story.turnStarts(t, /after/),
      ];
    };

    it.effect("holds a message that leaves the account after a scheduled fresh run", () => {
      const story = twoSessions("queue-busy-behind-schedule");
      const t1 = Thread.ref("busy-behind-schedule");
      return story(
        Story.runningTurn(t1, "active"),
        Story.when(
          Thread.queue(t1, "daily check", {
            freshContext: true,
            scheduledTaskId: ScheduledTaskId.make("task:daily"),
          }),
        ),
        Story.when(Thread.queue(t1, "other account", { modelSelection: altModel })),
        Story.advance("1 second"),
        Story.emit(Provider.turnCompleted(t1)),
        Story.turnStarts(t1, /daily check/),
        Story.emit(Provider.turnCompleted(t1)),
        Story.runs(t1, ["completed", "completed", "queued:held"]),
      );
    });

    it.effect(
      "starts a message that leaves the account once a fresh run took the conversation from the work",
      () => {
        const story = twoSessions("queue-busy-behind-fresh");
        const t1 = Thread.ref("busy-behind-fresh");
        return story(
          Story.runningTurn(t1, "active"),
          Story.when(Thread.queue(t1, "own history", { modelSelection: claudeModel })),
          Story.when(
            Thread.queue(t1, "start over", { freshContext: true, modelSelection: codexModel }),
          ),
          Story.when(Thread.queue(t1, "other account", { modelSelection: altModel })),
          Story.advance("1 second"),
          Story.emit(Provider.turnCompleted(t1)),
          Story.turnStarts(t1, /own history/),
          Story.advance("1 second"),
          Story.emit(Provider.turnCompleted(t1)),
          Story.turnStarts(t1, /start over/),
          Story.emit(Provider.turnCompleted(t1)),
          Story.turnStarts(t1, /other account/),
          Story.runs(t1, ["completed", "completed", "completed", "running"]),
        );
      },
    );

    it.effect("starts a message after a fresh run that ends only the schedule's session", () => {
      const story = twoSessions("queue-busy-behind-two-fresh");
      const t1 = Thread.ref("busy-behind-two-fresh");
      return story(
        Story.runningTurn(t1, "active"),
        Story.when(
          Thread.queue(t1, "daily check", {
            freshContext: true,
            scheduledTaskId: ScheduledTaskId.make("task:daily"),
          }),
        ),
        Story.when(Thread.queue(t1, "start over", { freshContext: true })),
        Story.when(Thread.queue(t1, "other account", { modelSelection: altModel })),
        Story.advance("1 second"),
        Story.emit(Provider.turnCompleted(t1)),
        Story.turnStarts(t1, /daily check/),
        Story.advance("1 second"),
        Story.emit(Provider.turnCompleted(t1)),
        Story.turnStarts(t1, /start over/),
        Story.emit(Provider.turnCompleted(t1)),
        Story.turnStarts(t1, /other account/),
        Story.runs(t1, ["completed", "completed", "completed", "running"]),
      );
    });

    it.effect("refuses to leave the account until Stop has ended the older session's work", () => {
      const work = { running: true };
      const story = twoSessions("queue-busy-behind-stop", work);
      const t1 = Thread.ref("busy-behind-stop");
      const threads = providerThreads(t1);
      const tasks = (p: OrchestrationV2ThreadShell) =>
        (p.pendingBackgroundTasks ?? []).map(({ taskId }) => taskId);
      return story(
        Story.runningTurn(t1, "active"),
        Story.emit(Provider.backgroundTasks(t1, [{ taskId: "wakeup", kind: "command" }])),
        Story.advance("1 second"),
        Story.emit(Provider.turnCompleted(t1)),
        Story.when(
          Thread.send(t1, "daily check", {
            freshContext: true,
            scheduledTaskId: ScheduledTaskId.make("task:daily"),
          }),
        ),
        Story.turnStarts(t1, /daily check/),
        Story.emit(Provider.turnCompleted(t1)),
        Story.when(Thread.switchProvider(t1, altModel)),
        Story.rejected("OrchestratorDispatchError", /background agents or commands/),
        Story.when(Thread.send(t1, "other account", { modelSelection: altModel })),
        Story.rejected("OrchestratorDispatchError", /background agents or commands/),
        Story.shell(t1, (shell) => assert.deepEqual(tasks(shell), ["wakeup"])),

        threads.read,
        Story.when(Thread.stop(t1)),
        // The schedule's own session first, then the one that still works.
        threads.interruptOf(1),
        Story.succeed(Provider.interruptTurn),
        threads.interruptOf(0),
        Story.projection(t1, () => {
          work.running = false;
        }),
        Story.succeed(Provider.interruptTurn),
        Story.when(Thread.switchProvider(t1, altModel)),
        Story.when(Thread.send(t1, "other account")),
        Story.turnStarts(t1, /other account/),
        Story.runs(t1, ["completed", "completed", "running"]),
      );
    });

    // Stop acts on the latest run, and neither of these ever got a provider turn.
    it.effect("stops the work after a queued message for another account was removed", () => {
      const work = { running: true };
      const story = twoSessions("queue-busy-behind-removed", work);
      const t1 = Thread.ref("busy-behind-removed");
      return story(
        Story.runningTurn(t1, "active"),
        Story.when(Thread.queue(t1, "other account", { modelSelection: altModel })),
        Story.advance("1 second"),
        Story.emit(Provider.turnCompleted(t1)),
        Story.runs(t1, ["completed", "queued:held"]),
        Story.when(Thread.cancelQueued(t1)),
        Story.runs(t1, ["completed", "cancelled:held"]),

        ...stopsTheWork(t1, work),
        Story.runs(t1, ["completed", "cancelled:held", "running"]),
      );
    });

    it.effect.each([
      { account: "another account", modelSelection: altModel },
      { account: "the same account", modelSelection: codexModel },
    ])(
      "keeps an agent's message held after Stop when a queued message for $account was removed",
      ({ account, modelSelection }) => {
        const work = { running: true };
        const name = `stop-holds-${account.replaceAll(" ", "-")}`;
        const story = twoSessions(name, work);
        const t1 = Thread.ref(name);
        const child = Thread.ref(`${name}-child`);
        return story(
          Story.runningTurn(t1, "active"),
          Story.when(Thread.delegate(t1, "review diff", { as: child, completionWake: "always" })),
          Story.turnStarts(child, /review diff/),
          Story.when(
            Thread.queue(t1, "agent report", {
              createdBy: "agent",
              creationSource: "mcp",
              modelSelection: altModel,
            }),
            Thread.queue(t1, "never mind", { modelSelection }),
          ),
          Story.advance("1 second"),
          Story.emit(Provider.turnCompleted(t1)),
          // On the busy account the message could start at once, so only the hold keeps it back.
          Story.when(
            Thread.editQueued(t1, 0, { text: "agent report", modelSelection: codexModel }),
          ),
          Story.when(Thread.cancelQueued(t1, 1)),
          Story.when(Thread.stop(t1)),
          Story.call(Provider.interruptTurn, { threadId: t1 }),
          Story.projection(t1, () => {
            work.running = false;
          }),
          Story.succeed(Provider.interruptTurn),
          ...Story.turnInterrupts(child),
          Story.runs(t1, ["completed", "queued:held", "cancelled:held"]),
          Story.projection(t1, ({ runs }) => {
            assert.equal(runs[1]?.queueHoldCause, "stopped");
          }),
        );
      },
    );

    it.effect("stops the work after a scheduled fresh run failed to open its session", () => {
      const work = { running: true };
      const story = twoSessions("queue-busy-behind-failed-open", work, { scriptOpenSession: true });
      const t1 = Thread.ref("busy-behind-failed-open");
      const failsToOpen = [
        Story.call(Provider.openSession, { threadId: t1 }),
        Story.fail(Provider.openSession, Provider.openSessionError("no session")),
      ];
      return story(
        Story.when(Thread.create(t1)),
        Story.when(Thread.send(t1, "active")),
        Story.call(Provider.openSession, { threadId: t1 }),
        Story.succeed(Provider.openSession),
        Story.turnStarts(t1, "active"),
        Story.advance("1 second"),
        Story.emit(Provider.turnCompleted(t1)),
        Story.when(
          Thread.send(t1, "daily check", {
            freshContext: true,
            scheduledTaskId: ScheduledTaskId.make("task:daily"),
          }),
        ),
        ...failsToOpen,
        ...(["100 millis", "200 millis", "400 millis", "800 millis"] as const).flatMap((delay) => [
          Story.advance(delay),
          ...failsToOpen,
        ]),
        Story.runs(t1, ["completed", "failed"]),

        ...stopsTheWork(t1, work, [
          Story.call(Provider.openSession, { threadId: t1 }),
          Story.succeed(Provider.openSession),
        ]),
        Story.runs(t1, ["completed", "failed", "running"]),
      );
    });

    it.effect(
      "stops work that only the shared session's probe reports, and no other thread's",
      () => {
        const working = new Set<string>();
        const story = Story.make({
          name: "stop-probed-work",
          providers: {
            codex: {
              driver: "codex",
              hasPendingBackgroundWorkForThread: ({ appThreadId }) =>
                Effect.sync(() => appThreadId !== null && working.has(appThreadId)),
            },
          },
        });
        const t1 = Thread.ref("probed-one");
        const t2 = Thread.ref("probed-two");
        return story(
          ...[t1, t2].flatMap((thread) => [
            Story.runningTurn(thread, "active"),
            Story.emit(Provider.turnCompleted(thread)),
            Story.projection(thread, () => {
              working.add(thread);
            }),
          ]),
          Story.projection(t1, (one) => {
            assert.lengthOf(one.providerSessions, 1);
          }),
          Story.when(Thread.stop(t1)),
          // An interrupt of the other thread would be left pending and fail the story.
          Story.call(Provider.interruptTurn, { threadId: t1 }),
          Story.succeed(Provider.interruptTurn),
          Story.runs(t2, ["completed"]),
        );
      },
    );
  });

  it.effect("holds a message sent after a restart cut the worktree setup until Retry", () => {
    const story = Story.make({
      name: "queue-worktree-missing",
      continueThreadsAfterServerUpdate: false,
    });
    const t1 = Thread.ref("worktree-missing");
    return story(
      Story.when(Thread.create(t1, { worktreeMessage: "set up" })),
      Story.runs(t1, ["preparing"]),
      Story.reconcile("startup"),
      Story.runs(t1, ["interrupted"]),
      Story.when(Thread.send(t1, "next")),
      Story.runs(t1, ["interrupted", "queued:held"]),
      holdShows(t1, { cause: "worktree_missing", messageCount: 1, step: "retry_worktree" }),

      Story.when(Thread.resumeQueue(t1)),
      Story.rejected("OrchestratorDispatchError", /Retry worktree setup/),
      Story.runs(t1, ["interrupted", "queued:held"]),
      Story.when(Thread.retryPreparation(t1)),
      Story.runs(t1, ["preparing", "queued"]),
    );
  });

  it.effect("holds a steer that nobody knows the provider read before a restart", () => {
    const story = Story.make({
      name: "queue-steer-unconfirmed",
      continueThreadsAfterServerUpdate: false,
    });
    const t1 = Thread.ref("steer-unconfirmed");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.steer(t1, "and this")),
      Story.call(Provider.steerTurn, { threadId: t1, text: "and this" }),
      Story.succeed(Provider.steerTurn),
      Story.reconcile("startup"),
      Story.runs(t1, ["cancelled"]),
      Story.when(Thread.steerFollowUp(t1)),
      Story.runs(t1, ["cancelled", "queued:held"]),
      holdShows(t1, { cause: "steer_unconfirmed", messageCount: 1, step: "resume" }),

      Story.when(Thread.resumeQueue(t1)),
      Story.turnStarts(t1, /and this$/),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["cancelled", "completed"]),
    );
  });

  describe("a message queued behind a turn that a restart cut", () => {
    const makeStory = (continues: boolean) =>
      Story.make({
        name: `queue-cut-turn-${continues}`,
        continueThreadsAfterServerUpdate: continues,
      });
    const held = (t: ThreadId) =>
      holdShows(t, { cause: "restart", messageCount: 1, step: "resume" });

    it.effect("stays held once the turn was continued and completed", () => {
      const t1 = Thread.ref("cut-continued");
      return makeStory(true)(
        Story.runningTurn(t1, "active"),
        Story.when(Thread.queue(t1, "follow-up")),
        Story.reconcile("startup"),
        Story.turnStarts(t1),
        Story.emit(Provider.turnCompleted(t1)),
        Story.runs(t1, ["cancelled", "queued:held", "completed"]),
        held(t1),
      );
    });

    it.effect("stays held where continuing is off", () => {
      const t1 = Thread.ref("cut-off");
      return makeStory(false)(
        Story.runningTurn(t1, "active"),
        Story.when(Thread.queue(t1, "follow-up")),
        Story.reconcile("startup"),
        Story.runs(t1, ["cancelled", "queued:held"]),
        held(t1),
      );
    });

    it.effect("stays held once the turn was lost too often", () => {
      const t1 = Thread.ref("cut-limit");
      const lostAgain = [
        Story.advance("8 minutes"),
        Story.reconcile("startup"),
        ...Story.turnStarts(t1),
      ];
      return makeStory(true)(
        Story.runningTurn(t1, "active"),
        Story.when(Thread.queue(t1, "follow-up")),
        ...lostAgain,
        ...lostAgain,
        ...lostAgain,
        Story.advance("8 minutes"),
        Story.reconcile("startup"),
        Story.runs(t1, ["cancelled", "queued:held", "cancelled", "cancelled", "cancelled"]),
        held(t1),
      );
    });

    it.effect.each(["answered", "dismissed"] as const)(
      "stays held once the question the turn waited for is %s",
      (outcome) => {
        const t1 = Thread.ref(`cut-question-${outcome}`);
        return makeStory(true)(
          Story.runningTurn(t1, "ask me"),
          Story.emit(blockingQuestion(t1)),
          Story.when(Thread.queue(t1, "follow-up")),
          Story.reconcile("startup"),
          Story.runs(t1, ["cancelled", "queued:held"]),
          held(t1),
          ...(outcome === "answered"
            ? [
                Story.when(Thread.respond(t1, "kept", { answers: { q: "Yes" } })),
                Story.turnStarts(t1),
                Story.emit(Provider.turnCompleted(t1)),
                Story.runs(t1, ["cancelled", "queued:held", "completed"]),
              ]
            : [
                Story.when(Thread.dismiss(t1, "kept")),
                Story.runs(t1, ["cancelled", "queued:held"]),
              ]),
          held(t1),
        );
      },
    );
  });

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

      it.effect("the message waits for the reset of a limit that refused the start", () => {
        const t1 = Thread.ref("compaction-start-limited");
        return story(
          ...sent(t1),
          Story.when(Thread.queue(t1, "go on")),
          Story.fail(
            Provider.compactThread,
            Provider.startError("limit reached", {
              usageLimit: { resetAt: "2099-01-01T00:00:00.000Z" },
            }),
          ),
          Story.resumeQueuedRuns(),
          Story.runs(t1, ["completed", "failed", "queued"]),
          Story.projection(t1, (p) => {
            const error = p.turnItems.find((item) => item.type === "error");
            assert.equal(error?.type === "error" ? error.failure.class : undefined, "usage_limit");
          }),
        );
      });

      const refusing = Story.make({
        name: `refused-idle-compaction-${on ? "on" : "off"}`,
        continueThreadsAfterServerUpdate: on,
        providers: { codex: { refusesCompactionEarly: true } },
      });

      it.effect("a refused start that is interrupted leaves its run to the lost provider", () => {
        const t1 = Thread.ref("compaction-refused-then-interrupted");
        return refusing(
          ...sent(t1),
          Story.emit(Provider.streamFailed(t1, { cause: "provider process exited" })),
          Story.runs(t1, ["completed", "running"]),
          Story.interruptCalls(),
          Story.runs(t1, ["completed", "completed"]),
          Story.projection(t1, (p) => {
            const error = p.turnItems.find((item) => item.type === "error");
            assert.equal(error?.type === "error" ? error.failure.class : undefined, "unknown");
          }),
        );
      });

      it.effect("a limit that refused the start counts, though the provider dies after it", () => {
        const t1 = Thread.ref("compaction-refused-then-lost");
        return refusing(
          ...sent(t1),
          Story.when(Thread.queue(t1, "go on")),
          Story.emit(Provider.streamFailed(t1, { cause: "provider process exited" })),
          Story.runs(t1, ["completed", "running", "queued"]),
          Story.fail(
            Provider.compactThread,
            Provider.startError("limit reached", {
              usageLimit: { resetAt: "2099-01-01T00:00:00.000Z" },
            }),
          ),
          // The provider's own end is the thread's latest error, so a person releases the message.
          Story.runs(t1, ["completed", "failed", "queued:held"]),
          Story.projection(t1, (p) => {
            const error = p.turnItems.find((item) => item.type === "error");
            assert.equal(error?.type === "error" ? error.failure.class : undefined, "usage_limit");
          }),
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

  it.effect(
    "a refused continuation releases its agent message over a compaction cut before",
    () => {
      const story = Story.make({
        name: "idle-compaction-refused-continuation",
        continueThreadsAfterServerUpdate: true,
        providers: { claudeAgent: { driver: "claudeAgent", backgroundTasksEndWithProcess: true } },
      });
      const t1 = Thread.ref("compaction-refused-continuation");
      const cutAgain = [
        Story.advance("1 second"),
        Story.reconcile("startup", { abortInFlightCalls: true }),
      ];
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

        // The first restart ends the compaction as done and continues the lost work.
        Story.reconcile("startup", { abortInFlightCalls: true }),
        Story.call(Provider.startTurn, { threadId: t1, text: /b8sleep180/ }),
        Story.when(Thread.queue(t1, "report back", { createdBy: "agent", creationSource: "mcp" })),

        // Each later one cuts the continuation before it starts, until too many were lost.
        ...cutAgain,
        Story.call(Provider.startTurn, { threadId: t1, text: /b8sleep180/ }),
        ...cutAgain,
        Story.call(Provider.startTurn, { threadId: t1, text: /b8sleep180/ }),
        ...cutAgain,
        Story.turnStarts(t1, /report back/),
        Story.emit(Provider.turnCompleted(t1)),
      );
    },
  );

  it.effect("a self-sent compaction that a restart cut releases no message held before it", () => {
    const story = Story.make({ name: "queue-held-before-cut-compaction" });
    const t1 = Thread.ref("held-before-cut-compaction");
    const agent = { createdBy: "agent", creationSource: "server" } as const;
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.queue(t1, "agent-issue", agent)),
      Story.emit(Provider.turnFailed(t1, { message: "transient 502" })),
      Story.when(Thread.send(t1, "/compact", { ...agent, idleCompaction: "onReturn" })),
      Story.call(Provider.compactThread, { threadId: t1, text: "/compact" }),
      Story.succeed(Provider.compactThread),
      Story.emit(Provider.turnRunning(t1)),
      Story.reconcile("startup"),
      Story.resumeQueuedRuns(),
      Story.runs(t1, ["failed", "queued:held", "completed"]),
    );
  });

  it.effect("a self-sent compaction that failed releases no message held before it", () => {
    const story = Story.make({ name: "queue-held-before-idle-compaction" });
    const t1 = Thread.ref("held-before-compaction");
    const agent = { createdBy: "agent", creationSource: "server" } as const;
    const compact = [
      Story.when(Thread.send(t1, "/compact", { ...agent, idleCompaction: "onReturn" })),
      Story.call(Provider.compactThread, { threadId: t1, text: "/compact" }),
    ];
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.queue(t1, "agent-issue", agent)),
      Story.emit(Provider.turnFailed(t1, { message: "transient 502" })),
      Story.runs(t1, ["failed", "queued:held"]),

      ...compact,
      Story.fail(Provider.compactThread, Provider.startError("session busy")),
      Story.runs(t1, ["failed", "queued:held", "completed"]),

      ...compact,
      Story.succeed(Provider.compactThread),
      Story.emit(Provider.turnRunning(t1)),
      Story.emit(Provider.turnFailed(t1, { message: "network", runEndsAs: "completed" })),
      Story.runs(t1, ["failed", "queued:held", "completed", "completed"]),

      // One that worked shows that the provider does again.
      ...compact,
      Story.succeed(Provider.compactThread),
      Story.emit(Provider.turnRunning(t1)),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "agent-issue"),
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

  const usageLimitReached = {
    message: "Usage limit reached",
    class: "usage_limit",
    code: "usage_limit",
    resetInMs: 60 * 60_000,
  } as const;

  it.effect.each(["after", "before"] as const)(
    "holds the queue behind a rewound usage-limited turn for an edit sent %s the rewind ends",
    (sent) => {
      const story = Story.make({ name: `queue-limit-rewind-${sent}` });
      const t1 = Thread.ref(`limit-rewind-${sent}`);
      const sendEdit = Story.when(Thread.send(t1, "edited prompt"));
      return story(
        Story.runningTurn(t1, "limited"),
        Story.when(Thread.queue(t1, "follow-up")),
        Story.emit(Provider.turnFailed(t1, usageLimitReached)),
        Story.when(Thread.rollback(t1, 0, { restoreFiles: false })),
        Story.call(Provider.rollbackThread, { threadId: t1 }),
        ...(sent === "before"
          ? [sendEdit, Story.succeed(Provider.rollbackThread)]
          : [
              Story.succeed(Provider.rollbackThread),
              Story.advance("61 minutes"),
              Story.resumeQueuedRuns(),
              Story.runs(t1, ["rolled_back", "queued:held"]),
              sendEdit,
            ]),
        Story.turnStarts(t1, "edited prompt"),
        Story.emit(Provider.turnCompleted(t1)),
        Story.turnStarts(t1, "follow-up"),
        Story.emit(Provider.turnCompleted(t1)),
      );
    },
  );

  it.effect("drains a prompt sent after Send now while a usage-limited turn rewinds", () => {
    const story = Story.make({
      name: "queue-limit-rewind-send-now",
      defaultModel: codexModel,
      providers: { codex: { driver: "codex" }, claude: { driver: "claudeAgent" } },
    });
    const { codex, claude } = story.providers;
    const t1 = Thread.ref("limit-rewind-send-now");
    return story(
      Story.runningTurn(t1, "limited"),
      Story.when(Thread.queue(t1, "plain follow-up")),
      Story.when(Thread.queue(t1, "claude follow-up", { modelSelection: claudeModel })),
      Story.emit(Provider.turnFailed(t1, usageLimitReached)),
      Story.when(Thread.rollback(t1, 0, { restoreFiles: false })),
      Story.call(codex.rollbackThread, { threadId: t1 }),
      Story.when(Thread.startQueued(t1, 1)),
      Story.when(Thread.send(t1, "fresh prompt")),
      Story.succeed(codex.rollbackThread),
      Story.call(codex.unloadThread, { threadId: t1 }),
      Story.succeed(codex.unloadThread),
      Story.turnStarts(t1, "claude follow-up", { provider: claude }),
      Story.emit(Provider.turnCompleted(t1)),
      // Neither waits for a second send or Resume. A message that named no model follows the thread.
      Story.turnStarts(t1, "plain follow-up", { provider: claude }),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "fresh prompt", { provider: claude }),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });

  it.effect.each([
    { outcome: "sends the queued message after the limit", name: "once" },
    { outcome: "sends the queued message after the limit, asked twice,", name: "twice" },
    { outcome: "keeps a later Stop's hold", name: "stopped" },
  ] as const)("$outcome when the rewind fails", ({ name }) => {
    const stopped = name === "stopped";
    const story = Story.make({
      name: `queue-limit-rewind-fails-${name}`,
      expectedFailedEffects: ["provider-thread.rollback"],
    });
    const t1 = Thread.ref(`limit-rewind-fails-${name}`);
    const failedAttempt = [
      Story.call(Provider.rollbackThread, { threadId: t1 }),
      Story.fail(Provider.rollbackThread, Provider.rollbackError("rewind failed")),
      Story.advance("5 minutes"),
    ];
    return story(
      Story.runningTurn(t1, "limited"),
      Story.when(Thread.queue(t1, "follow-up")),
      Story.emit(Provider.turnFailed(t1, usageLimitReached)),
      Story.when(Thread.rollback(t1, 0, { restoreFiles: false })),
      Story.runs(t1, ["failed", "queued:held"]),
      ...(stopped ? [Story.when(Thread.stop(t1))] : []),
      ...(name === "twice" ? [Story.when(Thread.rollback(t1, 0, { restoreFiles: false }))] : []),
      // The effect worker gives up after five attempts, for each request.
      ...Array.from({ length: name === "twice" ? 10 : 5 }, () => failedAttempt).flat(),
      Story.runs(t1, ["failed", stopped ? "queued:held" : "queued"]),
      Story.advance("61 minutes"),
      // The automatic continuation is an agent's message, which releases no hold on a user's.
      Story.when(Thread.send(t1, "continue", { createdBy: "agent", creationSource: "server" })),
      Story.turnStarts(t1, "continue"),
      Story.emit(Provider.turnCompleted(t1)),
      ...(stopped
        ? [Story.runs(t1, ["failed", "queued:held", "completed"])]
        : [Story.turnStarts(t1, "follow-up"), Story.emit(Provider.turnCompleted(t1))]),
    );
  });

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

  it.effect("Send now releases a held message when it skips an agent's compaction", () => {
    const story = Story.make({ name: "send-now-held-over-compaction" });
    const t1 = Thread.ref("held-over-compaction");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.queue(t1, "follow-up")),
      Story.emit(Provider.turnFailed(t1, { message: "HTTP 502" })),
      Story.runs(t1, ["failed", "queued:held"]),

      Story.when(Thread.send(t1, "/compact", { createdBy: "agent", creationSource: "mcp" })),
      Story.call(Provider.compactThread, { threadId: t1 }),
      Story.succeed(Provider.compactThread),
      Story.emit(Provider.turnRunning(t1)),

      Story.when(Thread.promoteQueued(t1, 0)),
      Story.call(Provider.interruptTurn, { threadId: t1 }),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnInterrupted(t1)),
      Story.turnStarts(t1, "follow-up"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["failed", "interrupted", "completed"]),
    );
  });

  it.effect("Send now releases a held command to run after an agent's turn", () => {
    const story = Story.make({ name: "send-now-held-command" });
    const t1 = Thread.ref("held-command");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.queue(t1, "/compact"), Thread.queue(t1, "still held")),
      Story.emit(Provider.turnFailed(t1, { message: "HTTP 502" })),
      Story.runs(t1, ["failed", "queued:held", "queued:held"]),

      Story.when(Thread.send(t1, "agent work", { createdBy: "agent", creationSource: "mcp" })),
      Story.turnStarts(t1, /agent work/),
      Story.when(Thread.promoteQueued(t1, 0)),
      Story.runs(t1, ["failed", "queued", "queued:held", "running"]),
      Story.emit(Provider.turnCompleted(t1)),
      Story.call(Provider.compactThread, { threadId: t1 }),
      Story.succeed(Provider.compactThread),
      Story.emit(Provider.turnRunning(t1)),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["failed", "queued:held", "completed", "completed"]),
    );
  });

  it.effect.each(["disabled", "limited"] as const)(
    "Send now keeps a %s provider's command held, so other held work still runs",
    (reason) => {
      const story = Story.make({
        name: `send-now-held-${reason}`,
        defaultModel: codexModel,
        providers: {
          codex: { driver: "codex" },
          codex_alt: { driver: "codex", enabled: reason !== "disabled" },
        },
      });
      const { codex, codex_alt: alt } = story.providers;
      const t1 = Thread.ref(`held-${reason}`);
      const earlier = reason === "limited" ? (["failed"] as const) : [];
      return story(
        Story.when(
          Thread.create(t1, { modelSelection: reason === "limited" ? altModel : codexModel }),
        ),
        ...(reason === "limited"
          ? [
              Story.when(Thread.send(t1, "limited")),
              Story.turnStarts(t1, "limited"),
              Story.emit(
                Provider.turnFailed(t1, {
                  message: "Usage limit reached",
                  class: "usage_limit",
                  code: "usage_limit",
                  resetInMs: 60 * 60_000,
                }),
              ),
            ]
          : []),
        Story.when(Thread.send(t1, "active", { modelSelection: codexModel })),
        ...(reason === "limited"
          ? [Story.call(alt.unloadThread, { threadId: t1 }), Story.succeed(alt.unloadThread)]
          : []),
        Story.call(codex.startTurn, { threadId: t1, text: /active/ }),
        Story.succeed(codex.startTurn),
        Story.emit(Provider.turnRunning(t1)),
        Story.when(
          Thread.queue(t1, "agent-issue", {
            createdBy: "agent",
            creationSource: "server",
            modelSelection: codexModel,
          }),
          Thread.queue(t1, "/compact", { modelSelection: altModel }),
        ),
        Story.emit(Provider.turnFailed(t1, { message: "HTTP 502" })),
        Story.runs(t1, [...earlier, "failed", "queued:held", "queued:held"]),

        Story.when(
          Thread.send(t1, "tick", {
            createdBy: "agent",
            creationSource: "server",
            modelSelection: codexModel,
          }),
        ),
        Story.turnStarts(t1, /tick/),
        Story.when(Thread.promoteQueued(t1, 1)),
        Story.rejected(
          "OrchestratorDispatchError",
          reason === "disabled" ? /is disabled for this project/ : /Continue the limited thread/,
        ),
        Story.emit(Provider.turnCompleted(t1)),
        Story.turnStarts(t1, "agent-issue"),
        Story.emit(Provider.turnCompleted(t1)),
        Story.runs(t1, [...earlier, "failed", "queued:held", "completed", "completed"]),
      );
    },
  );

  it.effect("Send now starts only the held message whose target turn just ended", () => {
    const story = Story.make({ name: "send-now-held-after-target-ended" });
    const t1 = Thread.ref("held-after-target-ended");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.queue(t1, "follow-up"), Thread.queue(t1, "still held")),
      Story.emit(Provider.turnFailed(t1, { message: "HTTP 502" })),
      Story.when(Thread.send(t1, "agent work", { createdBy: "agent", creationSource: "mcp" })),
      Story.turnStarts(t1, /agent work/),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["failed", "queued:held", "queued:held", "completed"]),
      Story.when(Thread.promoteQueued(t1, 0)),
      Story.turnStarts(t1, "follow-up"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["failed", "queued:held", "completed", "completed"]),
    );
  });

  it.effect.each(["misses the turn", "is declined", "waits on an ended turn"] as const)(
    "Send now still runs a held message next when its steer %s",
    (outcome) => {
      const story = Story.make({ name: "send-now-held-steer" });
      const t1 = Thread.ref("held-steer");
      return story(
        Story.runningTurn(t1, "active"),
        Story.when(Thread.queue(t1, "follow-up"), Thread.queue(t1, "still held")),
        Story.emit(Provider.turnFailed(t1, { message: "HTTP 502" })),
        Story.runs(t1, ["failed", "queued:held", "queued:held"]),
        Story.when(Thread.send(t1, "agent work", { createdBy: "agent", creationSource: "mcp" })),
        Story.turnStarts(t1, /agent work/),
        ...(outcome === "waits on an ended turn"
          ? [
              Story.emit(Provider.turnCompletedSnapshot(t1)),
              Story.when(Thread.promoteQueued(t1, 0)),
              Story.emit(Provider.turnCompleted(t1)),
            ]
          : [
              Story.when(Thread.promoteQueued(t1, 0)),
              Story.call(Provider.steerTurn, { threadId: t1, text: /follow-up/ }),
              ...(outcome === "is declined"
                ? [
                    Story.fail(Provider.steerTurn, Provider.steerDeclined()),
                    Story.emit(Provider.turnCompleted(t1)),
                  ]
                : [
                    Story.emit(Provider.turnCompleted(t1)),
                    Story.fail(Provider.steerTurn, Provider.steerError("turn already completed")),
                  ]),
            ]),
        Story.turnStarts(t1, /follow-up/),
        Story.emit(Provider.turnCompleted(t1)),
        Story.projection(t1, (p) =>
          assert.deepEqual(
            p.runs.flatMap((run) => (run.status === "queued" ? [run.queueHeld] : [])),
            [true],
          ),
        ),
      );
    },
  );
});
