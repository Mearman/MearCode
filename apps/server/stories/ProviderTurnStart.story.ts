import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  type OrchestrationV2Command,
  ProviderInstanceId,
  ProviderSessionId,
  ScheduledTaskId,
  type ThreadId,
} from "@t3tools/contracts";
import { PROVIDER_THREAD_IN_USE_FAILURE_CODE } from "@t3tools/provider-core/client";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import { runsByOrigin } from "@t3tools/shared/orchestrationV2ThreadError";
import { StepFailed } from "../testkit/story/Report.ts";
import type { Step } from "../testkit/story/Step.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";
import {
  type CommandBuilder,
  type CommandContext,
  projectionOf,
} from "../testkit/story/ThreadCommands.ts";

type MessageDispatch = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;

type Built = Effect.Effect<OrchestrationV2Command, StepFailed>;

/** `builder` with its built command passed through `change`. */
const changingCommand = (
  builder: CommandBuilder,
  change: (command: OrchestrationV2Command, ctx: CommandContext) => Built,
): CommandBuilder =>
  builder.peerId === undefined
    ? {
        ...builder,
        build: (ctx, threadId) =>
          builder.build(ctx, threadId).pipe(Effect.flatMap((command) => change(command, ctx))),
      }
    : {
        ...builder,
        build: (ctx: CommandContext, threadId: ThreadId, peerId: ThreadId) =>
          builder
            .build(ctx, threadId, peerId)
            .pipe(Effect.flatMap((command) => change(command, ctx))),
      };

const unexpectedCommand = (builder: CommandBuilder, command: OrchestrationV2Command) =>
  Effect.fail(new StepFailed({ message: `${builder.label} built an unexpected ${command.type}` }));

/** `builder`'s message with `fields` over it, for fields the story's builders do not take. */
const withDispatchFields = (
  builder: CommandBuilder,
  fields: Partial<
    Pick<
      MessageDispatch,
      "createdBy" | "creationSource" | "heldSessionSend" | "heldSessionTerminalAccess"
    >
  >,
): CommandBuilder =>
  changingCommand(builder, (command) =>
    command.type === "message.dispatch"
      ? Effect.succeed({ ...command, ...fields })
      : unexpectedCommand(builder, command),
  );

/** A side chat of `source` from its latest failed run instead of its latest stable point. */
const sideChatFromFailedRun = (source: ThreadId, target: ThreadId): CommandBuilder => {
  const fork = Thread.fork(source, target, { sideChat: true });
  return changingCommand(fork, (command, ctx) =>
    command.type === "thread.fork"
      ? projectionOf(ctx.orchestrator, command.sourceThreadId).pipe(
          Effect.flatMap(({ runs }) => {
            const failed = runsByOrigin(runs, "t3").findLast((run) => run.status === "failed");
            return failed === undefined
              ? Effect.fail(
                  new StepFailed({ message: `${fork.label}: no failed run on ${source}` }),
                )
              : Effect.succeed({
                  ...command,
                  sourcePoint: { type: "run" as const, runId: failed.id },
                });
          }),
        )
      : unexpectedCommand(fork, command),
  );
};

/** A send to a held session that adopts it, from a sender who may act on its terminal. */
const adoptingHeldSession = (builder: CommandBuilder) =>
  withDispatchFields(builder, { heldSessionSend: "adopt", heldSessionTerminalAccess: true });

/** Accepts the checked turn start and keeps the adapter input it carried. */
const acceptStartTurn = (seen: Array<ProviderAdapter.ProviderAdapterTurnInput>): Step => ({
  _tag: "Answer",
  op: Provider.startTurn,
  summary: "ok",
  answer: (calls) =>
    calls.answer(Provider.startTurn, (view) => {
      seen.push(view.raw);
      return Exit.succeed(undefined);
    }),
});

/** Interrupts `thread`'s running turn before its prompt landed, then resends it adopting the session. */
const resendAdopting = (
  thread: ThreadId,
  seen: Array<ProviderAdapter.ProviderAdapterTurnInput>,
) => [
  Story.emit(Provider.turnInterrupted(thread, { promptDropped: true })),
  Story.when(adoptingHeldSession(Thread.continue(thread))),
  Story.call(Provider.startTurn, { threadId: thread, text: /Original request$/ }),
  acceptStartTurn(seen),
];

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

  it.effect.each(["user", "agent", "system"] as const)(
    "hands a resent %s message to the terminal as the person's words only if a person wrote it",
    (author) => {
      const thread = Thread.ref("resent-held-session-author");
      const seen: Array<ProviderAdapter.ProviderAdapterTurnInput> = [];
      return story(
        Story.when(Thread.create(thread)),
        Story.when(
          author === "system"
            ? withDispatchFields(Thread.send(thread, "Original request"), {
                createdBy: "system",
                creationSource: "server",
              })
            : Thread.send(thread, "Original request", { createdBy: author }),
        ),
        Story.turnStarts(thread, "Original request"),
        resendAdopting(thread, seen),
        Story.projection(thread, () => {
          assert.lengthOf(seen, 1);
          assert.equal(seen[0]?.message.adoptAsUser === true, author === "user");
        }),
      );
    },
  );

  it.effect.each([
    {
      source: "an agent edited in the queue",
      words: (thread: ThreadId) => [
        ...Story.runningTurn(thread, "Baseline"),
        Story.when(Thread.queue(thread, "Draft request")),
        Story.when(Thread.editQueued(thread, 0, { text: "Original request" })),
        Story.emit(Provider.turnCompleted(thread)),
      ],
    },
    {
      source: "a person's scheduled task sent",
      words: (thread: ThreadId) => [
        Story.when(Thread.create(thread)),
        Story.when(
          Thread.send(thread, "Original request", {
            scheduledTaskId: ScheduledTaskId.make("task-1"),
          }),
        ),
      ],
    },
  ])("hands a resent message $source to the terminal under the mod's name", ({ words }) => {
    const thread = Thread.ref("resent-held-session-words");
    const seen: Array<ProviderAdapter.ProviderAdapterTurnInput> = [];
    return story(
      words(thread),
      Story.turnStarts(thread, /Original request$/),
      resendAdopting(thread, seen),
      Story.projection(thread, () => {
        assert.lengthOf(seen, 1);
        assert.isUndefined(seen[0]?.message.adoptAsUser);
      }),
    );
  });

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

  // A move copying the source session refuses the fork; a fresh session would drop the native
  // continuation, so the run retries the fork and then fails without starting a turn.
  it.effect("refuses a native fork whose source session is in use, never starting fresh", () => {
    const parent = Thread.ref("in-use-fork-parent");
    const side = Thread.ref("in-use-fork-side");
    const inUse = Story.fail(
      Provider.forkThread,
      (call) =>
        new ProviderAdapter.ProviderAdapterThreadInUseError({
          driver: call.driver,
          providerThreadId: call.sourceProviderThreadId,
          detail: "This thread is moving to another Claude account.",
          cause: "moving",
        }),
    );
    return story(
      Story.runningTurn(parent, "Investigate the workspace"),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.fork(parent, side, { sideChat: true })),
      Story.when(Thread.send(side, "What is the main thread doing?")),
      Story.call(Provider.forkThread, { threadId: side }),
      inUse,
      ...retryDelays.map((delay) => [
        Story.advance(delay),
        Story.call(Provider.forkThread, { threadId: side }),
        inUse,
      ]),
      Story.runs(side, ["failed"]),
      Story.projection(side, ({ providerTurns, turnItems }) => {
        assert.isEmpty(providerTurns);
        assert.equal(
          turnItems.findLast((item) => item.type === "error")?.title,
          "Turn failed to start",
        );
      }),
    );
  });

  // A run refused for a held session failed, so its fork copies nothing from the held transcript.
  it.effect("forks a side chat portably, never natively, from a parent whose run failed", () => {
    const parent = Thread.ref("failed-source-parent");
    const side = Thread.ref("failed-source-side");
    return story(
      Story.runningTurn(parent, "Investigate the workspace"),
      Story.emit(Provider.assistantMessage(parent, "PARENT_HISTORY")),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.send(parent, "Refused while held")),
      Story.call(Provider.startTurn, { threadId: parent, text: "Refused while held" }),
      Story.fail(
        Provider.startTurn,
        Provider.startError("Another Claude Code process has this session open.", {
          refusedBeforePrompt: true,
        }),
      ),
      Story.runs(parent, ["completed", "failed"]),

      Story.when(sideChatFromFailedRun(parent, side)),
      Story.when(Thread.send(side, "What is the main thread doing?")),
      Story.turnStarts(side, /PARENT_HISTORY[\s\S]*What is the main thread doing\?$/),
      Story.projection(side, ({ contextTransfers, providerThreads }) => {
        const [transfer] = contextTransfers;
        assert.equal(transfer?.status, "consumed");
        const resolution = transfer?.resolution;
        assert.equal(resolution?.strategy, "portable_context");
        if (resolution?.strategy === "portable_context") {
          assert.include(
            providerThreads.flatMap((thread) => thread.handoffIds),
            resolution.contextHandoffId,
          );
        }
      }),
    );
  });

  // A loaded thread skips its resume, so the session's check runs before the run starts. Only a
  // holder seen in another process is final; any other refusal goes back to the effect worker.
  it.effect.each(["observed", "unchecked"] as const)(
    "checks a loaded thread before its run starts, retrying an unchecked refusal: %s",
    (check) => {
      let refusing = false;
      let refusals = 0;
      const refuseLoaded = Story.make({
        name: `loaded-thread-check-${check}`,
        providers: {
          codex: {
            scriptResumeThread: true,
            checkNativeThreadFree: (providerThread) =>
              Effect.suspend(() => {
                if (!refusing) return Effect.void;
                refusals += 1;
                return Effect.fail(
                  new ProviderAdapter.ProviderAdapterThreadInUseError({
                    driver: providerThread.driver,
                    providerThreadId: providerThread.id,
                    detail: "The send gate refused.",
                    cause: "refused",
                    ...(check === "observed" ? { holderObserved: true } : {}),
                  }),
                );
              }),
          },
        },
      });
      const thread = Thread.ref(`loaded-thread-check-${check}`);
      return refuseLoaded(
        Story.runningTurn(thread, "Establish conversation"),
        Story.emit(Provider.turnCompleted(thread)),
        Story.projection(thread, () => {
          refusing = true;
        }),

        // The thread is still loaded, so no resume runs; a resume call would go unanswered.
        Story.when(Thread.send(thread, "Continue")),
        Story.projection(thread, () => assert.equal(refusals, 1)),
        check === "observed"
          ? [
              Story.runs(thread, ["completed", "failed"]),
              Story.projection(thread, ({ runs, turnItems }) => {
                assert.isNull(runsByOrigin(runs, "t3").at(-1)?.startedAt);
                assert.equal(
                  turnItems.findLast((item) => item.type === "error")?.failure?.message,
                  "The send gate refused.",
                );
              }),
            ]
          : [
              Story.runs(thread, ["completed", "starting"]),
              Story.advance(retryDelays[0]!),
              Story.projection(thread, () => assert.equal(refusals, 2)),
              Story.runs(thread, ["completed", "starting"]),
              Story.projection(thread, () => {
                refusing = false;
              }),
              Story.advance(retryDelays[1]!),
              ...Story.turnStarts(thread, "Continue"),
              Story.runs(thread, ["completed", "running"]),
            ],
      );
    },
  );

  // Recovering in a fresh native session leaves the previous one behind; another process holding
  // it would then write a conversation split from the one T3 Code continues.
  it.effect("checks the previous native thread before recovering in a fresh one", () => {
    let held: ReadonlySet<string> = new Set();
    const heldSession = Story.make({
      name: "previous-thread-held",
      providers: {
        codex: {
          scriptResumeThread: true,
          scriptEnsureThread: true,
          heldNativeThreads: Effect.sync(() => held),
        },
      },
    });
    const thread = Thread.ref("previous-thread-held");
    const nativeId = `native:codex:${thread}`;
    return heldSession(
      Story.when(Thread.create(thread)),
      Story.when(Thread.send(thread, "Establish conversation")),
      Story.call(Provider.ensureThread, { threadId: thread }),
      Story.succeed(Provider.ensureThread),
      Story.turnStarts(thread, "Establish conversation"),
      Story.emit(Provider.turnCompleted(thread)),
      // The process exits, so the next turn resumes the native thread in a new session.
      Story.emit(Provider.streamEnded(thread)),
      Story.projection(thread, () => {
        held = new Set([nativeId]);
      }),

      Story.when(Thread.send(thread, "Continue")),
      Story.call(Provider.resumeThread, { threadId: thread, nativeThreadId: nativeId }),
      Story.fail(
        Provider.resumeThread,
        ({ driver }) =>
          new ProviderAdapter.ProviderAdapterEventStreamError({
            driver,
            providerSessionId: ProviderSessionId.make("previous-thread-held-session"),
            cause: "native thread is gone",
          }),
      ),
      // No fresh session is opened: an `ensureThread` call would go unanswered.
      Story.runs(thread, ["completed", "failed"]),
      Story.projection(thread, ({ contextHandoffs, providerThreads, runs, turnItems }) => {
        assert.isNull(runsByOrigin(runs, "t3").at(-1)?.startedAt);
        assert.deepEqual(
          providerThreads.map((item) => item.nativeThreadRef?.nativeId),
          [nativeId],
        );
        assert.notEqual(providerThreads[0]?.status, "error");
        assert.isEmpty(contextHandoffs);
        assert.equal(
          turnItems.findLast((item) => item.type === "error")?.failure?.message,
          "Another process has this session open.",
        );
      }),
    );
  });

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
        const latestRun = runsByOrigin(runs, "t3").at(-1);
        assert.equal(latestRun?.status, "failed");
        assert.isNull(latestRun?.startedAt);
        assert.equal(attempts.at(-1)?.status, "failed");
        assert.isNull(attempts.at(-1)?.startedAt);
        assert.equal(nodes.find((node) => node.id === latestRun?.rootNodeId)?.status, "failed");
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
    const latestRun = runsByOrigin(runs, "t3").at(-1);
    assert.equal(latestRun?.status, "failed");
    assert.isNull(latestRun?.startedAt);
    assert.equal(attempts.at(-1)?.status, "failed");
    assert.isNull(attempts.at(-1)?.startedAt);
    assert.equal(nodes.find((node) => node.id === latestRun?.rootNodeId)?.status, "failed");
    assert.equal(turnItems.findLast((item) => item.type === "error")?.title, title);
  });

describe("Regressions: Provider turn startup", () => {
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

  // The rejected input would move to a fresh native session, but another process holds the old one.
  it.effect("keeps a native thread Codex rejected while another process holds it", () => {
    let held: ReadonlySet<string> = new Set();
    const thread = Thread.ref("rejected-native-input-held");
    const nativeId = `native:codex:${thread}`;
    return Story.make({
      name: "rejected-native-input-held",
      providers: { codex: { heldNativeThreads: Effect.sync(() => held) } },
    })(
      Story.runningTurn(thread, "Baseline"),
      Story.emit(Provider.turnCompleted(thread)),
      Story.when(Thread.send(thread, "Continue using encrypted history")),
      Story.turnStarts(thread, "Continue using encrypted history"),
      Story.emit(
        Provider.turnFailed(thread, {
          code: "invalid_encrypted_content",
          message: "Encrypted content could not be verified",
        }),
      ),
      Story.runs(thread, ["completed", "failed"]),
      Story.projection(thread, () => {
        held = new Set([nativeId]);
      }),

      // No turn starts: a fresh session would split the conversation from the one held.
      Story.when(Thread.send(thread, "huh")),
      Story.runs(thread, ["completed", "failed", "failed"]),
      Story.projection(thread, ({ providerThreads, runs, turnItems }) => {
        assert.deepEqual(
          providerThreads.map((item) => item.nativeThreadRef?.nativeId),
          [nativeId],
        );
        assert.notEqual(providerThreads[0]?.status, "error");
        const refused = runsByOrigin(runs, "t3").at(-1);
        assert.isNull(refused?.startedAt);
        assert.isTrue(
          turnItems.some(
            (item) =>
              item.type === "error" &&
              item.runId === refused?.id &&
              item.failure?.code === PROVIDER_THREAD_IN_USE_FAILURE_CODE,
          ),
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
});
