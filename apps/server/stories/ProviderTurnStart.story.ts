import * as NodeV8 from "node:v8";
import * as NodeVM from "node:vm";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ProviderSessionId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { OrchestrationV2RunLiveness } from "@t3tools/contracts/orchestrationV2";
import {
  makeProviderFailure,
  PROVIDER_RETRY_BUDGET_MS,
} from "@t3tools/provider-core/server/failure";
import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/contracts/settings";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { Quiescence } from "@t3tools/shared/Quiescence";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type { Project } from "@t3tools/contracts/project";
import {
  makeAwakeClock,
  RUN_QUIET_BOUND_MS,
  RUN_START_BOUND_MS,
  unclaimedReason,
} from "../src/orchestration-v2/RunLiveness.ts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

describe("Spec: Provider turn startup", () => {
  const story = Story.make({
    name: "provider-turn-start",
    providers: { codex: { supportsResumeTurn: true } },
  });

  it.effect.each([true, false])(
    "continues the original request with native acceptance = %s",
    (accepted) => {
      const thread = Thread.ref("manual-continuation");
      return story(
        Story.when(Thread.create(thread)),
        Story.when(Thread.send(thread, "Original request")),
        Story.call(Provider.startTurn, { threadId: thread, text: "Original request" }),
        Story.succeed(Provider.startTurn),
        Story.emit(Provider.turnRunning(thread)),
        Story.emit(Provider.turnInterrupted(thread, accepted ? {} : { promptDropped: true })),
        Story.runs(thread, ["interrupted"]),

        Story.when(Thread.continue(thread)),
        accepted
          ? [
              Story.call(Provider.resumeTurn, { threadId: thread }),
              Story.succeed(Provider.resumeTurn),
              Story.emit(Provider.turnRunning(thread)),
            ]
          : Story.turnStarts(thread, /Original request$/),
        Story.runs(thread, ["interrupted", "running"]),
      );
    },
  );

  it.effect("resends a message that failed on a missing workspace once the thread moves", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-turn-start-moved-" });
      const thread = Thread.ref("missing-workspace");
      yield* story(
        Story.when(Thread.create(thread, { worktreePath: `${cwd}/removed` })),
        Story.when(Thread.send(thread, "Original request")),
        Story.runs(thread, ["failed"]),

        Story.when(Thread.updateMetadata(thread, { worktreePath: cwd })),
        Story.when(Thread.continue(thread)),
        Story.call(Provider.startTurn, { threadId: thread, text: /Original request$/, cwd }),
        Story.succeed(Provider.startTurn),
        Story.emit(Provider.turnRunning(thread)),
        Story.runs(thread, ["failed", "running"]),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("gives actionable guidance when native resume needs a new message", () => {
    const thread = Thread.ref("resume-unsupported");
    return Story.make({ name: "resume-unsupported" })(
      Story.runningTurn(thread, "Original request"),
      Story.emit(Provider.turnInterrupted(thread)),
      Story.when(Thread.continue(thread)),
      Story.runs(thread, ["interrupted", "failed"]),
      Story.projection(thread, ({ turnItems }) => {
        const error = turnItems.findLast((item) => item.type === "error");
        assert.equal(
          error?.failure?.message,
          "This provider cannot resume without a new message. Send a message to continue.",
        );
      }),
    );
  });

  it.effect("uses the new steering instruction when a manual continuation is restarted", () => {
    const thread = Thread.ref("steered-continuation");
    return story(
      Story.runningTurn(thread, "Original request"),
      Story.emit(Provider.turnInterrupted(thread)),
      Story.when(Thread.continue(thread)),
      Story.call(Provider.resumeTurn, { threadId: thread }),
      Story.succeed(Provider.resumeTurn),
      Story.emit(Provider.turnRunning(thread)),

      Story.when(Thread.restart(thread, "New steering instruction")),
      Story.turnInterrupts(thread),
      Story.turnStarts(thread, "New steering instruction"),
      Story.projection(thread, ({ attempts }) => {
        assert.equal(attempts.at(-1)?.reason, "steering_restart");
      }),
    );
  });

  it.effect("carries side-chat context past a rejected prompt and delivers it once", () => {
    const parent = Thread.ref("parent");
    const side = Thread.ref("side");
    return story(
      Story.runningTurn(parent, "Investigate the workspace"),
      Story.emit(Provider.assistantMessage(parent, "SIDE_CHAT_FINDING")),
      Story.when(Thread.fork(parent, side, { sideChat: true })),

      Story.when(Thread.send(side, "First question")),
      Story.call(Provider.startTurn, {
        threadId: side,
        text: /SIDE_CHAT_FINDING[\s\S]*First question/,
      }),
      Story.fail(
        Provider.startTurn,
        Provider.startError("Prompt refused", { refusedBeforePrompt: true }),
      ),
      Story.runs(side, ["failed"]),
      Story.projection(side, ({ contextHandoffs }) => {
        assert.lengthOf(contextHandoffs, 1);
        assert.isUndefined(contextHandoffs[0]?.delivery);
      }),

      Story.when(Thread.send(side, "Second question")),
      Story.turnStarts(side, /SIDE_CHAT_FINDING[\s\S]*Second question/),
      Story.emit(Provider.turnCompleted(side)),
      Story.projection(side, ({ contextHandoffs, runs }) => {
        assert.equal(contextHandoffs[0]?.delivery?.status, "inline");
        assert.equal(contextHandoffs[0]?.delivery?.runId, runs[1]?.id);
      }),

      Story.when(Thread.send(side, "Follow-up without copied context")),
      Story.turnStarts(side, "Follow-up without copied context"),
    );
  });

  it.effect.each([true, false])(
    "uses the last kept fork boundary while the parent is busy (native capability = %s)",
    (canForkWhileSourceRunning) => {
      const forkStory = Story.make({
        name: "busy-parent-fork",
        providers: {
          codex: { capabilities: { threads: { canForkWhileSourceRunning } } },
        },
      });
      const parent = Thread.ref("fork-parent");
      const child = Thread.ref("fork-child");
      return forkStory(
        Story.runningTurn(parent, "KEPT_PROMPT"),
        Story.emit(Provider.assistantMessage(parent, "KEPT_HISTORY")),
        Story.emit(Provider.turnCompleted(parent)),
        Story.when(Thread.send(parent, "DISCARDED_PROMPT")),
        Story.turnStarts(parent, "DISCARDED_PROMPT"),
        Story.emit(Provider.assistantMessage(parent, "DISCARDED_HISTORY")),
        Story.emit(Provider.turnCompleted(parent)),
        Story.when(Thread.rollback(parent, 1, { restoreFiles: false })),
        Story.call(Provider.rollbackThread, { threadId: parent }),
        Story.succeed(Provider.rollbackThread),

        Story.when(Thread.fork(parent, child)),
        Story.when(
          Thread.send(child, "Continue from the fork"),
          Thread.send(parent, "CURRENT_PARENT_WORK"),
        ),
        canForkWhileSourceRunning
          ? [
              Story.call(Provider.forkThread, {
                threadId: child,
                sourceTurnOrdinal: 1,
                sourceTurnOrdinals: [1],
              }),
              Story.succeed(Provider.forkThread),
              ...Story.turnStarts(child, "Continue from the fork"),
            ]
          : Story.turnStarts(
              child,
              /^(?![\s\S]*(?:DISCARDED_HISTORY|CURRENT_PARENT_WORK))[\s\S]*KEPT_HISTORY[\s\S]*Continue from the fork$/,
            ),
        Story.turnStarts(parent, "CURRENT_PARENT_WORK"),
        Story.projection(child, ({ contextTransfers, contextHandoffs }) => {
          assert.deepEqual(
            contextHandoffs[0]?.coveredRunOrdinals,
            canForkWhileSourceRunning ? undefined : { from: 1, to: 1 },
          );
          assert.equal(
            contextTransfers[0]?.resolution?.strategy,
            canForkWhileSourceRunning ? "native_fork" : "portable_context",
          );
        }),
      );
    },
  );

  it.effect("retries session-open failures across backoff delays before failing the run", () => {
    const scripted = Story.make({
      name: "provider-turn-start-open-retry",
      providers: { codex: { scriptOpenSession: true } },
    });
    const retryDelays = [100, 200, 400, 800].map(Duration.millis);
    const openError = Story.fail(
      Provider.openSession,
      ({ driver, providerSessionId }) =>
        new ProviderAdapter.ProviderAdapterOpenSessionError({
          driver,
          providerSessionId,
          cause: new Error("Session initialization failed"),
        }),
    );
    const thread = Thread.ref("session-open-retry");
    return scripted(
      Story.when(Thread.create(thread)),
      Story.when(Thread.send(thread, "Start my work")),
      Story.call(Provider.openSession, { threadId: thread }),
      openError,
      ...retryDelays.flatMap((delay) => [
        Story.runs(thread, ["starting"]),
        Story.advance(delay),
        Story.call(Provider.openSession, { threadId: thread }),
        openError,
      ]),
      Story.projection(thread, ({ attempts, nodes, runs, turnItems }) => {
        assert.equal(runs.at(-1)?.status, "failed");
        assert.isNull(runs.at(-1)?.startedAt);
        assert.equal(attempts.at(-1)?.status, "failed");
        assert.isNull(attempts.at(-1)?.startedAt);
        assert.equal(nodes.find((node) => node.id === runs.at(-1)?.rootNodeId)?.status, "failed");
        assert.equal(
          turnItems.findLast((item) => item.type === "error")?.title,
          "Provider session failed to open",
        );
      }),
    );
  });

  it.effect(
    "allows an independent provider to start while a turn in the same checkout is running",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-turn-start-shared-" });
        const concurrent = Story.make({
          name: "shared-checkout-start",
          providers: { codex: { driver: "codex" }, claude: { driver: "claudeAgent" } },
        });
        const first = Thread.ref("first");
        const second = Thread.ref("second");
        const { codex, claude } = concurrent.providers;
        yield* concurrent(
          Story.when(Thread.create(first, { worktreePath: cwd })),
          Story.when(Thread.send(first, "First provider")),
          Story.call(codex.startTurn, { threadId: first, text: "First provider" }),
          Story.runs(first, ["running"]),

          Story.when(
            Thread.create(second, {
              worktreePath: cwd,
              modelSelection: {
                instanceId: ProviderInstanceId.make("claude"),
                model: "claude-test",
              },
            }),
          ),
          Story.when(Thread.send(second, "Second provider")),
          Story.turnStarts(second, "Second provider", { provider: claude }),
          Story.succeed(codex.startTurn),
          Story.runs(second, ["running"]),
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

const scripted = Story.make({
  name: "provider-turn-start-errors",
  providers: { codex: { scriptOpenSession: true, scriptResumeThread: true } },
});
const retryDelays = [100, 200, 400, 800].map(Duration.millis);

const openError = (requiresSignIn = false) =>
  Story.fail(
    Provider.openSession,
    ({ driver, providerSessionId }) =>
      new ProviderAdapter.ProviderAdapterOpenSessionError({
        driver,
        providerSessionId,
        ...(requiresSignIn ? { requiresSignIn: true } : {}),
        cause: new Error("Session initialization failed"),
      }),
  );

const assertStartupFailure = (thread: ThreadId, title: string) =>
  Story.projection(thread, ({ attempts, nodes, runs, turnItems }) => {
    assert.equal(runs.at(-1)?.status, "failed");
    assert.isNull(runs.at(-1)?.startedAt);
    assert.equal(attempts.at(-1)?.status, "failed");
    assert.isNull(attempts.at(-1)?.startedAt);
    assert.equal(nodes.find((node) => node.id === runs.at(-1)?.rootNodeId)?.status, "failed");
    assert.equal(turnItems.findLast((item) => item.type === "error")?.title, title);
  });

const livenessOf = (thread: ThreadId, expected: OrchestrationV2RunLiveness | undefined) => [
  Story.projection(thread, ({ runs }) => {
    const { since: _since, ...stored } = runs.at(-1)?.liveness ?? { since: "" };
    assert.deepEqual(stored, expected === undefined ? {} : stateOf(expected));
  }),
  Story.shell(thread, ({ runLiveness }) => {
    const { since: _since, ...shown } = runLiveness ?? { since: "" };
    assert.deepEqual(shown, expected === undefined ? {} : stateOf(expected));
  }),
];
const stateOf = ({ since: _since, ...state }: OrchestrationV2RunLiveness) => state;
const since = "ignored";

describe("Spec: Run liveness", () => {
  it("leaves out the time a machine slept", () => {
    const awake = makeAwakeClock();
    const minute = 60_000;
    assert.equal(awake(0), 0);
    assert.equal(awake(minute), minute);
    // Asleep for a day, noticed by the tick that was due a minute later.
    assert.equal(awake(24 * 60 * minute), 2 * minute);
    assert.equal(awake(24 * 60 * minute + minute), 3 * minute);
  });

  const model = (instance: string) => ({
    instanceId: ProviderInstanceId.make(instance),
    model: `${instance}-model`,
  });
  const quietStory = Story.make({
    name: "run-liveness",
    defaultModel: model("codex"),
    providers: { codex: { supportsResumeTurn: true }, claude: { driver: "claudeAgent" } },
  });
  const startBound = Duration.millis(RUN_START_BOUND_MS);
  const quietBound = Duration.millis(RUN_QUIET_BOUND_MS);

  it.effect.each(["openSession", "ensureThread", "startTurn"] as const)(
    "a start that hangs in %s is reported, and a retry reaches the provider",
    (step) => {
      const thread = Thread.ref(`never-starts-${step}`);
      const hangs = Story.make({
        name: "run-never-starts",
        providers: {
          codex: {
            scriptOpenSession: step === "openSession",
            scriptEnsureThread: step === "ensureThread",
          },
        },
      });
      const status = step === "startTurn" ? "running" : "starting";
      return hangs(
        Story.when(Thread.create(thread)),
        Story.when(Thread.send(thread, "Original request")),
        Story.call(Provider[step], { threadId: thread }),
        Story.advance(Duration.millis(RUN_START_BOUND_MS - 1_000)),
        livenessOf(thread, undefined),
        Story.advance("1 second"),
        livenessOf(thread, {
          state: "not_started",
          since,
          phase: step === "startTurn" ? "prompt" : "session",
        }),
        Story.runs(thread, [status]),

        // It stays an observation however long it lasts.
        Story.advance(startBound),
        Story.runs(thread, [status]),

        Story.when(Thread.interrupt(thread)),
        Story.runs(thread, ["interrupted"]),
        Story.shell(thread, ({ runLiveness }) => assert.isUndefined(runLiveness)),
        Story.when(Thread.continue(thread)),
        Story.call(Provider[step], { threadId: thread }),
        Story.succeed(Provider[step]),
        step === "startTurn"
          ? Story.emit(Provider.turnRunning(thread))
          : Story.turnStarts(thread, /Original request$/),
        Story.runs(thread, ["interrupted", "running"]),
        livenessOf(thread, undefined),
      );
    },
  );

  it.effect("a start that hangs while the provider resumes its thread is reported", () => {
    const thread = Thread.ref("never-resumes");
    const hangs = Story.make({
      name: "run-never-resumes",
      providers: { codex: { scriptResumeThread: true } },
    });
    return hangs(
      Story.runningTurn(thread, "Earlier request"),
      Story.emit(Provider.turnCompleted(thread)),
      Story.emit(Provider.streamEnded(thread)),
      Story.when(Thread.send(thread, "Next request")),
      Story.call(Provider.resumeThread, { threadId: thread }),
      Story.advance(startBound),
      livenessOf(thread, { state: "not_started", since, phase: "session" }),
      Story.runs(thread, ["completed", "starting"]),

      Story.when(Thread.interrupt(thread)),
      Story.when(Thread.continue(thread)),
      Story.call(Provider.resumeThread, { threadId: thread }),
      Story.succeed(Provider.resumeThread),
      Story.turnStarts(thread, /Next request$/),
      Story.runs(thread, ["completed", "interrupted", "running"]),
    );
  });

  it.effect(
    "a delegate held by a usage limit shows the limit, and its start is timed from the slot",
    () => {
      const parent = Thread.ref("limited-parent");
      const first = Thread.ref("limited-first");
      const held = Thread.ref("limited-held");
      const limited = Story.make({ name: "run-held-by-limit", launchSlots: 4 });
      const resetsIn = Duration.toMillis("1 hour");
      return limited(
        Story.runningTurn(parent, "Delegate twice"),
        Story.when(
          Thread.delegate(parent, "First task", { as: first, completionWake: "settled_only" }),
        ),
        Story.turnStarts(first, /First task/),
        Story.emit(
          Provider.turnFailed(first, {
            class: "usage_limit",
            message: "Usage limit reached",
            resetInMs: resetsIn,
          }),
        ),
        Story.when(
          Thread.delegate(parent, "Second task", { as: held, completionWake: "settled_only" }),
        ),
        Story.shell(held, ({ runLiveness }) => {
          assert.equal(runLiveness?.state, "usage_limit");
          assert.isAbove(Date.parse(runLiveness?.resetAt ?? ""), 0);
        }),
        Story.advance(startBound),
        Story.shell(held, ({ runLiveness }) => assert.equal(runLiveness?.state, "usage_limit")),
        Story.runs(held, ["starting"]),

        Story.advance(Duration.millis(resetsIn - RUN_START_BOUND_MS + 60_000)),
        Story.call(Provider.startTurn, { threadId: held, text: /Second task/ }),
        livenessOf(held, undefined),
        Story.advance(startBound),
        livenessOf(held, { state: "not_started", since, phase: "prompt" }),
        Story.succeed(Provider.startTurn),
        Story.emit(Provider.turnRunning(held)),
        livenessOf(held, undefined),
      );
    },
  );

  it.effect("a delegate waiting for a launch slot is not blamed on its provider", () => {
    const parent = Thread.ref("slots-parent");
    const first = Thread.ref("slots-first");
    const held = Thread.ref("slots-held");
    const oneSlot = Story.make({ name: "run-waits-for-slot", launchSlots: 1 });
    return oneSlot(
      Story.runningTurn(parent, "Delegate twice"),
      Story.when(
        Thread.delegate(parent, "First task", { as: first, completionWake: "settled_only" }),
      ),
      Story.call(Provider.startTurn, { threadId: first }),
      Story.when(
        Thread.delegate(parent, "Second task", { as: held, completionWake: "settled_only" }),
      ),
      Story.advance(startBound),
      livenessOf(held, { state: "waiting_slot", since }),
      Story.succeed(Provider.startTurn),
      Story.emit(Provider.turnRunning(first)),
      Story.call(Provider.startTurn, { threadId: held }),
      livenessOf(held, undefined),
      Story.succeed(Provider.startTurn),
      Story.emit(Provider.turnRunning(held)),
    );
  });

  it.effect("a restored worktree's slow setup script is not blamed on the provider", () => {
    const thread = Thread.ref("slow-setup");
    const worktreePath = "/story/restored";
    const project: Project = {
      id: ProjectId.make("project:run-slow-setup"),
      title: "Slow setup",
      workspaceRoot: "/story",
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      deletedAt: null,
    };
    const slow = Story.make({
      name: "run-slow-setup",
      worktreeSetup: {
        pending: () => Effect.succeed({ project, worktreePath }),
        run: () =>
          Effect.map(Quiescence, ({ waiting }) => ({
            status: "started" as const,
            scriptId: "setup",
            scriptName: "Setup",
            scriptCommand: "setup",
            terminalId: "setup-terminal",
            cwd: worktreePath,
            async: false,
            completion: waiting(Effect.never),
          })),
      },
    });
    return slow(
      Story.when(Thread.create(thread)),
      Story.when(Thread.send(thread, "Original request")),
      Story.advance(startBound),
      Story.runs(thread, ["starting"]),
      livenessOf(thread, { state: "not_started", since, phase: "workspace" }),
    );
  });

  it.effect("one bound covers preparing the folder and starting the provider", () => {
    const thread = Thread.ref("prepares-then-hangs");
    const hangs = Story.make({
      name: "run-prepares-then-hangs",
      providers: { codex: { scriptOpenSession: true } },
    });
    return hangs(
      Story.when(Thread.create(thread)),
      Story.when(Thread.prepare(thread, "Original request")),
      Story.advance(startBound),
      livenessOf(thread, { state: "not_started", since, phase: "workspace" }),
      Story.runs(thread, ["preparing"]),
      Story.when(Thread.interrupt(thread)),
      Story.runs(thread, ["interrupted"]),

      Story.when(Thread.preparedRun(thread, "retry")),
      Story.runs(thread, ["preparing"]),
      livenessOf(thread, undefined),
      Story.advance(Duration.millis(RUN_START_BOUND_MS - 1_000)),
      Story.when(Thread.preparedRun(thread, "release")),
      Story.call(Provider.openSession, { threadId: thread }),
      livenessOf(thread, undefined),
      Story.advance("1 second"),
      livenessOf(thread, { state: "not_started", since, phase: "session" }),
      Story.succeed(Provider.openSession),
      Story.turnStarts(thread, /Original request$/),
      livenessOf(thread, undefined),
    );
  });

  it.effect("a rename the provider never answers does not hold back the next message", () => {
    const thread = Thread.ref("rename-hangs");
    return quietStory(
      Story.runningTurn(thread, "First request"),
      Story.emit(Provider.turnCompleted(thread)),
      Story.when(Thread.updateMetadata(thread, { title: "New name" })),
      Story.call(Provider.applyThreadTitle, { threadId: thread }),
      Story.when(Thread.send(thread, "Next request")),
      Story.runs(thread, ["completed", "starting"]),
      Story.advance("30 seconds"),
      Story.turnStarts(thread, /Next request$/),
      Story.runs(thread, ["completed", "running"]),
    );
  });

  it.effect("a model change the provider never answers does not hold back the next message", () => {
    const thread = Thread.ref("model-hangs");
    return quietStory(
      Story.runningTurn(thread, "First request"),
      Story.when(Thread.setModel(thread, { ...model("codex"), model: "other-model" })),
      Story.call(Provider.applyModelSelection, { threadId: thread }),
      Story.emit(Provider.turnCompleted(thread)),
      Story.when(Thread.send(thread, "Next request")),
      Story.runs(thread, ["completed", "queued"]),
      Story.advance("30 seconds"),
      Story.turnStarts(thread, /Next request$/, { model: "other-model" }),
      Story.runs(thread, ["completed", "running"]),
    );
  });

  it.effect("a start behind an unfinished step names it, and is timed from being taken up", () => {
    const thread = Thread.ref("background-stop-hangs");
    const child = Thread.ref("background-stop-hangs-child");
    const claudeStory = Story.make({
      name: "run-behind-background-stop",
      providers: { claudeAgent: { driver: "claudeAgent" } },
    });
    return claudeStory(
      Story.runningTurn(thread, "First request"),
      Story.emit(
        Provider.nativeChild(thread, { child, status: "running", nativeTaskId: "background" }),
      ),
      Story.emit(Provider.turnCompleted(thread)),
      Story.when(Thread.stopSubagent(thread, child)),
      Story.call(Provider.stopSubagent, { threadId: thread }),
      Story.when(Thread.send(thread, "Next request")),
      Story.advance(startBound),
      livenessOf(thread, {
        state: "not_started",
        since,
        phase: "earlier_step",
        lastSeen: { type: "provider-turn.interrupt", running: true },
      }),

      Story.succeed(Provider.stopSubagent, undefined),
      Story.call(Provider.startTurn, { threadId: thread, text: /Next request$/ }),
      livenessOf(thread, undefined),
      Story.advance(Duration.millis(RUN_START_BOUND_MS - 1_000)),
      livenessOf(thread, undefined),
      Story.advance("1 second"),
      livenessOf(thread, { state: "not_started", since, phase: "prompt" }),
      Story.succeed(Provider.startTurn),
      Story.emit(Provider.turnRunning(thread)),
      livenessOf(thread, undefined),
    );
  });

  it("calls an unclaimed start a wait only while a delegate or a full lane keeps it untried", () => {
    const free = {
      earlierStep: null,
      attempted: false,
      stopsOldTurn: false,
      delegated: false,
      turnsLaneFull: false,
    };
    const delegated = { ...free, delegated: true };
    const reason = (input: Partial<Parameters<typeof unclaimedReason>[0]> = {}) =>
      unclaimedReason({
        blockers: free,
        limited: false,
        ...input,
      }).state;
    assert.equal(reason(), "not_started");
    assert.equal(reason({ blockers: delegated }), "waiting_slot");
    assert.equal(reason({ blockers: delegated, limited: true }), "usage_limit");
    assert.equal(reason({ blockers: { ...free, turnsLaneFull: true } }), "waiting_slot");
    const failing = { ...delegated, attempted: true, turnsLaneFull: true };
    assert.equal(reason({ blockers: failing }), "not_started");
    assert.equal(reason({ blockers: failing, limited: true }), "usage_limit");
    const restarting = { ...delegated, stopsOldTurn: true };
    assert.equal(reason({ blockers: restarting, limited: true }), "usage_limit");
    const cannotStop = { ...restarting, attempted: true };
    assert.equal(reason({ blockers: cannotStop, limited: true }), "not_started");
    const behind = { ...delegated, earlierStep: "provider-turn.interrupt", turnsLaneFull: true };
    assert.equal(reason({ blockers: behind, limited: true }), "not_started");
  });

  it.effect("a delegate whose restart keeps failing has not started, and waits for no slot", () => {
    const parent = Thread.ref("restart-fails-parent");
    const child = Thread.ref("restart-fails");
    const restarting = Story.make({
      name: "run-restart-fails",
      launchSlots: 4,
      providers: {
        codex: {
          capabilities: {
            turns: { supportsActiveSteering: false, supportsSteeringByInterruptRestart: true },
          },
        },
      },
    });
    return restarting(
      Story.runningTurn(parent, "Delegate"),
      Story.when(
        Thread.delegate(parent, "First task", { as: child, completionWake: "settled_only" }),
      ),
      Story.turnStarts(child, /First task/),
      Story.when(Thread.steer(child, "And this", { createdBy: "agent" })),
      Story.call(Provider.interruptTurn, { threadId: child }),
      Story.runs(child, ["starting"]),
      Story.advance(startBound),
      livenessOf(child, { state: "not_started", since, phase: "retrying" }),
      Story.advance("1 hour"),
      livenessOf(child, { state: "not_started", since, phase: "retrying" }),
      Story.turnInterrupts(child),
      Story.turnStarts(child, /And this/),
      livenessOf(child, undefined),
    );
  });

  it.effect("a delegate whose old turn does not stop is not blamed on a usage limit", () => {
    const parent = Thread.ref("restart-limited-parent");
    const child = Thread.ref("restart-limited");
    const other = Thread.ref("restart-limited-other");
    const restarting = Story.make({
      name: "run-restart-fails-at-limit",
      // Launch limits are looked up for the registered instances, by these two fields.
      providerInstances: {
        listInstances: Effect.succeed([
          {
            instanceId: ProviderInstanceId.make("codex"),
            driverKind: ProviderDriverKind.make("codex"),
          } as ProviderInstance,
        ]),
      },
      launchSlots: 4,
      providers: {
        codex: {
          capabilities: {
            turns: { supportsActiveSteering: false, supportsSteeringByInterruptRestart: true },
          },
        },
      },
    });
    return restarting(
      Story.runningTurn(parent, "Delegate twice"),
      Story.when(
        Thread.delegate(parent, "First task", { as: child, completionWake: "settled_only" }),
      ),
      Story.turnStarts(child, /First task/),
      Story.when(
        Thread.delegate(parent, "Second task", { as: other, completionWake: "settled_only" }),
      ),
      Story.turnStarts(other, /Second task/),
      Story.emit(
        Provider.turnFailed(other, {
          class: "usage_limit",
          message: "Usage limit reached",
          resetInMs: Duration.toMillis("1 hour"),
        }),
      ),
      Story.when(Thread.steer(child, "And this", { createdBy: "agent" })),
      Story.call(Provider.interruptTurn, { threadId: child }),
      Story.runs(child, ["starting"]),
      Story.advance(startBound),
      livenessOf(child, { state: "not_started", since, phase: "retrying" }),
      Story.advance("1 hour"),
      Story.turnInterrupts(child),
      Story.turnStarts(child, /And this/),
      livenessOf(child, undefined),
    );
  });

  it.effect("a stalled retry whose stop goes unanswered turns quiet", () => {
    const thread = Thread.ref("retry-never-stops");
    return quietStory(
      Story.runningTurn(thread, "Original request"),
      Story.emit(
        Provider.turnItem(thread, {
          id: "retry",
          type: "error",
          status: "running",
          failure: makeProviderFailure({
            message: "Overloaded",
            code: "overloaded",
            class: "provider_error",
            retryable: true,
          }),
          retry: { attempt: 1, maxAttempts: 5, retryDelayMs: 60_000 },
        }),
      ),
      Story.advance("16 minutes"),
      Story.call(Provider.interruptTurn, { threadId: thread }),
      livenessOf(thread, undefined),
      Story.advance("30 seconds"),
      livenessOf(thread, {
        state: "quiet",
        since,
        lastSeen: { type: "error", label: "Overloaded" },
      }),
      Story.runs(thread, ["running"]),
    );
  });

  it.effect("a hung start can go on with another provider", () => {
    const thread = Thread.ref("switch-after-hang");
    const switching = Story.make({
      name: "run-switch-after-hang",
      defaultModel: model("codex"),
      providers: { codex: { scriptOpenSession: true }, claude: { driver: "claudeAgent" } },
    });
    return switching(
      Story.when(Thread.create(thread)),
      Story.when(Thread.send(thread, "Original request")),
      Story.call(switching.providers.codex.openSession, { threadId: thread }),
      Story.advance(startBound),
      livenessOf(thread, { state: "not_started", since, phase: "session" }),
      Story.when(Thread.interrupt(thread)),
      Story.when(Thread.continue(thread, { modelSelection: model("claude") })),
      Story.turnStarts(thread, /Original request$/, { provider: switching.providers.claude }),
      Story.runs(thread, ["interrupted", "running"]),
    );
  });

  it.effect(
    "a silent turn is quiet with what was last seen, until the provider reports again",
    () => {
      const thread = Thread.ref("goes-quiet");
      return quietStory(
        Story.runningTurn(thread, "Original request"),
        Story.emit(Provider.assistantMessage(thread, "Looking into it")),
        Story.advance(Duration.millis(RUN_QUIET_BOUND_MS - 1_000)),
        livenessOf(thread, undefined),
        Story.advance("1 second"),
        livenessOf(thread, { state: "quiet", since, lastSeen: { type: "assistant_message" } }),
        Story.advance("3 hours"),
        Story.runs(thread, ["running"]),

        Story.emit(Provider.assistantMessage(thread, "Found it")),
        livenessOf(thread, undefined),
        Story.runs(thread, ["running"]),
        Story.advance(quietBound),
        livenessOf(thread, { state: "quiet", since, lastSeen: { type: "assistant_message" } }),
        Story.emit(Provider.turnCompleted(thread)),
        Story.shell(thread, ({ runLiveness }) => assert.isUndefined(runLiveness)),
      );
    },
  );

  it.effect("a quiet turn can go on with another provider", () => {
    const thread = Thread.ref("switch-while-quiet");
    const { codex, claude } = quietStory.providers;
    return quietStory(
      Story.runningTurn(thread, "Original request"),
      Story.emit(Provider.assistantMessage(thread, "HALFWAY")),
      Story.advance(quietBound),
      livenessOf(thread, { state: "quiet", since, lastSeen: { type: "assistant_message" } }),
      Story.when(Thread.interrupt(thread)),
      Story.turnInterrupts(thread, { provider: codex }),
      Story.when(Thread.continue(thread, { modelSelection: model("claude") })),
      Story.call(codex.unloadThread, { threadId: thread }),
      Story.succeed(codex.unloadThread),
      Story.turnStarts(thread, /HALFWAY/, { provider: claude }),
      Story.runs(thread, ["interrupted", "running"]),
    );
  });

  it.effect("a long command is named while it runs", () => {
    const thread = Thread.ref("long-command");
    return quietStory(
      Story.runningTurn(thread, "Build it"),
      Story.emit(Provider.commandItem(thread, { id: "build", command: "make  all" })),
      Story.emit(Provider.assistantMessage(thread, "The build is running")),
      Story.advance(quietBound),
      livenessOf(thread, {
        state: "quiet",
        since,
        lastSeen: { type: "command_execution", label: "make all", running: true },
      }),
      Story.runs(thread, ["running"]),
    );
  });

  it.effect("a turn that waits for a person is not quiet", () => {
    const thread = Thread.ref("waits-for-approval");
    return quietStory(
      Story.runningTurn(thread, "Original request"),
      Story.emit(Provider.approvalRequest(thread, { id: "approve" })),
      Story.advance("1 hour"),
      livenessOf(thread, undefined),
    );
  });

  it.effect("an adapter that ends its unanswered request reports that failure, not quiet", () => {
    const thread = Thread.ref("unanswered-request");
    return quietStory(
      Story.runningTurn(thread, "Original request"),
      Story.advance(Duration.millis(PROVIDER_RETRY_BUDGET_MS)),
      livenessOf(thread, undefined),
      Story.emit(
        Provider.turnFailed(thread, {
          class: "transport_error",
          message: "The provider sent nothing.",
        }),
      ),
      Story.advance("1 hour"),
      Story.runs(thread, ["failed"]),
      Story.shell(thread, ({ lastErrorClass, runLiveness }) => {
        assert.equal(lastErrorClass, "transport_error");
        assert.isUndefined(runLiveness);
      }),
    );
  });
});

NodeV8.setFlagsFromString("--expose-gc");
const collectGarbage = NodeVM.runInNewContext("gc") as () => void;

describe("Regressions: Provider turn startup", () => {
  it.effect("a pull request wake tells the agent its thread stays snoozed with no end", () => {
    const thread = Thread.ref("snoozed-wake");
    const wake = Thread.queue(thread, "Pull request #7 has a conflict", {
      createdBy: "agent",
      creationSource: "server",
      notification: {
        source: {
          kind: "monitor",
          pullRequest: {
            host: "github.com",
            repository: "pingdotgg/t3code",
            number: 7,
            watchStartedAt: "2026-07-24T09:00:00.000Z",
            headSha: null,
          },
        },
        outcome: "failed",
        summary: "#7: merge conflict",
      },
    });
    return Story.make({ name: "snoozed-pr-wake" })(
      Story.runningTurn(thread, "Watch the PR"),
      Story.emit(Provider.turnCompleted(thread)),

      Story.when(Thread.snooze(thread, "2099-07-25T09:00:00.000Z")),
      Story.when(wake),
      Story.turnStarts(thread, /has a conflict$/),
      Story.emit(Provider.turnCompleted(thread)),

      Story.when(Thread.snooze(thread, INDEFINITE_SNOOZE_UNTIL)),
      Story.when(wake),
      Story.turnStarts(thread, /has a conflict\n\nThis thread is snoozed[\s\S]*unsnooze/),
      Story.projection(thread, (projection) => {
        assert.isNotNull(projection.thread.snoozedUntil);
      }),
    );
  });

  it.effect("a turn started after a provider switch lets go of earlier handoffs", () => {
    const thread = Thread.ref("switch-back-release");
    const codexModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
    const claudeModel = {
      instanceId: ProviderInstanceId.make("claude"),
      model: "claude-sonnet-4-6",
    };
    let loaded: ReadonlyArray<WeakRef<object>> = [];
    let loadedEveryRun = false;
    const switchStory = Story.make({
      name: "switch-back-release",
      defaultModel: codexModel,
      providers: { codex: { driver: "codex" }, claude: { driver: "claudeAgent" } },
      wrapProjectionStore: (store) => ({
        ...store,
        getTurnStartContext: (threadId, runId) =>
          store.getTurnStartContext(threadId, runId).pipe(
            Effect.tap((context) =>
              Effect.sync(() => {
                loadedEveryRun = !context.omittedCompletedRuns;
                loaded = context.contextHandoffs
                  .filter((handoff) => handoff.delivery !== undefined)
                  .map((handoff) => new WeakRef(handoff));
              }),
            ),
          ),
      }),
    });
    const { codex, claude } = switchStory.providers;
    return switchStory(
      Story.runningTurn(thread, "First request"),
      Story.emit(Provider.turnCompleted(thread)),
      Story.when(Thread.switchProvider(thread, claudeModel)),
      Story.when(Thread.send(thread, "Second request")),
      Story.call(codex.unloadThread, { threadId: thread }),
      Story.succeed(codex.unloadThread),
      Story.turnStarts(thread, /Second request/, { provider: claude, model: claudeModel.model }),
      Story.emit(Provider.turnCompleted(thread)),
      Story.when(Thread.switchProvider(thread, codexModel)),
      Story.when(Thread.send(thread, "Third request")),
      Story.call(claude.unloadThread, { threadId: thread }),
      Story.succeed(claude.unloadThread),
      Story.turnStarts(thread, /Third request/, { provider: codex, model: codexModel.model }),
      Story.projection(thread, ({ runs }) => {
        assert.equal(runs.at(-1)?.status, "running");
        // Only a start that loads every run can reuse the loaded context for its run records.
        assert.isTrue(loadedEveryRun);
        assert.lengthOf(loaded, 1);
        collectGarbage();
        assert.isUndefined(loaded[0]?.deref());
      }),
    );
  });

  it.effect.each([
    { carriesOver: "nothing", recovers: false },
    { carriesOver: "a turn run here", recovers: true },
  ] as const)(
    "[#64835] an import with $carriesOver to carry over, whose load fails, moves to a fresh session: $recovers",
    ({ recovers }) => {
      const thread = Thread.ref("imported-session");
      const ref = {
        driver: ProviderDriverKind.make("codex"),
        nativeId: "original",
        strength: "strong",
      } as const;
      const resume = [
        Story.call(Provider.resumeThread, { threadId: thread, nativeThreadId: ref.nativeId }),
        Story.fail(
          Provider.resumeThread,
          ({ driver, providerThreadId }) =>
            new ProviderAdapter.ProviderAdapterResumeThreadError({
              driver,
              providerThreadId,
              providerSessionId: ProviderSessionId.make("import"),
            }),
        ),
      ];
      return Story.make({
        name: "imported-session",
        providers: { codex: { scriptResumeThread: true } },
      })(
        Story.when(Thread.create(thread, { importedNativeThread: { ref } })),
        ...(recovers
          ? [
              Story.when(Thread.send(thread, "Earlier constraints")),
              Story.call(Provider.resumeThread, { threadId: thread }),
              Story.succeed(Provider.resumeThread),
              Story.turnStarts(thread, "Earlier constraints"),
              Story.emit(Provider.turnCompleted(thread)),
              Story.emit(Provider.streamEnded(thread)),
            ]
          : []),
        Story.when(Thread.send(thread, "Continue here")),
        resume,
        recovers
          ? Story.turnStarts(thread, /Earlier constraints[\s\S]*Continue here/)
          : [
              ...retryDelays.flatMap((delay) => [Story.advance(delay), ...resume]),
              Story.runs(thread, ["failed"]),
              Story.projection(thread, ({ providerThreads }) => {
                assert.deepEqual(
                  providerThreads.map((item) => [item.status, item.nativeThreadRef]),
                  [["not_loaded", ref]],
                );
              }),
            ],
      );
    },
  );

  it.effect(
    "[#59997] a failed native resume restores prompts before the latest completed run",
    () => {
      const parent = Thread.ref("resume-source");
      const thread = Thread.ref("resume-older-prompts");
      return Story.make({
        name: "resume-older-prompts",
        providers: { codex: { scriptResumeThread: true } },
      })(
        Story.runningTurn(parent, "Original constraints"),
        Story.emit(Provider.turnCompleted(parent)),
        Story.when(Thread.fork(parent, thread)),
        Story.when(Thread.send(thread, "Keep the first decision")),
        Story.call(Provider.forkThread, { threadId: thread }),
        Story.succeed(Provider.forkThread),
        Story.turnStarts(thread, "Keep the first decision"),
        Story.emit(Provider.turnCompleted(thread)),
        Story.when(Thread.send(thread, "Keep the second decision")),
        Story.turnStarts(thread, "Keep the second decision"),
        Story.emit(Provider.turnCompleted(thread)),
        Story.emit(Provider.streamEnded(thread)),
        Story.when(Thread.send(thread, "Continue here")),
        Story.call(Provider.resumeThread, { threadId: thread }),
        Story.fail(
          Provider.resumeThread,
          ({ driver, providerThreadId }) =>
            new ProviderAdapter.ProviderAdapterResumeThreadError({
              driver,
              providerThreadId,
              providerSessionId: ProviderSessionId.make("missing"),
            }),
        ),
        Story.turnStarts(
          thread,
          /Keep the first decision[\s\S]*Keep the second decision[\s\S]*Continue here/,
        ),
        Story.projection(thread, ({ contextHandoffs }) => {
          assert.equal(contextHandoffs.at(-1)?.strategy, "full_thread_summary");
          assert.deepEqual(contextHandoffs.at(-1)?.coveredRunOrdinals, { from: 1, to: 2 });
        }),
      );
    },
  );

  it.effect(
    "[#16367] fails immediately without retrying when opening a session requires sign-in",
    () => {
      const thread = Thread.ref("session-open-sign-in");
      return scripted(
        Story.when(Thread.create(thread)),
        Story.when(Thread.send(thread, "Start my work")),
        Story.call(Provider.openSession, { threadId: thread }),
        openError(true),
        Story.advance("2 seconds"),
        assertStartupFailure(thread, "Provider session failed to open"),
      );
    },
  );

  it.effect("[PR #21045] does not replace a native conversation held by another client", () => {
    const thread = Thread.ref("native-in-use");
    const detail = "This conversation is open in another Codex client.";
    const held = [
      Story.call(Provider.resumeThread, {
        threadId: thread,
        nativeThreadId: `native:codex:${thread}`,
      }),
      Story.fail(
        Provider.resumeThread,
        ({ driver, providerThreadId }) =>
          new ProviderAdapter.ProviderAdapterThreadInUseError({
            driver,
            providerThreadId,
            detail,
            cause: new Error("Native conversation already has a writer"),
          }),
      ),
    ];
    return scripted(
      Story.when(Thread.create(thread)),
      Story.when(Thread.send(thread, "Establish conversation")),
      Story.call(Provider.openSession, { threadId: thread }),
      Story.succeed(Provider.openSession),
      Story.turnStarts(thread, "Establish conversation"),
      Story.emit(Provider.turnCompleted(thread)),
      Story.emit(Provider.streamEnded(thread)),

      Story.when(Thread.send(thread, "Continue here")),
      Story.call(Provider.openSession, { threadId: thread }),
      Story.succeed(Provider.openSession),
      held,
      ...retryDelays.map((delay) => [Story.advance(delay), ...held]),
      Story.runs(thread, ["completed", "failed"]),
      Story.projection(thread, ({ contextHandoffs, providerThreads, turnItems }) => {
        assert.deepEqual(
          providerThreads.map((item) => item.nativeThreadRef?.nativeId),
          [`native:codex:${thread}`],
        );
        assert.isEmpty(contextHandoffs);
        assert.equal(turnItems.findLast((item) => item.type === "error")?.failure?.message, detail);
      }),
    );
  });

  it.effect("[PR #15784] drops stale startup work after stop", () => {
    const thread = Thread.ref("stale-start-stop");
    return scripted(
      Story.when(Thread.create(thread)),
      Story.when(Thread.send(thread, "Original")),
      Story.call(Provider.openSession, { threadId: thread }),
      Story.when(Thread.stop(thread)),
      Story.projection(thread, ({ runs, providerThreads, providerTurns }) => {
        assert.equal(runs[0]?.status, "interrupted");
        assert.isNull(providerThreads[0]?.nativeThreadRef);
        assert.isEmpty(providerTurns);
      }),
    );
  });

  it.effect("[#63941] two Stops during the start keep the native session", () => {
    const thread = Thread.ref("stopped-twice-during-start");
    const stoppedStart = (text: string) => [
      Story.when(Thread.send(thread, text)),
      Story.call(Provider.startTurn, { threadId: thread }),
      Story.when(Thread.stop(thread)),
    ];
    return Story.make({ name: "stopped-twice-during-start" })(
      Story.runningTurn(thread, "Baseline"),
      Story.emit(Provider.turnCompleted(thread)),
      ...stoppedStart("First stopped"),
      ...stoppedStart("Second stopped"),
      Story.when(Thread.send(thread, "Continue here")),
      Story.turnStarts(thread, /Continue here$/),
      Story.projection(thread, ({ providerThreads, turnItems }) => {
        assert.equal(providerThreads[0]?.nativeThreadRef?.nativeId, `native:codex:${thread}`);
        assert.isFalse(turnItems.some((item) => item.type === "handoff"));
      }),
    );
  });

  it.effect.each([
    { answered: false, name: "hides the recovery row when no prompt reached the lost session" },
    { answered: true, name: "shows the recovery row when the lost session held a conversation" },
  ])("$name", ({ answered }) => {
    const thread = Thread.ref(`stopped-start-lost-session-${answered}`);
    return Story.make({
      name: `stopped-start-lost-session-${answered}`,
      providers: { codex: { driver: "claudeAgent", scriptResumeThread: true } },
    })(
      ...(answered
        ? [
            Story.runningTurn(thread, "Baseline"),
            Story.emit(Provider.turnCompleted(thread)),
            Story.emit(Provider.streamEnded(thread)),
          ]
        : [Story.when(Thread.create(thread))]),
      Story.when(Thread.send(thread, "First stopped")),
      ...(answered
        ? [
            Story.call(Provider.resumeThread, { threadId: thread }),
            Story.succeed(Provider.resumeThread),
          ]
        : []),
      Story.call(Provider.startTurn, { threadId: thread }),
      Story.when(Thread.stop(thread)),
      Story.when(Thread.send(thread, "Second message")),
      Story.call(Provider.resumeThread, { threadId: thread }),
      Story.fail(
        Provider.resumeThread,
        ({ driver, providerThreadId }) =>
          new ProviderAdapter.ProviderAdapterResumeThreadError({
            driver,
            providerSessionId: ProviderSessionId.make("story-session"),
            providerThreadId,
          }),
      ),
      Story.turnStarts(thread, /First stopped[\s\S]*Second message$/),
      Story.projection(thread, ({ turnItems }) => {
        assert.equal(
          turnItems.some((item) => item.type === "handoff"),
          answered,
        );
      }),
    );
  });

  // Codex keeps a rejected input in its native thread, so every later turn on it fails too.
  it.effect.each([
    {
      name: "encrypted history",
      code: "invalid_encrypted_content",
      message: "Encrypted content could not be verified",
    },
    {
      name: "[#56619] audio input too long",
      code: "badRequest",
      message:
        "The audio input is too long. Please remove or replace the affected audio attachment and try again.",
    },
    {
      name: "[#61812] audio data URL too long",
      code: "other",
      message:
        '{"type":"error","status":400,"error":{"message":"Invalid \'input[6].content[2].audio_url\': string too long. Expected a string with maximum length 52428800, but got a string with length 52437814 instead.","type":"invalid_request_error","param":"input[6].content[2].audio_url","code":"string_above_max_length"}}',
    },
    {
      name: "audio input not supported by the model",
      code: "other",
      message:
        '{"error":{"code":"invalid_value","message":"Audio input is not supported by this model.","param":"input","type":"invalid_request_error"}}',
    },
  ])("leaves the native thread after Codex rejects its stored input ($name)", (row) => {
    const thread = Thread.ref("rejected-native-input");
    return Story.make({ name: "rejected-native-input" })(
      Story.runningTurn(thread, "Baseline"),
      Story.emit(Provider.turnCompleted(thread)),
      Story.when(Thread.send(thread, "Summarize the attached recordings")),
      Story.turnStarts(thread, "Summarize the attached recordings"),
      Story.emit(Provider.turnFailed(thread, { code: row.code, message: row.message })),
      Story.runs(thread, ["completed", "failed"]),

      Story.when(Thread.send(thread, "Text only follow-up")),
      Story.turnStarts(thread, /Text only follow-up$/),
      Story.projection(thread, ({ providerThreads }) => {
        assert.match(
          providerThreads[0]?.nativeThreadRef?.nativeId ?? "",
          new RegExp(`^native:codex:${thread}:fresh-\\d+$`),
          "the follow-up must leave the native thread that holds the rejected input",
        );
      }),
    );
  });

  it.effect("[#59206] Codex does not get another thread's full message as user input", () => {
    const thread = Thread.ref("inter-thread-receiver");
    const body = `MARKER_UPDATE_BODY ${"recognizable update text ".repeat(80)}`;
    return Story.make({
      name: "inter-thread-receiver",
      providers: { codex: { prefersMessageReferences: true } },
    })(
      Story.runningTurn(thread, "Baseline"),
      Story.emit(Provider.turnCompleted(thread)),
      Story.when(
        Thread.send(thread, body, {
          createdBy: "agent",
          creationSource: "mcp",
          senderThreadId: Thread.ref("inter-thread-sender"),
        }),
      ),
      // Codex keeps every user message verbatim across compactions, so the body must not be one.
      Story.turnStarts(
        thread,
        /^(?![\s\S]*MARKER_UPDATE_BODY)[\s\S]*t3_thread_read .*"itemId":"turn-item:message:/,
      ),
    );
  });

  it.effect(
    "delivers a deferred retry handoff after a bare /compact on a nearly full thread",
    () => {
      const thread = Thread.ref("compact-handoff-budget");
      return Story.make({ name: "compact-handoff-budget" })(
        Story.runningTurn(thread, "Fill the context window"),
        Story.emit(Provider.turnRunning(thread, 195_000)),
        Story.emit(Provider.turnCompleted(thread)),
        Story.when(Thread.send(thread, "Interrupted work before compact")),
        Story.turnStarts(thread, "Interrupted work before compact"),
        Story.emit(Provider.turnInterrupted(thread, { promptDropped: true })),
        Story.advance("1 second"),
        Story.when(Thread.send(thread, "/compact")),
        Story.call(Provider.compactThread, { threadId: thread, text: "/compact" }),
        Story.succeed(Provider.compactThread),
        Story.emit(Provider.turnRunning(thread)),
        Story.emit(Provider.turnCompleted(thread)),
        Story.when(Thread.send(thread, "Continue after compact")),
        Story.turnStarts(thread, /Interrupted work before compact[\s\S]*Continue after compact/),
        Story.projection(thread, ({ providerThreads, contextHandoffs }) => {
          assert.notMatch(
            providerThreads[0]?.nativeThreadRef?.nativeId ?? "",
            /:fresh-\d+$/,
            "a freshly compacted session must not be discarded as full",
          );
          assert.equal(contextHandoffs.at(-1)?.strategy, "delta_since_target_last_seen");
        }),
      );
    },
  );
});
