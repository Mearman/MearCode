import { assert, describe, it } from "@effect/vitest";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";
import * as Calls from "../testkit/story/Calls.ts";
import * as StubAdapter from "../testkit/story/StubAdapter.ts";
import { type CommandBuilder, projectionOf } from "../testkit/story/ThreadCommands.ts";
import * as ProviderReplayHarness from "../testkit/ProviderReplayHarness.ts";
import { ClaudeProviderCapabilities } from "../src/orchestration-v2/Adapters/ClaudeAdapterSupport.ts";
import { readInheritedHandoffItems } from "../src/orchestration-v2/ContextHandoffService.ts";
import * as EffectWorker from "../src/orchestration-v2/EffectWorker.ts";
import * as EventSink from "../src/orchestration-v2/EventSink.ts";
import * as Orchestrator from "../src/orchestration-v2/Orchestrator.ts";
import type * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../src/orchestration-v2/ProviderAdapterRegistry.ts";
import {
  CheckpointId,
  CommandId,
  EventId,
  MessageId,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { runsByOrigin } from "@t3tools/shared/orchestrationV2ThreadError";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Quiescence from "@t3tools/shared/Quiescence";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

describe("Spec: Thread Fork, Side Chats & Merge Back", () => {
  const story = Story.make({ name: "thread-fork", threadGroupsEnabled: true });

  it.effect(
    "resolves an idle fork with native Provider.forkThread on first dispatch and groups both threads",
    () => {
      const parent = Thread.ref("native-fork-parent");
      const child = Thread.ref("native-fork-child");
      return story(
        Story.runningTurn(parent, "initial exploration"),
        Story.emit(Provider.assistantMessage(parent, "Explored the repo")),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(Thread.fork(parent, child, { title: "Branch experiment" })),
        Story.projection(parent, (p) => {
          assert.isNotNull(p.thread.group);
        }),
        Story.projection(child, (p) => {
          assert.isNotNull(p.thread.group);
        }),

        // First turn in the fork invokes native forkThread before startTurn.
        Story.when(Thread.send(child, "try alternative approach")),
        Story.call(Provider.forkThread, { threadId: child }),
        Story.succeed(Provider.forkThread),
        Story.turnStarts(child, "try alternative approach"),
        Story.emit(Provider.turnCompleted(child)),
        Story.runs(child, ["completed"]),
      );
    },
  );

  it.effect(
    "continues a portable fork with source history when the provider cannot fork natively",
    () => {
      const portableStory = Story.make({
        name: "portable-fork",
        providers: {
          codex: {
            driver: "codex",
            capabilities: {
              threads: { canForkThread: false, canForkFromTurn: false },
            },
          },
        },
      });
      const parent = Thread.ref("portable-parent");
      const child = Thread.ref("portable-child");
      const side = Thread.ref("portable-side");
      return portableStory(
        Story.runningTurn(parent, "base context"),
        Story.emit(Provider.assistantMessage(parent, "PARENT_DISCOVERY_42")),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(Thread.fork(parent, child, { title: "Portable fork" })),
        Story.when(Thread.send(child, "build on discovery")),

        // No Provider.forkThread call; startTurn carries the source thread's history inline and
        // points omitted items at the fork, which still shows them once the source is deleted.
        Story.turnStarts(
          child,
          /t3_thread_read\(\{threadId:"thread:portable-child"[\s\S]*PARENT_DISCOVERY_42[\s\S]*build on discovery/,
        ),
        Story.emit(Provider.turnCompleted(child)),
        Story.runs(child, ["completed"]),

        // A side chat does not show its parent's items, so they are read through the parent.
        Story.when(Thread.fork(parent, side, { sideChat: true })),
        Story.when(Thread.send(side, "side question")),
        Story.turnStarts(
          side,
          /t3_thread_read\(\{threadId:"thread:portable-parent"[\s\S]*PARENT_DISCOVERY_42[\s\S]*side question/,
        ),
      );
    },
  );

  it.effect("a side chat in a new fork lists every short command that fits its digest", () => {
    const parent = Thread.ref("side-digest-parent");
    const child = Thread.ref("side-digest-child");
    const side = Thread.ref("side-digest-side");
    return story(
      Story.runningTurn(parent, "run every step"),
      ...Array.from({ length: 257 }, (_, index) =>
        Story.emit(
          Provider.commandItem(parent, {
            id: `side-digest-${index}`,
            command: `step ${index}`,
            status: "completed",
          }),
        ),
      ),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.fork(parent, child, { title: "Fork" })),
      Story.when(Thread.send(child, "keep going")),
      Story.call(Provider.forkThread, { threadId: child }),
      Story.succeed(Provider.forkThread),
      Story.turnStarts(child, "keep going"),
      // The fork has no finished run yet, so the side chat reads what the fork inherited.
      Story.when(Thread.fork(child, side, { sideChat: true })),
      Story.when(Thread.send(side, "side question")),
      Story.turnStarts(side, /- Command: step 0\n[\s\S]*step 256\n[\s\S]*side question/),
    );
  });

  it.effect("leaves PR watching on the parent when a thread is forked", () => {
    const parent = Thread.ref("fork-pr-parent");
    const child = Thread.ref("fork-pr-child");
    return story(
      Story.when(Thread.create(parent)),
      Story.when(Thread.watchPr(parent, 99)),
      Story.when(Thread.send(parent, "work on PR")),
      Story.turnStarts(parent, "work on PR"),
      Story.emit(Provider.turnCompleted(parent)),

      Story.when(Thread.fork(parent, child, { title: "Fork without watch" })),
      Story.projection(parent, (p) => {
        const watched = (p.thread.pullRequests ?? []).filter((link) => link.watch !== undefined);
        assert.equal(watched.length, 1);
      }),
      Story.projection(child, (p) => {
        const watched = (p.thread.pullRequests ?? []).filter((link) => link.watch !== undefined);
        assert.deepEqual(watched, []);
      }),
    );
  });

  it.effect(
    "closes only unused side chats, cascades parent deletion, and refuses forks of deleted parents",
    () => {
      const parent = Thread.ref("side-chat-parent");
      const unused = Thread.ref("side-chat-unused");
      const used = Thread.ref("side-chat-used");
      const orphan = Thread.ref("side-chat-orphan");
      const fork = Thread.ref("side-chat-fork");
      return story(
        Story.runningTurn(parent, "parent work"),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(Thread.fork(parent, unused, { sideChat: true })),
        Story.when(Thread.fork(parent, used, { sideChat: true })),
        Story.when(Thread.send(used, "quick side question")),
        Story.call(Provider.forkThread, { threadId: used }),
        Story.succeed(Provider.forkThread),
        Story.turnStarts(used, /quick side question/),
        Story.emit(Provider.assistantMessage(used, "Side answer")),
        Story.emit(Provider.turnCompleted(used)),
        Story.when(Thread.fork(used, fork)),
        Story.projection(fork, (p) => {
          assert.deepInclude(p.thread.forkedFrom, { type: "run", threadId: used });
          assert.isTrue(p.visibleTurnItems.some((item) => item.sourceThreadId === used));
        }),

        // onlyIfUnused deletes the unused side chat and keeps the used one.
        Story.when(Thread.delete(unused, { onlyIfUnused: true })),
        Story.when(Thread.delete(used, { onlyIfUnused: true })),
        Story.projection(unused, (p) => assert.isNotNull(p.thread.deletedAt)),
        Story.projection(used, (p) => assert.isNull(p.thread.deletedAt)),

        // Deleting the parent cascades deletion to its side chats, unloads both threads, and refuses new forks.
        Story.when(Thread.delete(parent)),
        Story.call(Provider.unloadThread, { threadId: parent }),
        Story.succeed(Provider.unloadThread),
        Story.call(Provider.unloadThread, { threadId: used }),
        Story.succeed(Provider.unloadThread),
        Story.projection(used, (p) => assert.isNotNull(p.thread.deletedAt)),
        Story.projection(fork, (p) => assert.isNull(p.thread.deletedAt)),
        Story.when(Thread.fork(parent, orphan, { sideChat: true })),
        Story.rejected("OrchestratorDispatchError", /was deleted/),
      );
    },
  );

  it.effect(
    "archives and stops side chats when the parent archives, and restores only those on unarchive",
    () => {
      const parent = Thread.ref("archive-parent");
      const side = Thread.ref("archive-side");
      const archivedEarlier = Thread.ref("archive-earlier");
      return story(
        Story.runningTurn(parent, "parent work"),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(Thread.fork(parent, side, { sideChat: true })),
        Story.when(Thread.fork(parent, archivedEarlier, { sideChat: true })),
        Story.when(Thread.archive(archivedEarlier)),
        Story.advance("1 second"),

        Story.when(Thread.send(side, "long side run")),
        Story.call(Provider.forkThread, { threadId: side }),
        Story.succeed(Provider.forkThread),
        Story.turnStarts(side, /long side run/),
        Story.when(Thread.queue(side, "queued side follow-up")),

        // Archiving parent interrupts, cancels queued work, detaches sessions, and archives its active side chat.
        Story.when(Thread.archive(parent)),
        Story.call(Provider.interruptTurn, { threadId: side }),
        Story.succeed(Provider.interruptTurn),
        Story.call(Provider.unloadThread, { threadId: parent }),
        Story.succeed(Provider.unloadThread),
        Story.call(Provider.unloadThread, { threadId: side }),
        Story.succeed(Provider.unloadThread),
        Story.projection(side, (p) => {
          assert.isNotNull(p.thread.archivedAt);
          assert.equal(p.runs[1]?.status, "cancelled");
          assert.isEmpty(p.providerSessions);
        }),

        // Unarchiving parent restores the cascaded side chat without reopening one archived earlier.
        Story.when(Thread.unarchive(parent)),
        Story.projection(side, (p) => assert.isNull(p.thread.archivedAt)),
        Story.projection(archivedEarlier, (p) => assert.isNotNull(p.thread.archivedAt)),
      );
    },
  );

  it.effect(
    "merges a fork's delta back into the parent's next turn and refuses conflicting pending merges",
    () => {
      const parent = Thread.ref("merge-parent");
      const fork = Thread.ref("merge-fork");
      const sibling = Thread.ref("merge-sibling");
      return story(
        Story.runningTurn(parent, "start feature"),
        Story.emit(Provider.assistantMessage(parent, "Base implementation")),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(Thread.fork(parent, fork, { title: "Spike A" })),
        Story.when(Thread.fork(parent, sibling, { title: "Spike B" })),
        Story.when(Thread.send(fork, "prototype optimization")),
        Story.call(Provider.forkThread, { threadId: fork }),
        Story.succeed(Provider.forkThread),
        Story.turnStarts(fork, "prototype optimization"),
        Story.emit(Provider.assistantMessage(fork, "FORK_BENCHMARK_2X_FASTER")),
        Story.emit(Provider.turnCompleted(fork)),

        Story.when(Thread.send(sibling, "second prototype")),
        Story.call(Provider.forkThread, { threadId: sibling }),
        Story.succeed(Provider.forkThread),
        Story.turnStarts(sibling, "second prototype"),
        Story.emit(Provider.assistantMessage(sibling, "SIBLING_RESULT")),
        Story.emit(Provider.turnCompleted(sibling)),

        // Queue fork's merge-back; a second sibling cannot merge until the pending transfer is consumed.
        Story.when(Thread.mergeBack(fork, parent)),
        Story.when(Thread.mergeBack(sibling, parent)),
        Story.rejected("OrchestratorDispatchError", /already has pending context/),

        // Parent's next turn consumes the merged delta once; subsequent turns do not re-inject it.
        Story.when(Thread.send(parent, "apply merged findings")),
        Story.turnStarts(parent, /FORK_BENCHMARK_2X_FASTER[\s\S]*apply merged findings/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(Thread.send(parent, "follow up without re-merge")),
        Story.turnStarts(parent, "follow up without re-merge"),
        Story.emit(Provider.turnCompleted(parent)),
      );
    },
  );

  it.effect(
    "keeps a fork's inherited history visible after the source rolls back, and excludes turns rewound before the fork",
    () => {
      const source = Thread.ref("fork-rollback-source");
      const forkBeforeRollback = Thread.ref("fork-before-rollback");
      const forkAfterRollback = Thread.ref("fork-after-rollback");
      const visibleAssistantTexts = (
        items: ReadonlyArray<{ readonly item: { readonly type: string; readonly text?: string } }>,
      ) =>
        items.flatMap(({ item }) =>
          item.type === "assistant_message" && typeof item.text === "string" ? [item.text] : [],
        );
      return story(
        Story.runningTurn(source, "turn 1"),
        Story.emit(Provider.assistantMessage(source, "Keep me")),
        Story.emit(Provider.turnCompleted(source)),

        Story.when(Thread.send(source, "turn 2")),
        Story.turnStarts(source, "turn 2"),
        Story.emit(Provider.assistantMessage(source, "Will be rewound")),
        Story.emit(Provider.turnCompleted(source)),

        // Fork while turn 2 is still active on the source.
        Story.when(Thread.fork(source, forkBeforeRollback, { title: "Before rollback" })),
        Story.projection(forkBeforeRollback, (p) => {
          assert.deepEqual(visibleAssistantTexts(p.visibleTurnItems), [
            "Keep me",
            "Will be rewound",
          ]);
        }),

        // Rewind source back to turn 1. The earlier fork keeps turn 2; a later fork excludes it.
        Story.when(Thread.rollback(source, 1, { restoreFiles: false })),
        Story.call(Provider.rollbackThread, { threadId: source }),
        Story.succeed(Provider.rollbackThread),

        Story.projection(source, (p) => {
          assert.deepEqual(visibleAssistantTexts(p.visibleTurnItems), ["Keep me"]);
        }),
        Story.projection(forkBeforeRollback, (p) => {
          assert.deepEqual(visibleAssistantTexts(p.visibleTurnItems), [
            "Keep me",
            "Will be rewound",
          ]);
        }),

        Story.when(Thread.fork(source, forkAfterRollback, { title: "After rollback" })),
        Story.projection(forkAfterRollback, (p) => {
          assert.deepEqual(visibleAssistantTexts(p.visibleTurnItems), ["Keep me"]);
        }),
      );
    },
  );
});

describe("Regressions: Fork Recovery", () => {
  const codexModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
  const story = Story.make({
    name: "fork-regressions",
    defaultModel: codexModel,
    providers: { codex: { driver: "codex" } },
  });

  it.effect(
    "[#27709] falls back to a fresh session with source history when native forkThread fails",
    () => {
      const parent = Thread.ref("fork-fallback-parent");
      const child = Thread.ref("fork-fallback-child");
      return story(
        Story.runningTurn(parent, "gather requirements"),
        Story.emit(Provider.assistantMessage(parent, "REQUIREMENT_ALPHA")),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(Thread.fork(parent, child, { title: "Resilient fork" })),
        Story.when(Thread.send(child, "implement alpha")),

        // Native fork fails across all retries because the source session is gone; server falls back with inline history.
        ...Array.from({ length: 4 }, () => [
          Story.call(Provider.forkThread, { threadId: child }),
          Story.fail(Provider.forkThread, Provider.forkError("native session expired")),
          Story.advance("1 second"),
        ]).flat(),
        Story.call(Provider.forkThread, { threadId: child }),
        Story.fail(Provider.forkThread, Provider.forkError("native session expired")),
        Story.turnStarts(child, /REQUIREMENT_ALPHA[\s\S]*implement alpha/),
        Story.emit(Provider.turnCompleted(child)),
        Story.runs(child, ["completed"]),
      );
    },
  );
});

/** Forks `targetThreadId` from the last T3 run of `sourceThreadId`, whatever its status. */
const forkFromLastRun = (sourceThreadId: ThreadId, targetThreadId: ThreadId): CommandBuilder => ({
  _tag: "CommandBuilder",
  label: `thread.fork from the last run (${sourceThreadId} → ${targetThreadId})`,
  threadId: targetThreadId,
  peerId: sourceThreadId,
  build: Effect.fn("ThreadFork.story.forkFromLastRun")(function* (ctx, target, source) {
    const { runs } = yield* projectionOf(ctx.orchestrator, source);
    const last = runsByOrigin(runs, "t3").at(-1)!;
    return {
      type: "thread.fork" as const,
      commandId: ctx.nextCommandId("fork-last-run"),
      sourceThreadId: source,
      targetThreadId: target,
      sourcePoint: { type: "run" as const, runId: last.id },
      createdBy: "user" as const,
      creationSource: "web" as const,
    };
  }),
});

const SIDE_CHAT_QUESTION = "What is the main thread doing?";
const MAIN_MARKERS = ["MAIN_ONE", "MAIN_TWO", "MAIN_THREE"];

/** The history a fork of a refused run is sent, from its full-thread summary handoff. */
const summaryOf = (projection: OrchestrationV2ThreadProjection) =>
  projection.contextHandoffs.find((handoff) => handoff.strategy === "full_thread_summary")
    ?.summaryText ?? "";

describe("Fork: latest stable and side-chat fork history", () => {
  const story = Story.make({ name: "fork-history" });

  it.effect("a latest stable fork with no completed run still fails", () => {
    const parent = Thread.ref("no-stable-fork-parent");
    const child = Thread.ref("no-stable-fork-child");
    return story(
      Story.when(Thread.create(parent)),
      Story.when(Thread.send(parent, "REFUSED_MARKER")),
      Story.call(Provider.startTurn, { threadId: parent }),
      Story.fail(
        Provider.startTurn,
        Provider.startError("rate limit exceeded", { refusedBeforePrompt: true }),
      ),
      Story.runs(parent, ["failed"]),
      Story.when(Thread.fork(parent, child)),
      Story.rejected("OrchestratorDispatchError", /No stable source run was found/),
    );
  });

  it.effect("a fork of a side chat leaves out runs reverted before it first ran", () => {
    const main = Thread.ref("reverted-main");
    const side = Thread.ref("reverted-side-chat");
    const fork = Thread.ref("reverted-fork");
    return story(
      Story.runningTurn(main, "MAIN_ONE"),
      Story.emit(Provider.turnCompleted(main)),
      Story.when(Thread.send(main, "MAIN_TWO")),
      Story.turnStarts(main, "MAIN_TWO"),
      Story.emit(Provider.turnCompleted(main)),
      Story.when(Thread.send(main, "MAIN_THREE")),
      Story.turnStarts(main, "MAIN_THREE"),
      Story.emit(Provider.turnCompleted(main)),

      Story.when(Thread.fork(main, side, { sideChat: true })),
      Story.advance("1 second"),
      // The main thread reverts its last two runs before the side chat first runs.
      Story.when(Thread.rollback(main, 1, { restoreFiles: false })),
      Story.call(Provider.rollbackThread, { threadId: main }),
      Story.succeed(Provider.rollbackThread),
      Story.advance("1 second"),

      Story.when(Thread.send(side, SIDE_CHAT_QUESTION)),
      Story.call(Provider.startTurn, { threadId: side }),
      Story.fail(
        Provider.startTurn,
        Provider.startError("rate limit exceeded", { refusedBeforePrompt: true }),
      ),

      Story.when(forkFromLastRun(side, fork)),
      Story.when(Thread.send(fork, SIDE_CHAT_QUESTION)),
      Story.projection(fork, (p) => {
        const history = summaryOf(p);
        assert.include(history, "MAIN_ONE");
        assert.notInclude(history, "MAIN_TWO");
        assert.notInclude(history, "MAIN_THREE");
      }),
      // The provider is sent the same history.
      Story.turnStarts(fork, /^(?![\s\S]*MAIN_T(?:WO|HREE))[\s\S]*MAIN_ONE/),
    );
  });

  it.effect("forks below a side chat keep the main history it was opened with", () => {
    const main = Thread.ref("nested-main");
    const side = Thread.ref("nested-side-chat");
    const fork = Thread.ref("nested-fork");
    const forkOfFork = Thread.ref("nested-fork-of-fork");
    const expected = [...MAIN_MARKERS, "- User: MAIN_AFTER_OPENING", SIDE_CHAT_QUESTION];
    const assertCarries = (history: string) => {
      const found = expected.map((text) => history.indexOf(text));
      assert.notInclude(found, -1, history);
      assert.deepEqual(
        found,
        found.toSorted((a, b) => a - b),
      );
      assert.notInclude(history, "You are in a side chat");
    };
    const carriesInOrder = new RegExp(
      `^(?![\\s\\S]*You are in a side chat)[\\s\\S]*${expected
        .map((text) => text.replaceAll("?", "\\?"))
        .join("[\\s\\S]*")}`,
    );
    return story(
      Story.runningTurn(main, "MAIN_ONE"),
      Story.emit(Provider.turnCompleted(main)),
      Story.when(Thread.send(main, "MAIN_TWO")),
      Story.turnStarts(main, "MAIN_TWO"),
      Story.emit(Provider.turnCompleted(main)),
      Story.when(Thread.send(main, "MAIN_THREE")),
      Story.turnStarts(main, "MAIN_THREE"),
      Story.emit(Provider.turnCompleted(main)),

      Story.when(Thread.fork(main, side, { sideChat: true })),
      // Only the side chat's digest records what the main thread did after it was opened.
      Story.when(Thread.send(main, "MAIN_AFTER_OPENING")),
      Story.turnStarts(main, "MAIN_AFTER_OPENING"),
      Story.when(Thread.send(side, SIDE_CHAT_QUESTION)),
      Story.call(Provider.forkThread, { threadId: side }),
      Story.succeed(Provider.forkThread),
      Story.turnStarts(side, /MAIN_AFTER_OPENING/),
      Story.emit(Provider.turnCompleted(side)),
      Story.emit(Provider.turnCompleted(main)),
      Story.advance("1 second"),

      // Reverting the main thread afterwards takes nothing from the side chat's session.
      Story.when(Thread.rollback(main, 1, { restoreFiles: false })),
      Story.call(Provider.rollbackThread, { threadId: main }),
      Story.succeed(Provider.rollbackThread),
      Story.advance("1 second"),
      Story.when(Thread.send(side, SIDE_CHAT_QUESTION)),
      Story.call(Provider.startTurn, { threadId: side }),
      Story.fail(
        Provider.startTurn,
        Provider.startError("rate limit exceeded", { refusedBeforePrompt: true }),
      ),

      Story.when(forkFromLastRun(side, fork)),
      Story.when(Thread.send(fork, SIDE_CHAT_QUESTION)),
      Story.projection(fork, (p) => assertCarries(summaryOf(p))),
      // A fresh session for the fork is sent the same history.
      Story.call(Provider.startTurn, { threadId: fork, text: carriesInOrder }),
      Story.fail(
        Provider.startTurn,
        Provider.startError("rate limit exceeded", { refusedBeforePrompt: true }),
      ),

      Story.when(forkFromLastRun(fork, forkOfFork)),
      Story.when(Thread.send(forkOfFork, SIDE_CHAT_QUESTION)),
      Story.projection(forkOfFork, (p) => assertCarries(summaryOf(p))),
      Story.turnStarts(forkOfFork, carriesInOrder),
    );
  });

  it.effect("a fork of a side chat opened without a source run keeps the main digest", () => {
    const main = Thread.ref("unsourced-main");
    const side = Thread.ref("unsourced-side-chat");
    const fork = Thread.ref("unsourced-fork");
    const forkOfFork = Thread.ref("unsourced-fork-of-fork");
    const assertKeepsDigest = (p: OrchestrationV2ThreadProjection) => {
      const history = summaryOf(p);
      assert.include(history, "- User: MAIN_FIRST_TURN");
      assert.notInclude(history, "You are in a side chat");
    };
    return story(
      Story.runningTurn(main, "MAIN_FIRST_TURN"),
      Story.when(Thread.fork(main, side, { sideChat: true })),
      Story.when(Thread.send(side, SIDE_CHAT_QUESTION)),
      Story.call(Provider.startTurn, { threadId: side, text: /MAIN_FIRST_TURN/ }),
      Story.fail(
        Provider.startTurn,
        Provider.startError("rate limit exceeded", { refusedBeforePrompt: true }),
      ),

      Story.when(forkFromLastRun(side, fork)),
      Story.when(Thread.send(fork, SIDE_CHAT_QUESTION)),
      Story.projection(fork, assertKeepsDigest),
      Story.call(Provider.startTurn, { threadId: fork, text: /- User: MAIN_FIRST_TURN/ }),
      Story.fail(
        Provider.startTurn,
        Provider.startError("rate limit exceeded", { refusedBeforePrompt: true }),
      ),

      Story.when(forkFromLastRun(fork, forkOfFork)),
      Story.when(Thread.send(forkOfFork, SIDE_CHAT_QUESTION)),
      Story.projection(forkOfFork, assertKeepsDigest),
      Story.turnStarts(forkOfFork, /- User: MAIN_FIRST_TURN/),
    );
  });
});

/**
 * Runs read back from a Claude transcript reach the server only through `ClaudeSessionSync`, and no story step writes run events, so these cases write the events it writes (and, for side-chat history, the run updates a revert or a refused send leaves) and stop at dispatch: the effect worker never runs and the stub provider is never called.
 */
describe("Fork: history written at dispatch, across transcript runs and side chats", () => {
  const driver = ProviderDriverKind.make("codex");
  const instanceId = ProviderInstanceId.make("codex");
  const modelSelection = { instanceId, model: "test-model" };
  const quiescence = Quiescence.makeController();
  const layerWith = (
    name: string,
    options: Pick<ProviderReplayHarness.ProviderReplayLayerOptions, "wrapProjectionStore"> = {},
  ) =>
    ProviderReplayHarness.layerWithRegistry(
      { name },
      ProviderAdapterRegistry.layerFromAdapters([
        StubAdapter.make({
          key: "codex",
          config: {},
          calls: Calls.make(quiescence.tracker),
          turns: new Map(),
        }),
      ]),
      { ...options, runEffectWorker: false },
    ).pipe(Layer.provide(Layer.succeed(Quiescence.Quiescence, quiescence.tracker)));
  const layer = layerWith("fork-transcript-runs");

  const createParent = Effect.fn("createParent")(function* (threadId: ThreadId) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${threadId}:create`),
      threadId,
      projectId: ProjectId.make("side-chat-project"),
      title: "Side chat parent",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
  });

  /** Writes a run with one user message, as a T3 run or as `ClaudeSessionSync` records a transcript run. */
  const writeParentRun = Effect.fn("writeParentRun")(function* (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly ordinal: number;
    readonly status: "completed" | "failed" | "running";
    readonly text: string;
    /** A checkpointed run on a native provider thread, which `latest_stable` forks start from. */
    readonly stable?: boolean;
    /** A run read back from the provider's transcript: a native provider thread and no checkpoint. */
    readonly transcript?: boolean;
  }) {
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const messageId = MessageId.make(`${input.runId}:message`);
    const providerThreadId =
      input.stable === true || input.transcript === true
        ? ProviderThreadId.make(`${input.runId}:provider-thread`)
        : null;
    // A refused run never finished preparing its new worktree.
    const setupUnfinished = input.status === "failed";
    yield* eventSink.write({
      events: [
        ...(providerThreadId === null
          ? []
          : [
              {
                id: EventId.make(`${input.runId}:provider-thread`),
                type: "provider-thread.updated" as const,
                threadId: input.threadId,
                occurredAt: now,
                payload: {
                  id: providerThreadId,
                  driver,
                  providerInstanceId: instanceId,
                  providerSessionId: null,
                  appThreadId: input.threadId,
                  ownerNodeId: null,
                  nativeThreadRef: {
                    driver,
                    nativeId: `${input.runId}:native`,
                    strength: "strong" as const,
                  },
                  nativeConversationHeadRef: null,
                  status: "idle" as const,
                  firstRunOrdinal: input.ordinal,
                  lastRunOrdinal: input.ordinal,
                  handoffIds: [],
                  forkedFrom: null,
                  createdAt: now,
                  updatedAt: now,
                },
              },
            ]),
        {
          id: EventId.make(`${input.runId}:created`),
          type: "run.created",
          threadId: input.threadId,
          runId: input.runId,
          occurredAt: now,
          payload: {
            id: input.runId,
            threadId: input.threadId,
            ordinal: input.ordinal,
            providerInstanceId: instanceId,
            modelSelection,
            providerThreadId,
            userMessageId: messageId,
            rootNodeId: null,
            activeAttemptId: null,
            status: input.status,
            queuePosition: null,
            requestedAt: now,
            startedAt: setupUnfinished ? null : now,
            completedAt: input.status === "running" ? null : now,
            checkpointId:
              input.stable === true ? CheckpointId.make(`${input.runId}:checkpoint`) : null,
            contextHandoffId: null,
            ...(input.transcript === true
              ? {
                  nativeOrigin: {
                    kind: "claude_transcript" as const,
                    nativeSessionId: `${input.runId}:native`,
                    promptUuid: `${input.runId}:prompt`,
                  },
                }
              : {}),
            ...(setupUnfinished
              ? { workspacePreparation: { type: "worktree" as const, baseRef: "main" } }
              : {}),
          },
        },
        {
          id: EventId.make(`${input.runId}:item`),
          type: "turn-item.updated",
          threadId: input.threadId,
          runId: input.runId,
          occurredAt: now,
          payload: {
            id: TurnItemId.make(`${input.runId}:item`),
            threadId: input.threadId,
            runId: input.runId,
            nodeId: null,
            providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: input.ordinal * 100,
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "user_message",
            createdBy: "user",
            creationSource: "web",
            inputIntent: "turn_start",
            messageId,
            text: input.text,
            attachments: [],
          },
        },
      ],
    });
  });

  const forkLatestStable = Effect.fn("forkLatestStable")(function* (input: {
    readonly commandId: string;
    readonly sourceThreadId: ThreadId;
    readonly targetThreadId: ThreadId;
    readonly sideChat?: boolean;
  }) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    return yield* orchestrator.dispatch({
      type: "thread.fork",
      commandId: CommandId.make(input.commandId),
      sourceThreadId: input.sourceThreadId,
      targetThreadId: input.targetThreadId,
      sourcePoint: { type: "latest_stable" },
      ...(input.sideChat === true ? { sideChat: true } : {}),
      createdBy: "user",
      creationSource: "web",
    });
  });

  it.effect(
    "a latest stable fork skips a refused run and starts from the last transcript run",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const parentId = ThreadId.make("transcript-fork-parent");
        const forkId = ThreadId.make("transcript-fork-child");
        yield* createParent(parentId);
        yield* writeParentRun({
          threadId: parentId,
          runId: RunId.make("transcript-fork-run-1"),
          ordinal: 1,
          status: "completed",
          text: "FIRST_TRANSCRIPT_MARKER",
          transcript: true,
        });
        yield* writeParentRun({
          threadId: parentId,
          runId: RunId.make("transcript-fork-run-2"),
          ordinal: 2,
          status: "completed",
          text: "LAST_TRANSCRIPT_MARKER",
          transcript: true,
        });
        yield* writeParentRun({
          threadId: parentId,
          runId: RunId.make("transcript-fork-refused"),
          ordinal: 3,
          status: "failed",
          text: "REFUSED_MARKER",
        });
        yield* forkLatestStable({
          commandId: "transcript-fork",
          sourceThreadId: parentId,
          targetThreadId: forkId,
        });
        const forked = yield* orchestrator.getThreadProjection(forkId);
        assert.deepEqual(forked.thread.forkedFrom, {
          type: "run",
          threadId: parentId,
          runId: RunId.make("transcript-fork-run-2"),
        });
      }).pipe(Effect.provide(layer)),
  );

  it.effect.each([
    { name: "a newer transcript run", transcriptOrdinal: 2, expected: "ordering-transcript" },
    { name: "a newer checkpointed run", transcriptOrdinal: 1, expected: "ordering-checkpointed" },
  ] as const)("latest stable picks by ordinal across origins: $name wins", (variant) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const parentId = ThreadId.make(`ordering-parent-${variant.expected}`);
      const forkId = ThreadId.make(`ordering-child-${variant.expected}`);
      yield* createParent(parentId);
      const checkpointedOrdinal = variant.transcriptOrdinal === 2 ? 1 : 2;
      yield* writeParentRun({
        threadId: parentId,
        runId: RunId.make("ordering-checkpointed"),
        ordinal: checkpointedOrdinal,
        status: "completed",
        text: "CHECKPOINTED",
        stable: true,
      });
      yield* writeParentRun({
        threadId: parentId,
        runId: RunId.make("ordering-transcript"),
        ordinal: variant.transcriptOrdinal,
        status: "completed",
        text: "TRANSCRIPT",
        transcript: true,
      });
      yield* forkLatestStable({
        commandId: `ordering-fork-${variant.expected}`,
        sourceThreadId: parentId,
        targetThreadId: forkId,
      });
      const forked = yield* orchestrator.getThreadProjection(forkId);
      assert.deepEqual(forked.thread.forkedFrom, {
        type: "run",
        threadId: parentId,
        runId: RunId.make(variant.expected),
      });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("merge back from latest stable starts from a transcript run", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const parentId = ThreadId.make("transcript-merge-parent");
      const forkId = ThreadId.make("transcript-merge-child");
      yield* createParent(parentId);
      yield* writeParentRun({
        threadId: parentId,
        runId: RunId.make("transcript-merge-parent-run"),
        ordinal: 1,
        status: "completed",
        text: "PARENT",
        stable: true,
      });
      yield* forkLatestStable({
        commandId: "transcript-merge-fork",
        sourceThreadId: parentId,
        targetThreadId: forkId,
      });
      yield* writeParentRun({
        threadId: forkId,
        runId: RunId.make("transcript-merge-transcript"),
        ordinal: 1,
        status: "completed",
        text: "TRANSCRIPT",
        transcript: true,
      });
      yield* writeParentRun({
        threadId: forkId,
        runId: RunId.make("transcript-merge-refused"),
        ordinal: 2,
        status: "failed",
        text: "REFUSED",
      });
      yield* orchestrator.dispatch({
        type: "thread.merge_back",
        commandId: CommandId.make("transcript-merge-back"),
        sourceThreadId: forkId,
        targetThreadId: parentId,
        sourcePoint: { type: "latest_stable" },
        createdBy: "user",
        creationSource: "web",
      });
      const parent = yield* orchestrator.getThreadProjection(parentId);
      const merge = parent.contextTransfers.find((transfer) => transfer.type === "merge_back");
      assert.equal(merge?.status, "pending");
      assert.equal(merge?.sourcePoint.runId, RunId.make("transcript-merge-transcript"));
    }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "a side chat of a thread with only transcript runs forks natively, not from a digest",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const parentId = ThreadId.make("transcript-side-parent");
        const sideChatId = ThreadId.make("transcript-side-chat");
        yield* createParent(parentId);
        yield* writeParentRun({
          threadId: parentId,
          runId: RunId.make("transcript-side-run"),
          ordinal: 1,
          status: "completed",
          text: "TRANSCRIPT",
          transcript: true,
        });
        yield* forkLatestStable({
          commandId: "transcript-side-chat-fork",
          sourceThreadId: parentId,
          targetThreadId: sideChatId,
          sideChat: true,
        });
        const sideChat = yield* orchestrator.getThreadProjection(sideChatId);
        assert.deepEqual(sideChat.thread.forkedFrom, {
          type: "run",
          threadId: parentId,
          runId: RunId.make("transcript-side-run"),
        });
      }).pipe(Effect.provide(layer)),
  );

  const askSideChat = Effect.fn("askSideChat")(function* (threadId: ThreadId, commandId: string) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(commandId),
      threadId,
      messageId: MessageId.make(commandId),
      text: SIDE_CHAT_QUESTION,
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
  });

  /** Leaves a run as a revert (`rolled_back`) or a refused send (`failed`) does. */
  const endRun = Effect.fn("endRun")(function* (
    threadId: ThreadId,
    runId: RunId,
    status: "failed" | "rolled_back",
  ) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const run = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
      (candidate) => candidate.id === runId,
    )!;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`${runId}:${status}`),
          type: "run.updated",
          threadId,
          runId,
          occurredAt: now,
          payload: { ...run, status, completedAt: now },
        },
      ],
    });
  });

  /** Forks `sourceThreadId` from its refused last run and returns the history the fork is sent. */
  const forkRefusedRun = Effect.fn("forkRefusedRun")(function* (
    sourceThreadId: ThreadId,
    targetThreadId: ThreadId,
  ) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const run = runsByOrigin(
      (yield* orchestrator.getThreadProjection(sourceThreadId)).runs,
      "t3",
    ).at(-1)!;
    yield* endRun(sourceThreadId, run.id, "failed");
    yield* orchestrator.dispatch({
      type: "thread.fork",
      commandId: CommandId.make(`${targetThreadId}:fork`),
      sourceThreadId,
      targetThreadId,
      sourcePoint: { type: "run", runId: run.id },
      createdBy: "user",
      creationSource: "web",
    });
    yield* askSideChat(targetThreadId, `${targetThreadId}:message`);
    return summaryOf(yield* orchestrator.getThreadProjection(targetThreadId));
  });

  /** A main thread of three stable runs, one per marker. */
  const createMainThread = Effect.fn("createMainThread")(function* (threadId: ThreadId) {
    yield* createParent(threadId);
    for (const [index, text] of MAIN_MARKERS.entries()) {
      yield* writeParentRun({
        threadId,
        runId: RunId.make(`${threadId}:run-${index + 1}`),
        ordinal: index + 1,
        status: "completed",
        text,
        stable: true,
      });
    }
  });

  it.effect("forks below a side chat keep the main history it was opened with", () => {
    let projectionStore: ProjectionStore.ProjectionStoreV2Shape;
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const mainId = ThreadId.make("nested-main");
      const sideChatId = ThreadId.make("nested-side-chat");
      const forkId = ThreadId.make("nested-fork");
      yield* createMainThread(mainId);
      yield* forkLatestStable({
        commandId: "nested-open",
        sourceThreadId: mainId,
        targetThreadId: sideChatId,
        sideChat: true,
      });
      // Only the side chat's digest records what the main thread did after it was opened.
      yield* writeParentRun({
        threadId: mainId,
        runId: RunId.make("nested-main:run-4"),
        ordinal: 4,
        status: "running",
        text: "MAIN_AFTER_OPENING",
      });
      yield* askSideChat(sideChatId, "nested-question");
      yield* TestClock.adjust("1 second");
      // Reverting the main thread afterwards takes nothing from the side chat's session.
      for (const ordinal of [2, 3, 4]) {
        yield* endRun(mainId, RunId.make(`nested-main:run-${ordinal}`), "rolled_back");
      }
      yield* TestClock.adjust("1 second");
      yield* askSideChat(sideChatId, "nested-followup");
      const expected = [...MAIN_MARKERS, "- User: MAIN_AFTER_OPENING", SIDE_CHAT_QUESTION];
      const assertCarries = (history: string) => {
        const found = expected.map((text) => history.indexOf(text));
        assert.notInclude(found, -1, history);
        assert.deepEqual(
          found,
          found.toSorted((a, b) => a - b),
        );
        assert.notInclude(history, "You are in a side chat");
      };

      assertCarries(yield* forkRefusedRun(sideChatId, forkId));
      assertCarries(yield* forkRefusedRun(forkId, ThreadId.make("nested-fork-of-fork")));

      const texts = (thread: ThreadId) =>
        orchestrator.getThreadProjection(thread).pipe(
          Effect.flatMap((projection) =>
            readInheritedHandoffItems(projectionStore, projection.thread),
          ),
          Effect.map((items) =>
            items.flatMap((item) =>
              "type" in item && item.type === "user_message" ? [item.text] : [],
            ),
          ),
        );
      // A fresh session for the fork gets the same. A side chat inherits the main runs it was opened with as rows, and reverting them after its first run takes none away.
      assert.includeMembers(yield* texts(forkId), MAIN_MARKERS);
      assert.deepEqual(yield* texts(sideChatId), MAIN_MARKERS);
    }).pipe(
      Effect.provide(
        layerWith("fork-below-side-chat", {
          wrapProjectionStore: (store) => (projectionStore = store),
        }),
      ),
    );
  });
});

/**
 * The source's only completed run was read back from a transcript and a later run was refused, so a `latest_stable` fork starts from the transcript run; the native fork fails `forkFailures` times. The transcript run is written as `ClaudeSessionSync` writes it, which no story step can do.
 */
const runLatestStableForkPastRefusedRun = Effect.fn("runLatestStableForkPastRefusedRun")(function* (
  forkFailures: number,
) {
  const driver = ProviderDriverKind.make("claudeAgent");
  const instanceId = ProviderInstanceId.make("claudeAgent");
  const modelSelection = { instanceId, model: "test-model" };
  const started = Deferred.makeUnsafe<ProviderAdapter.ProviderAdapterTurnInput>();
  let forkCalls = 0;
  const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(ClaudeProviderCapabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: Effect.fn("openSession")(function* (input) {
      const now = yield* DateTime.now;
      return {
        instanceId,
        driver,
        providerSessionId: input.providerSessionId,
        providerSession: {
          id: input.providerSessionId,
          driver,
          providerInstanceId: instanceId,
          status: "ready",
          cwd: "/tmp/fork-missing-native-source",
          model: modelSelection.model,
          capabilities: ClaudeProviderCapabilities,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        },
        events: Stream.never,
        ensureThread: ({ threadId, existingProviderThread }) =>
          Effect.succeed({
            ...existingProviderThread!,
            appThreadId: threadId,
            nativeThreadRef: { driver, nativeId: "native-fresh-fork", strength: "strong" },
            status: "idle",
            updatedAt: now,
          }),
        resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
        startTurn: (turn) => Deferred.succeed(started, turn).pipe(Effect.asVoid),
        steerTurn: () => Effect.void,
        interruptTurn: () => Effect.void,
        respondToRuntimeRequest: () => Effect.void,
        readThreadSnapshot: () => Effect.die("unused"),
        rollbackThread: () => Effect.die("unused"),
        forkThread: ({ sourceProviderThread, targetThreadId }) =>
          ++forkCalls <= forkFailures
            ? Effect.fail(
                new ProviderAdapter.ProviderAdapterForkThreadError({
                  driver,
                  providerThreadId: sourceProviderThread.id,
                  cause: "Session not found: native-deleted-source",
                }),
              )
            : Effect.succeed({
                ...sourceProviderThread,
                appThreadId: targetThreadId,
                nativeThreadRef: { driver, nativeId: "native-forked", strength: "strong" },
                updatedAt: now,
              }),
      } satisfies ProviderAdapter.ProviderAdapterSessionRuntime;
    }),
  };
  return yield* Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const now = yield* DateTime.now;
    const sourceThreadId = ThreadId.make("fork-missing-source");
    const targetThreadId = ThreadId.make("fork-missing-target");
    const providerThreadId = ProviderThreadId.make("fork-missing-native-thread");
    const sourceRunId = RunId.make("fork-missing-source-run");
    const userMessageId = MessageId.make("fork-missing-source-message");

    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("fork-missing-create-source"),
      threadId: sourceThreadId,
      projectId: ProjectId.make("fork-missing-project"),
      title: "Fork missing source",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("fork-missing-provider-thread"),
          type: "provider-thread.updated",
          threadId: sourceThreadId,
          occurredAt: now,
          payload: {
            id: providerThreadId,
            driver,
            providerInstanceId: instanceId,
            providerSessionId: null,
            appThreadId: sourceThreadId,
            ownerNodeId: null,
            nativeThreadRef: { driver, nativeId: "native-deleted-source", strength: "strong" },
            nativeConversationHeadRef: null,
            status: "idle",
            firstRunOrdinal: 1,
            lastRunOrdinal: 1,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          },
        },
        {
          id: EventId.make("fork-missing-source-run"),
          type: "run.created",
          threadId: sourceThreadId,
          runId: sourceRunId,
          occurredAt: now,
          payload: {
            id: sourceRunId,
            threadId: sourceThreadId,
            ordinal: 1,
            providerInstanceId: instanceId,
            modelSelection,
            providerThreadId,
            userMessageId,
            rootNodeId: null,
            activeAttemptId: null,
            status: "completed",
            queuePosition: null,
            requestedAt: now,
            startedAt: now,
            completedAt: now,
            checkpointId: null,
            contextHandoffId: null,
            nativeOrigin: {
              kind: "claude_transcript",
              nativeSessionId: "native-deleted-source",
              promptUuid: "fork-missing-prompt",
            },
          },
        },
        {
          id: EventId.make("fork-missing-refused-run"),
          type: "run.created",
          threadId: sourceThreadId,
          runId: RunId.make("fork-missing-refused-run"),
          occurredAt: now,
          payload: {
            id: RunId.make("fork-missing-refused-run"),
            threadId: sourceThreadId,
            ordinal: 2,
            providerInstanceId: instanceId,
            modelSelection,
            providerThreadId: null,
            userMessageId: MessageId.make("fork-missing-refused-message"),
            rootNodeId: null,
            activeAttemptId: null,
            status: "failed",
            queuePosition: null,
            requestedAt: now,
            startedAt: now,
            completedAt: now,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
        {
          id: EventId.make("fork-missing-user-item"),
          type: "turn-item.updated",
          threadId: sourceThreadId,
          runId: sourceRunId,
          occurredAt: now,
          payload: {
            id: TurnItemId.make("fork-missing-user-item"),
            threadId: sourceThreadId,
            runId: sourceRunId,
            nodeId: null,
            providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "user_message",
            createdBy: "user",
            creationSource: "web",
            inputIntent: "turn_start",
            messageId: userMessageId,
            text: "FORKED_SOURCE_MARKER",
            attachments: [],
          },
        },
      ],
    });
    yield* orchestrator.dispatch({
      type: "thread.fork",
      commandId: CommandId.make("fork-missing-fork"),
      sourceThreadId,
      targetThreadId,
      sourcePoint: { type: "latest_stable" },
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("fork-missing-continue"),
      threadId: targetThreadId,
      messageId: MessageId.make("fork-missing-continue"),
      text: "Continue the fork",
      attachments: [],
      modelSelection,
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    // Run every start attempt so the last one runs with willRetry false.
    for (let attempt = 0; attempt < 5; attempt++) {
      yield* worker.drain();
      yield* TestClock.adjust("1 second");
    }

    const projection = yield* orchestrator.getThreadProjection(targetThreadId);
    assert.deepEqual(
      projection.turnItems.flatMap((item) => (item.type === "error" ? [item.title] : [])),
      [],
    );
    assert.equal(projection.runs[0]?.status, "running");
    return { projection, turn: yield* Deferred.await(started), forkCalls };
  }).pipe(
    Effect.provide(
      ProviderReplayHarness.layerWithRegistry(
        { name: "fork-missing-native-source" },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        { runEffectWorker: false },
      ),
    ),
  );
});

describe("Fork: latest stable past a refused run, at turn start", () => {
  it.effect("a latest stable fork past a refused run carries the transcript history natively", () =>
    Effect.gen(function* () {
      const { projection, forkCalls } = yield* runLatestStableForkPastRefusedRun(0);
      assert.equal(forkCalls, 1);
      assert.equal(projection.contextTransfers[0]?.status, "consumed");
      assert.equal(projection.contextTransfers[0]?.resolution?.strategy, "native_fork");
      assert.deepEqual(projection.thread.forkedFrom, {
        type: "run",
        threadId: ThreadId.make("fork-missing-source"),
        runId: RunId.make("fork-missing-source-run"),
      });
    }),
  );

  it.effect("a latest stable fork past a refused run carries the transcript history portably", () =>
    Effect.gen(function* () {
      const { projection, turn } = yield* runLatestStableForkPastRefusedRun(
        Number.POSITIVE_INFINITY,
      );
      assert.equal(projection.contextTransfers[0]?.status, "resolved_portable");
      assert.include(turn.message.text, "FORKED_SOURCE_MARKER");
    }),
  );
});
