import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ScheduledTaskId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { Step } from "../testkit/story/Step.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

describe("Spec: Server Restart Continuation & Recovery", () => {
  const autoContinueStory = Story.make({
    name: "restart-continuation-on",
    continueThreadsAfterServerUpdate: true,
  });

  const noContinueStory = Story.make({
    name: "restart-continuation-off",
    continueThreadsAfterServerUpdate: false,
  });

  it.effect(
    "cancels an interrupted turn on startup and automatically continues it when enabled",
    () => {
      const t1 = Thread.ref("restart-auto");
      return autoContinueStory(
        Story.runningTurn(t1, "refactor parser"),

        // Server restarts while turn is running -> old run is cancelled, continuation turn starts.
        Story.reconcile("startup"),
        Story.turnStarts(t1),
        Story.emit(Provider.turnCompleted(t1)),

        Story.runs(t1, ["cancelled", "completed"]),
      );
    },
  );

  // regression: #63041 the scheduled retry was refused because the dropped turn had ended
  it.effect(
    "starts a continuation again after its provider turn failed with a dropped prompt",
    () => {
      const t1 = Thread.ref("restart-dropped-prompt");
      return autoContinueStory(
        Story.runningTurn(t1, "refactor parser"),
        Story.reconcile("startup"),
        Story.turnStarts(t1),
        Story.emit(
          Provider.turnFailed(t1, {
            message: "The provider timed out.",
            class: "transport_error",
            promptDropped: true,
          }),
        ),
        Story.runs(t1, ["cancelled", "failed"]),

        Story.advance("61 seconds"),
        Story.turnStarts(t1),
        Story.runs(t1, ["cancelled", "failed", "running"]),
      );
    },
  );

  it.effect("cancels an interrupted turn without continuing when continuation is disabled", () => {
    const t1 = Thread.ref("restart-disabled");
    return noContinueStory(
      Story.runningTurn(t1, "refactor parser"),

      // Server restarts with continuation disabled -> cancelled, no new startTurn.
      Story.reconcile("startup"),
      Story.runs(t1, ["cancelled"]),
    );
  });

  it.effect(
    "upgrades a cut blocking delegate_task to completionWake=always so it wakes its parent",
    () => {
      const parent = Thread.ref("cut-blocking-parent");
      const waited = Thread.ref("cut-blocking-waited");
      const asyncTask = Thread.ref("cut-blocking-async");
      return autoContinueStory(
        Story.runningTurn(parent, "coordinate tasks"),
        Story.when(
          Thread.delegate(parent, "blocking child", {
            as: waited,
            completionWake: "settled_only",
          }),
        ),
        Story.turnStarts(waited, /blocking child/),

        Story.when(
          Thread.delegate(parent, "async child", {
            as: asyncTask,
            completionWake: "always",
          }),
        ),
        Story.turnStarts(asyncTask, /async child/),

        // Restart cuts parent and both children; blocking child is upgraded to wake its parent.
        Story.reconcile("startup"),
        Story.projection(parent, (p) => {
          const waitedTask = p.subagents.find((task) => task.prompt === "blocking child");
          const asyncSub = p.subagents.find((task) => task.prompt === "async child");
          assert.equal(waitedTask?.completionWake, "always");
          assert.equal(asyncSub?.completionWake, "always");
        }),

        // Answer continuations spawned by startup recovery.
        Story.call(Provider.startTurn, { threadId: parent }),
        Story.succeed(Provider.startTurn),
        Story.call(Provider.startTurn, { threadId: waited }),
        Story.succeed(Provider.startTurn),
        Story.call(Provider.startTurn, { threadId: asyncTask }),
        Story.succeed(Provider.startTurn),
      );
    },
  );

  it.effect(
    "continues a cut run ahead of queued follow-ups, leaving queued follow-ups held",
    () => {
      const t1 = Thread.ref("restart-queued");
      return autoContinueStory(
        Story.runningTurn(t1, "first task"),
        Story.when(Thread.queue(t1, "queued follow-up")),
        Story.runs(t1, ["running", "queued"]),

        // Restart cancels run 1 and runs continuation FIRST while keeping the queued follow-up held.
        Story.reconcile("startup"),
        Story.turnStarts(t1),
        Story.emit(Provider.turnCompleted(t1)),

        Story.projection(t1, (p) => {
          const queued = p.runs.find((r) => r.status === "queued");
          assert.isDefined(queued);
          assert.isTrue(queued.queueHeld);
        }),
      );
    },
  );

  it.effect("does not continue a run the user already asked to stop before the restart", () => {
    const t1 = Thread.ref("restart-after-stop");
    return autoContinueStory(
      Story.runningTurn(t1, "stop me before restart"),
      Story.when(Thread.stop(t1)),
      Story.call(Provider.interruptTurn, { threadId: t1 }),

      // Process dies while interruptTurn is in flight; startup recovery must NOT resume the stopped run.
      Story.reconcile("startup", { abortInFlightCalls: true }),
      Story.projection(t1, (p) => {
        assert.equal(p.runs.length, 1);
        assert.notEqual(p.runs[0]?.status, "running");
      }),
    );
  });

  it.effect(
    "stops auto-continuing after 3 consecutive process losses even across 22+ minutes",
    () => {
      const t1 = Thread.ref("restart-process-loss-cap");
      return autoContinueStory(
        Story.runningTurn(t1, "long running job"),

        Story.advance("8 minutes"),
        Story.reconcile("startup"),
        Story.turnStarts(t1),
        Story.advance("8 minutes"),
        Story.reconcile("startup"),
        Story.turnStarts(t1),
        Story.advance("8 minutes"),
        Story.reconcile("startup"),
        Story.turnStarts(t1),

        // The 4th process loss exceeds the continuation cap even outside the 5m loop window.
        Story.advance("8 minutes"),
        Story.reconcile("startup"),
        Story.runs(t1, ["cancelled", "cancelled", "cancelled", "cancelled"]),
      );
    },
  );
});

describe("Spec: Provider Runtime Recovery", () => {
  const story = Story.make({
    name: "runtime-recovery",
    continueThreadsAfterServerUpdate: false,
  });

  it.effect(
    "cancels in-flight runs, expires live runtime requests, and stops persisted sessions idempotently on process loss",
    () => {
      const t1 = Thread.ref("recovery-live-request");
      let eventsAfterFirstReconcile = 0;
      return story(
        Story.runningTurn(t1, "run migration"),
        Story.emit(Provider.approvalRequest(t1, { id: "approval-lost" })),
        Story.emit(Provider.userInputRequest(t1, { id: "question-lost" })),

        Story.reconcile("startup"),
        Story.events(t1, (events) => {
          eventsAfterFirstReconcile = events.length;
        }),
        Story.reconcile("startup"),
        Story.events(t1, (events) => {
          assert.equal(events.length, eventsAfterFirstReconcile);
        }),
        Story.runs(t1, ["cancelled"]),
        Story.projection(t1, (p) => {
          const byId = new Map<string, (typeof p.runtimeRequests)[number]>(
            p.runtimeRequests.map((req) => [req.id, req]),
          );
          assert.equal(byId.get("approval-lost")?.status, "expired");
          assert.equal(byId.get("approval-lost")?.responseCapability.type, "not_resumable");
          assert.equal(byId.get("question-lost")?.status, "expired");
          assert.equal(byId.get("question-lost")?.responseCapability.type, "not_resumable");
          assert.isTrue(p.providerSessions.every((session) => session.status === "stopped"));
        }),
      );
    },
  );

  it.effect("shows a background approval where it was asked and closes it on restart", () => {
    const t1 = Thread.ref("recovery-background-approval");
    return story(
      Story.runningTurn(t1, "clean up in the background"),
      Story.when(Thread.queue(t1, "next")),
      Story.when(Thread.queue(t1, "last")),
      Story.emit(Provider.approvalRequest(t1, { id: "background", background: true })),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "next"),
      Story.projection(t1, (p) => {
        assert.equal(p.runtimeRequests[0]?.status, "pending");
        // Clients drop a new item that sorts before the history they loaded, and a queued run's
        // place is still to come.
        const order = p.turnItems.flatMap((item) =>
          item.type === "user_message" || item.type === "approval_request" ? [item.type] : [],
        );
        assert.deepEqual(order, ["user_message", "approval_request", "user_message"]);
      }),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "last"),
      Story.emit(Provider.turnCompleted(t1)),

      Story.reconcile("startup"),
      Story.projection(t1, (p) => {
        const card = p.turnItems.find((item) => item.type === "approval_request");
        assert.equal(p.runtimeRequests[0]?.status, "expired");
        assert.equal(card?.status, "cancelled");
        assert.equal(p.nodes.find((node) => node.id === card?.nodeId)?.status, "cancelled");
      }),
    );
  });

  it.effect("preserves async message-backed questions across startup and shutdown recovery", () => {
    const t1 = Thread.ref("recovery-async-question");
    return story(
      Story.runningTurn(t1, "ask async question"),
      Story.emit(Provider.userInputRequest(t1, { id: "async-q-1", responseMode: "message" })),
      Story.emit(Provider.turnCompleted(t1)),

      // Both shutdown and startup recovery keep async message-backed questions pending.
      Story.reconcile("shutdown"),
      Story.advance("1 second"),
      Story.reconcile("startup"),
      Story.projection(t1, (p) => {
        const question = p.runtimeRequests.find((req) => req.id === "async-q-1");
        assert.isDefined(question);
        assert.equal(question.status, "pending");
        assert.equal(question.responseCapability.type, "message");
      }),
    );
  });

  it.effect(
    "terminalizes stale running background commands on settled runs during recovery",
    () => {
      const t1 = Thread.ref("recovery-stale-bg");
      return story(
        Story.runningTurn(t1, "start background watcher"),
        Story.emit(
          Provider.commandItem(t1, {
            id: "bg-cmd-stale",
            command: "npm run watch",
            status: "running",
          }),
        ),
        Story.emit(Provider.turnCompleted(t1)),

        Story.reconcile("startup"),
        Story.projection(t1, (p) => {
          const cmd = p.turnItems.find((item) => item.id === "bg-cmd-stale");
          assert.isDefined(cmd);
          assert.notEqual(cmd.status, "running");
        }),
      );
    },
  );

  it.effect(
    "leaves delegated tasks on a settled parent to their own child threads after process loss",
    () => {
      const parent = Thread.ref("recovery-deleg-parent");
      const child = Thread.ref("recovery-deleg-child");
      return story(
        Story.runningTurn(parent, "spawn worker"),
        Story.when(Thread.delegate(parent, "child job", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /child job/),
        Story.emit(Provider.turnCompleted(parent)),

        // Startup recovery cancels the child's run, which settles the child and wakes the parent.
        Story.reconcile("startup"),
        Story.turnStarts(parent),
        Story.emit(Provider.turnCompleted(parent)),
        Story.runs(child, ["cancelled"]),
        Story.projection(parent, (p) => {
          assert.equal(p.runs[0]?.status, "completed");
          assert.notEqual(p.subagents[0]?.status, "running");
        }),
      );
    },
  );

  it.effect("holds queued messages across process loss until explicitly resumed", () => {
    const t1 = Thread.ref("recovery-queued-hold");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.queue(t1, "queued-after-crash")),

      Story.reconcile("startup"),
      Story.runs(t1, ["cancelled", "queued:held"]),

      Story.when(Thread.resumeQueue(t1)),
      Story.turnStarts(t1, "queued-after-crash"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["cancelled", "completed"]),
    );
  });

  it.effect("settles a native subagent's child thread when its provider process is gone", () => {
    const parent = Thread.ref("recovery-native-subagent-parent");
    const child = Thread.ref("recovery-native-subagent-child");
    return story(
      Story.runningTurn(parent, "audit adapters in background"),
      Story.emit(
        Provider.nativeChild(parent, {
          child,
          status: "running",
        }),
      ),
      Story.emit(Provider.turnCompleted(parent, { childTurnsContinue: true })),

      Story.reconcile("startup"),
      Story.projection(parent, (p) => {
        const subagent = p.subagents[0];
        assert.isDefined(subagent);
        assert.notEqual(subagent.status, "running");
      }),
      Story.projection(child, (p) => {
        assert.isTrue(p.nodes.every((node) => node.status !== "running"));
        assert.isTrue(p.turnItems.every((item) => item.status !== "running"));
      }),
    );
  });
});

describe("Regressions: Restart Continuation", () => {
  const autoContinueStory = Story.make({
    name: "restart-continuation-regressions",
    continueThreadsAfterServerUpdate: true,
  });

  it.effect(
    "[PR #27222] chains continuation across repeated restarts and never duplicates or cancels a completed run",
    () => {
      const t1 = Thread.ref("chained-restart-cont");
      return autoContinueStory(
        Story.runningTurn(t1, "long analysis"),

        // First restart -> continuation #1 starts and is running when a second restart hits.
        Story.reconcile("startup"),
        Story.turnStarts(t1),

        // Second restart -> server chains continuation #2 cleanly and completes.
        Story.advance("1 second"),
        Story.reconcile("startup"),
        Story.turnStarts(t1),
        Story.emit(Provider.turnCompleted(t1)),

        // Shutdown/startup after completion never cancels or duplicates the completed run.
        Story.advance("1 second"),
        Story.reconcile("shutdown"),
        Story.advance("1 second"),
        Story.reconcile("startup"),
        Story.runs(t1, ["cancelled", "cancelled", "completed"]),
      );
    },
  );
});

describe("Spec: A turn waiting for a person survives a restart", () => {
  const story = Story.make({ name: "restart-waiting", continueThreadsAfterServerUpdate: true });
  const off = Story.make({ name: "restart-waiting-off", continueThreadsAfterServerUpdate: false });

  const approval = (t: ThreadId) =>
    Story.emit(Provider.approvalRequest(t, { id: `${t}:approval` }));
  const question = (t: ThreadId) =>
    Story.emit(Provider.userInputRequest(t, { id: `${t}:question`, question: "Which port?" }));
  const answer = (t: ThreadId) =>
    Thread.respond(t, `${t}:question`, { answers: { q: "Use 8080" } });
  const answerText = /Which port\?\nUse 8080$/;
  const askAgain = /That is not a refusal.*Continue where you left off/s;

  const questionsOpen = (t: ThreadId, count: number) =>
    Story.projection(t, (p) => {
      const open = p.runtimeRequests.filter((request) => request.status === "pending");
      assert.deepEqual(
        open.map((request) => [request.kind, request.responseCapability.type]),
        Array.from({ length: count }, () => ["user_input", "message"]),
      );
    });
  const noticesOf = (p: OrchestrationV2ThreadProjection) =>
    p.turnItems.flatMap((item) =>
      item.type === "system_notice" && item.title === "Not continued" ? [item.message] : [],
    );

  const delegated = (parent: ThreadId, child: ThreadId) => [
    Story.runningTurn(parent, "coordinate"),
    Story.when(Thread.delegate(parent, "child job", { as: child, completionWake: "always" })),
    Story.turnStarts(child, /child job/),
    Story.emit(Provider.turnCompleted(parent)),
  ];
  const taskStaysOpen = (parent: ThreadId) =>
    Story.projection(parent, (p) => {
      assert.equal(p.runs.length, 1);
      assert.isTrue(["running", "waiting"].includes(p.subagents[0]?.status ?? ""));
    });
  const childReports = (parent: ThreadId, child: ThreadId) => [
    Story.emit(Provider.assistantMessage(child, "DONE")),
    Story.emit(Provider.turnCompleted(child)),
    Story.turnStarts(parent, /DONE/),
    Story.emit(Provider.turnCompleted(parent)),
    Story.projection(parent, (p) => {
      assert.equal(p.subagents.length, 1);
      assert.equal(p.subagents[0]?.status, "completed");
    }),
  ];

  // A question without a stored card has nothing to answer it on, so the restart expires it.
  const waits = [
    { name: "an approval", ask: approval },
    { name: "a secret", ask: (t: ThreadId) => Story.when(Thread.askSecret(t, `${t}:secret`)) },
    {
      name: "a question that expires",
      ask: (t: ThreadId) => Story.emit(Provider.userInputRequest(t, { id: `${t}:question` })),
    },
  ];

  it.effect.each(waits)("continues a thread that waited for $name", ({ name, ask }) => {
    const t = Thread.ref(`waiting-${name.replaceAll(" ", "-")}`);
    return story(
      Story.runningTurn(t, "deploy"),
      ask(t),
      Story.reconcile("startup"),
      Story.turnStarts(t, askAgain),
      Story.runs(t, ["cancelled", "running"]),
      Story.projection(t, (p) => {
        assert.deepEqual(noticesOf(p), []);
        assert.isTrue(p.runtimeRequests.every((request) => request.status === "expired"));
        assert.isTrue(p.turnItems.every((item) => item.status !== "waiting"));
      }),
    );
  });

  it.effect.each(waits)(
    "keeps a delegated task open while its child waited for $name",
    ({ name, ask }) => {
      const parent = Thread.ref(`waiting-parent-${name.replaceAll(" ", "-")}`);
      const child = Thread.ref(`waiting-child-${name.replaceAll(" ", "-")}`);
      return story(
        ...delegated(parent, child),
        ask(child),
        Story.reconcile("startup"),
        Story.turnStarts(child, askAgain),
        taskStaysOpen(parent),
        ...childReports(parent, child),
      );
    },
  );

  it.effect("refuses an answer to the approval that expired, and takes the new one", () => {
    const t = Thread.ref("waiting-old-approval");
    return story(
      Story.runningTurn(t, "deploy"),
      approval(t),
      Story.reconcile("startup"),
      Story.turnStarts(t),
      Story.when(Thread.respond(t, `${t}:approval`, { decision: "accept" })),
      Story.rejected("OrchestratorDispatchError", /is expired/, "expired"),
      Story.emit(Provider.approvalRequest(t, { id: "asked-again" })),
      Story.when(Thread.respond(t, "asked-again", { decision: "accept" })),
      Story.call(Provider.respondToRuntimeRequest, { threadId: t }),
      Story.succeed(Provider.respondToRuntimeRequest),
    );
  });

  it.effect("leaves a turn that waited only for a kept question to its answer", () => {
    const t = Thread.ref("waiting-question");
    return story(
      Story.runningTurn(t, "deploy"),
      question(t),
      Story.reconcile("startup"),
      Story.advance("1 second"),
      Story.reconcile("startup"),
      Story.runs(t, ["cancelled"]),
      questionsOpen(t, 1),
      Story.projection(t, (p) => {
        assert.equal(noticesOf(p).length, 1);
        assert.include(noticesOf(p)[0], "waits for your answer");
      }),
      Story.when(answer(t)),
      Story.turnStarts(t, answerText),
      Story.emit(Provider.turnCompleted(t)),
      Story.runs(t, ["cancelled", "completed"]),
      questionsOpen(t, 0),
    );
  });

  it.effect("lets a child go on with the answer to its kept question", () => {
    const parent = Thread.ref("waiting-question-parent");
    const child = Thread.ref("waiting-question-child");
    return story(
      ...delegated(parent, child),
      question(child),
      Story.reconcile("startup"),
      Story.runs(child, ["cancelled"]),
      questionsOpen(child, 1),
      taskStaysOpen(parent),
      Story.when(answer(child)),
      Story.turnStarts(child, answerText),
      taskStaysOpen(parent),
      ...childReports(parent, child),
    );
  });

  it.effect("continues a turn that waited for an approval beside a kept question", () => {
    const t = Thread.ref("waiting-both");
    return story(
      Story.runningTurn(t, "deploy"),
      question(t),
      approval(t),
      Story.reconcile("startup"),
      // Told that the question is open, or it would ask it a second time.
      Story.turnStarts(t, /That is not a refusal.*Do not ask it again/s),
      questionsOpen(t, 1),
      // The question belongs to the first turn, so it does not keep the second from continuing.
      Story.advance("1 second"),
      Story.reconcile("startup"),
      Story.turnStarts(t),
      questionsOpen(t, 1),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(answer(t)),
      Story.turnStarts(t, answerText),
      Story.emit(Provider.turnCompleted(t)),
      Story.runs(t, ["cancelled", "cancelled", "completed", "completed"]),
    );
  });

  // The sessions close before the turn is cut, so the approval is gone when the turn is judged.
  it.effect.each([
    { name: "an approval", asks: [approval], continues: true, open: 0 },
    { name: "a question", asks: [question], continues: false, open: 1 },
    { name: "both", asks: [question, approval], continues: true, open: 1 },
  ])(
    "treats a turn that waited for $name the same after a planned restart",
    ({ name, asks, continues, open }) => {
      const t = Thread.ref(`waiting-planned-${name.replaceAll(" ", "-")}`);
      return story(
        Story.runningTurn(t, "deploy"),
        ...asks.map((ask) => ask(t)),
        Story.reconcile("startup", { planned: true }),
        ...(continues ? [Story.turnStarts(t, askAgain)] : []),
        questionsOpen(t, open),
        Story.runs(t, continues ? ["cancelled", "running"] : ["cancelled"]),
        Story.projection(t, (p) => assert.equal(noticesOf(p).length, continues ? 0 : 1)),
      );
    },
  );

  it.effect("names lost background work to a turn that waited for an approval", () => {
    const t = Thread.ref("waiting-lost-work");
    return story(
      Story.runningTurn(t, "deploy"),
      Story.emit(
        Provider.backgroundTasks(t, [
          { taskId: "build", kind: "command", description: "pnpm build", awaited: true },
        ]),
      ),
      approval(t),
      Story.reconcile("startup"),
      Story.turnStarts(t, /cancelled before it finished.*pnpm build.*That is not a refusal/s),
    );
  });

  it.effect("still says that nobody refused when a restart cuts the continuation's start", () => {
    const t = Thread.ref("waiting-cut-twice");
    return story(
      Story.runningTurn(t, "deploy"),
      approval(t),
      Story.reconcile("startup"),
      Story.call(Provider.startTurn, { threadId: t }),
      Story.advance("1 second"),
      Story.reconcile("startup", { abortInFlightCalls: true }),
      Story.turnStarts(t, askAgain),
    );
  });

  it.effect("names lost background work to the answer of a kept question", () => {
    const t = Thread.ref("waiting-question-lost-work");
    return story(
      Story.runningTurn(t, "deploy"),
      Story.emit(
        Provider.backgroundTasks(t, [
          { taskId: "build", kind: "command", description: "pnpm build", awaited: true },
        ]),
      ),
      question(t),
      Story.reconcile("startup"),
      Story.runs(t, ["cancelled"]),
      Story.when(answer(t)),
      Story.turnStarts(t, /cancelled before it finished.*pnpm build.*Which port\?\nUse 8080$/s),
    );
  });

  // The turn's own end dismisses the request here, before the session is released.
  it.effect("tells a turn cut by a lost provider that nobody refused its approval", () => {
    const t = Thread.ref("waiting-provider-exit");
    return story(
      Story.runningTurn(t, "deploy"),
      approval(t),
      Story.emit(
        Provider.turnFailed(t, {
          message: "The agent process exited.",
          class: "transport_error",
          runtimeLost: true,
        }),
      ),
      Story.turnStarts(t, askAgain),
      Story.when(Thread.respond(t, `${t}:approval`, { decision: "accept" })),
      Story.rejected("OrchestratorDispatchError", /is cancelled/),
    );
  });

  // Its stream closes with nothing said about the turn, and the session takes the request with it.
  it.effect("expires the approval before it cuts the turn of a provider that just went", () => {
    const t = Thread.ref("waiting-stream-closed");
    return story(
      Story.runningTurn(t, "deploy"),
      approval(t),
      Story.emit(Provider.streamFailed(t, { cause: "provider process exited" })),
      Story.call(Provider.interruptTurn, { threadId: t }),
      Story.fail(Provider.interruptTurn, Provider.interruptError("provider already exited")),
      Story.turnStarts(t, askAgain),
      Story.events(t, (events) => {
        const expired = events.findIndex(
          (event) => event.type === "runtime-request.updated" && event.payload.status === "expired",
        );
        const cut = events.findIndex(
          (event) => event.type === "run.updated" && event.payload.status === "cancelled",
        );
        assert.isAtLeast(expired, 0);
        assert.isBelow(expired, cut);
      }),
    );
  });

  it.effect("says nothing of a request that ended while the turn was still working", () => {
    const t = Thread.ref("waiting-withdrawn");
    return story(
      Story.runningTurn(t, "deploy"),
      approval(t),
      Story.emit(Provider.requestWithdrawn(t, `${t}:approval`)),
      Story.advance("1 minute"),
      Story.reconcile("startup"),
      // A note would come first.
      Story.turnStarts(t, /^Continue where you left off/),
    );
  });

  it.effect(
    "holds a delegated task until the question beside its child's approval is answered",
    () => {
      const parent = Thread.ref("waiting-both-parent");
      const child = Thread.ref("waiting-both-child");
      return story(
        ...delegated(parent, child),
        question(child),
        approval(child),
        Story.reconcile("startup"),
        Story.turnStarts(child, askAgain),
        Story.emit(Provider.assistantMessage(child, "HALF")),
        Story.emit(Provider.turnCompleted(child)),
        questionsOpen(child, 1),
        taskStaysOpen(parent),
        Story.when(answer(child)),
        Story.turnStarts(child, answerText),
        ...childReports(parent, child),
      );
    },
  );

  it.effect("tells the turn that an answer starts what became of the approval beside it", () => {
    const t = Thread.ref("waiting-both-off");
    return off(
      Story.runningTurn(t, "deploy"),
      question(t),
      approval(t),
      Story.reconcile("startup"),
      Story.runs(t, ["cancelled"]),
      questionsOpen(t, 1),
      Story.when(answer(t)),
      Story.turnStarts(t, /for an approval.*That is not a refusal.*Which port\?\nUse 8080$/s),
      Story.emit(Provider.turnCompleted(t)),
      // Said once.
      Story.when(Thread.send(t, "thanks")),
      Story.turnStarts(t, "thanks"),
    );
  });

  it.effect("says that a kept question was dismissed when its turn is resumed", () => {
    const t = Thread.ref("waiting-dismissed");
    return story(
      Story.runningTurn(t, "deploy"),
      question(t),
      Story.reconcile("startup"),
      Story.when(Thread.dismiss(t, `${t}:question`)),
      Story.when(Thread.continue(t)),
      Story.turnStarts(t, /dismissed a question.*Continue where you left off/s),
    );
  });

  it.effect("does not resume a cut turn that was reverted", () => {
    const t = Thread.ref("waiting-reverted");
    return off(
      Story.runningTurn(t, "kept"),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(Thread.send(t, "deploy")),
      Story.turnStarts(t, "deploy"),
      approval(t),
      Story.reconcile("startup"),
      Story.runs(t, ["completed", "cancelled"]),
      Story.when(Thread.rollback(t, 1, { restoreFiles: false })),
      Story.call(Provider.rollbackThread, { threadId: t }),
      Story.succeed(Provider.rollbackThread),
      Story.runs(t, ["completed", "rolled_back"]),
      Story.when(Thread.continue(t)),
      Story.rejected("OrchestratorDispatchError", /can no longer be resumed/),
    );
  });

  it.effect("offers to resume a turn that a restart cut with continuing off", () => {
    const t = Thread.ref("waiting-off");
    return off(
      Story.runningTurn(t, "deploy"),
      approval(t),
      Story.reconcile("startup"),
      Story.runs(t, ["cancelled"]),
      Story.projection(t, (p) =>
        assert.isTrue(
          p.turnItems.some(
            (item) => item.type === "system_notice" && item.title === "Server restarted",
          ),
        ),
      ),
      Story.when(Thread.continue(t)),
      // Providers undo or bound what they resume by themselves only for a turn named as cut.
      Story.call(Provider.startTurn, {
        threadId: t,
        continuesCut: true,
        text: /That is not a refusal.*Continue where you left off/s,
      }),
      Story.succeed(Provider.startTurn),
      Story.emit(Provider.turnRunning(t)),
      Story.emit(Provider.turnCompleted(t)),
      Story.runs(t, ["cancelled", "completed"]),
    );
  });
});

// A provider that dies under a turn leaves it as unfinished as a server restart does.
describe("Spec: Turns cut by a lost provider", () => {
  const story = Story.make({
    name: "cut-by-loss",
    continueThreadsAfterServerUpdate: true,
  });
  const off = Story.make({ name: "cut-by-loss-off", continueThreadsAfterServerUpdate: false });

  const notices = (projection: OrchestrationV2ThreadProjection) =>
    projection.turnItems.flatMap((item) =>
      item.type === "system_notice" && item.title === "Not continued" ? [item.message] : [],
    );

  const lost = (thread: ThreadId) =>
    Provider.turnFailed(thread, {
      message: "The agent process exited.",
      class: "transport_error",
      runtimeLost: true,
    });

  // The provider's stream ends with no terminal, and the person sends nothing.
  const streamEnds = (thread: ThreadId) => [
    Story.emit(Provider.streamEnded(thread)),
    Story.call(Provider.interruptTurn, { threadId: thread }),
    Story.succeed(Provider.interruptTurn),
  ];

  it.effect("continues a turn whose stream closed before the server restarted", () => {
    const t1 = Thread.ref("cut-then-restart");
    return story(
      Story.runningTurn(t1, "refactor parser"),
      streamEnds(t1),
      Story.turnStarts(t1),

      Story.reconcile("startup"),
      Story.turnStarts(t1),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["cancelled", "cancelled", "completed"]),
      Story.projection(t1, (p) => {
        assert.equal(p.messages.filter((message) => message.createdBy === "user").length, 1);
      }),
    );
  });

  it.effect("continues a turn when only its provider process exits", () => {
    const t1 = Thread.ref("cut-process-exit");
    return story(
      Story.runningTurn(t1, "run the tests"),
      Story.emit(Provider.streamFailed(t1, { cause: "provider process exited" })),
      Story.call(Provider.interruptTurn, { threadId: t1 }),
      Story.fail(Provider.interruptTurn, Provider.interruptError("provider already exited")),
      Story.turnStarts(t1),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["cancelled", "completed"]),
      Story.projection(t1, (p) => {
        assert.equal(p.providerTurns[0]?.status, "cancelled");
        assert.equal(
          p.messages.at(-1)?.notification?.summary,
          "The agent runtime exited and T3 Code resumed this turn",
        );
      }),
    );
  });

  it.effect("continues a turn the adapter ends because its runtime is gone", () => {
    const t1 = Thread.ref("cut-terminal");
    return story(
      Story.runningTurn(t1, "run the tests"),
      Story.emit(
        Provider.turnFailed(t1, {
          message: "The agent process exited.",
          class: "transport_error",
          runtimeLost: true,
        }),
      ),
      Story.turnStarts(t1),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["cancelled", "completed"]),
    );
  });

  it.effect("leaves an ordinary provider failure failed", () => {
    const t1 = Thread.ref("cut-ordinary-failure");
    return story(
      Story.runningTurn(t1, "run the tests"),
      Story.emit(
        Provider.turnFailed(t1, { message: "The API is unreachable.", class: "transport_error" }),
      ),
      Story.runs(t1, ["failed"]),
    );
  });

  it.effect("holds what the person queued in the commit that cuts their turn", () => {
    const t1 = Thread.ref("cut-holds-queue");
    return story(
      Story.runningTurn(t1, "work"),
      Story.when(Thread.queue(t1, "mine")),
      Story.emit(lost(t1)),
      Story.events(t1, (events) => {
        const held = events.findIndex(
          (e) => e.type === "run.updated" && e.payload.queueHeld === true,
        );
        const cut = events.findIndex(
          (e) => e.type === "run.updated" && e.payload.status === "cancelled",
        );
        assert.isAtLeast(held, 0);
        assert.isBelow(held, cut);
      }),
      Story.turnStarts(t1),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["cancelled", "queued:held", "completed"]),
    );
  });

  // The crash leaves only a note about the command, so nothing was cut and nothing is owed.
  it.effect("keeps a queued agent message held after a crash with continuing off", () => {
    const crashing = Story.make({
      name: "cut-off-held",
      continueThreadsAfterServerUpdate: false,
      providers: { claudeAgent: { driver: "claudeAgent", backgroundTasksEndWithProcess: true } },
    });
    const t1 = Thread.ref("cut-off-held");
    return crashing(
      Story.runningTurn(t1, "work"),
      Story.emit(
        Provider.backgroundTasks(t1, [
          { taskId: "b8sleep180", kind: "command", description: "sleep 180", awaited: true },
        ]),
      ),
      Story.when(Thread.queue(t1, "report back", { createdBy: "agent", creationSource: "mcp" })),
      Story.emit(
        Provider.turnFailed(t1, { message: "The API is unreachable.", class: "transport_error" }),
      ),
      Story.runs(t1, ["failed", "queued:held"]),
      // The process dies later and takes the command with it.
      Story.emit(Provider.streamEnded(t1)),
      Story.events(t1, (events) =>
        assert.isTrue(events.some((e) => e.type === "run.background-work-cancelled")),
      ),
      Story.runs(t1, ["failed", "queued:held"]),
    );
  });

  it.effect("fails a cut turn as before when continuing is off", () => {
    const t1 = Thread.ref("cut-off");
    return off(
      Story.runningTurn(t1, "work"),
      streamEnds(t1),
      Story.runs(t1, ["failed"]),
      Story.projection(t1, (p) => assert.deepEqual(notices(p), [])),
    );
  });

  it.effect("does not continue a turn stopped before its stream closed", () => {
    const t1 = Thread.ref("cut-stop-first");
    return story(
      Story.runningTurn(t1, "stop me"),
      Story.when(Thread.stop(t1)),
      Story.call(Provider.interruptTurn, { threadId: t1 }),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.noWait(Provider.streamFailed(t1, { cause: "provider process exited" }))),
      Story.call(Provider.interruptTurn, { threadId: t1 }),
      Story.succeed(Provider.interruptTurn),
      Story.projection(t1, (p) => {
        assert.equal(p.runs.length, 1);
        assert.notEqual(p.runs[0]?.status, "running");
      }),
    );
  });

  // An external server that was down takes the Stop's abort as a failure, then returns without the turn.
  it.effect("does not continue a turn whose Stop failed before its runtime lost it", () => {
    const t1 = Thread.ref("cut-failed-stop");
    return story(
      Story.runningTurn(t1, "stop me"),
      Story.when(Thread.stop(t1)),
      Story.call(Provider.interruptTurn, { threadId: t1 }),
      Story.fail(Provider.interruptTurn, Provider.interruptError("server unreachable")),
      Story.emit(Provider.noWait(lost(t1))),
      // The failed abort is tried again, and the server, back by now, takes it.
      Story.advance("1 minute"),
      Story.call(Provider.interruptTurn, { threadId: t1 }),
      Story.succeed(Provider.interruptTurn),
      Story.projection(t1, (p) => {
        // Not cut, so nothing starts again; the turn fails with the loss itself.
        assert.deepEqual(
          p.runs.map((run) => run.status),
          ["failed"],
        );
      }),
    );
  });

  it.effect.each([
    { name: "a thread stop", stop: (thread: ThreadId) => Thread.stop(thread) },
    {
      name: "an interrupt naming the cut run",
      stop: (thread: ThreadId) => Thread.interrupt(thread, { run: 0, holdQueue: true }),
    },
  ])("does not continue after $name that came after the cut", ({ name, stop }) => {
    const t1 = Thread.ref(`cut-stop-after-${name.replaceAll(" ", "-")}`);
    return story(
      Story.runningTurn(t1, "stop me"),
      Story.emitBeforeEffects(lost(t1), stop(t1)),
      Story.runs(t1, ["cancelled"]),
      Story.projection(t1, (p) => assert.deepEqual(notices(p).length, 1)),
    );
  });

  it.effect.each([
    {
      name: "snoozed",
      command: (thread: ThreadId) => Thread.snooze(thread, "2100-01-01T00:00:00.000Z"),
      unloads: false,
    },
    {
      name: "archived",
      command: (thread: ThreadId) => Thread.archive(thread),
      unloads: true,
    },
  ])("says why a cut turn in a $name thread is not continued", ({ name, command, unloads }) => {
    const t1 = Thread.ref(`cut-blocked-${name}`);
    return story(
      Story.runningTurn(t1, "work"),
      Story.emitBeforeEffects(lost(t1), command(t1)),
      ...(unloads ? [Story.call(Provider.unloadThread), Story.succeed(Provider.unloadThread)] : []),
      Story.runs(t1, ["cancelled"]),
      Story.projection(t1, (p) => {
        assert.equal(notices(p).length, 1);
        assert.include(notices(p)[0], name);
        assert.isUndefined(p.runs[0]?.continuationGivenUpAt);
      }),
    );
  });

  const exits = (thread: ThreadId) => [
    Story.emit(Provider.streamFailed(thread, { cause: "provider process exited" })),
    Story.call(Provider.interruptTurn, { threadId: thread }),
    Story.fail(Provider.interruptTurn, Provider.interruptError("provider already exited")),
  ];

  it.effect("stops at the loss limit across restarts and process exits, and says so", () => {
    const t1 = Thread.ref("cut-limit");
    return story(
      Story.runningTurn(t1, "long running job"),
      exits(t1),
      Story.turnStarts(t1),
      Story.advance("8 minutes"),
      Story.reconcile("startup"),
      Story.turnStarts(t1),
      Story.advance("8 minutes"),
      exits(t1),
      // The consumer from before the restart lives on in this process and loses the stream too.
      Story.call(Provider.interruptTurn, { threadId: t1 }),
      Story.fail(Provider.interruptTurn, Provider.interruptError("provider already exited")),
      Story.turnStarts(t1),
      Story.advance("8 minutes"),
      exits(t1),
      Story.runs(t1, ["cancelled", "cancelled", "cancelled", "cancelled"]),
      Story.projection(t1, (p) => {
        assert.equal(notices(p).length, 1);
        assert.include(notices(p)[0], "3 times");
      }),
      Story.when(Thread.continue(t1)),
      Story.turnStarts(t1, /Continue where you left off/),
    );
  });

  it.effect("keeps queued follow-ups behind the continued turn", () => {
    const t1 = Thread.ref("cut-queued");
    return story(
      Story.runningTurn(t1, "first task"),
      Story.when(Thread.queue(t1, "queued follow-up")),
      exits(t1),
      Story.turnStarts(t1),
      Story.runs(t1, ["cancelled", "queued:held", "running"]),
    );
  });

  it.effect("says why a turn cut in a settled thread is not continued after a restart", () => {
    const t1 = Thread.ref("restart-blocked-notice");
    return story(
      Story.runningTurn(t1, "work"),
      Story.when(Thread.snooze(t1, "2100-01-01T00:00:00.000Z")),
      Story.reconcile("startup"),
      Story.runs(t1, ["cancelled"]),
      Story.projection(t1, (p) => {
        assert.equal(notices(p).length, 1);
        assert.include(notices(p)[0], "snoozed");
      }),
    );
  });

  it.effect("continues once when the server restarts before the cut turn has started again", () => {
    const t1 = Thread.ref("cut-pending-restart");
    return story(
      Story.runningTurn(t1, "work"),
      Story.emitBeforeEffects(lost(t1)),
      Story.reconcile("startup"),
      Story.turnStarts(t1),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["cancelled", "completed"]),
    );
  });

  it.effect("does not continue a Stop that follows the cut and a restart", () => {
    const t1 = Thread.ref("cut-restart-stop");
    return story(
      Story.runningTurn(t1, "work"),
      Story.emitBeforeEffects(lost(t1)),
      Story.reconcile("startup", { beforeEffects: [Thread.stop(t1)] }),
      Story.runs(t1, ["cancelled"]),
      Story.projection(t1, (p) => assert.include(notices(p)[0], "stopped")),
    );
  });

  it.effect("does not continue a cut run that the interrupt tool stops", () => {
    const t1 = Thread.ref("cut-tool-stop");
    return story(
      Story.runningTurn(t1, "work"),
      Story.emitBeforeEffects(lost(t1), Thread.interrupt(t1, { run: 0, followRestart: true })),
      Story.runs(t1, ["cancelled"]),
      Story.projection(t1, (p) => assert.include(notices(p)[0], "stopped")),
    );
  });

  it.effect.each([
    { name: "on the running server", restart: false },
    { name: "after a restart", restart: true },
  ])("says why a cut turn whose provider was removed is not continued $name", ({ restart }) => {
    // A built-in instance counts as configured without an entry, so only a named one can go.
    const removable = Story.make({
      name: `cut-provider-removed-${String(restart)}`,
      providers: { codex_work: { driver: "codex" } },
    });
    const t1 = Thread.ref(`cut-provider-removed-${String(restart)}`);
    return removable(
      Story.runningTurn(t1, "work"),
      Story.emitBeforeEffects(lost(t1)),
      Story.updateSettings({ providerInstances: {} }),
      ...(restart ? [Story.reconcile("startup")] : []),
      Story.runs(t1, ["cancelled"]),
      Story.projection(t1, (p) => assert.include(notices(p)[0], "gone")),
      // Nobody chose this, so thread lists show it as failed.
      Story.shell(t1, (shell) => assert.isDefined(shell.latestRunGivenUpAt)),
    );
  });

  it.effect.each([
    { name: "on the running server", restart: false },
    { name: "after a restart", restart: true },
  ])("says why a cut turn whose provider is turned off is not continued $name", ({ restart }) => {
    const t1 = Thread.ref(`cut-provider-off-${String(restart)}`);
    const disable = Story.updateSettings({
      providerInstances: {
        [ProviderInstanceId.make("codex")]: {
          driver: ProviderDriverKind.make("codex"),
          enabled: false,
        },
      },
    });
    return story(
      Story.runningTurn(t1, "work"),
      Story.emitBeforeEffects(lost(t1)),
      disable,
      ...(restart ? [Story.reconcile("startup")] : []),
      Story.runs(t1, ["cancelled"]),
      Story.projection(t1, (p) => assert.include(notices(p)[0], "turned off")),
    );
  });

  // Saving a provider's settings retires its instance, which releases the sessions under it.
  const retiringProvider = (name: string) => {
    let current = Deferred.makeUnsafe<void>();
    const retiring = Story.make({
      name,
      continueThreadsAfterServerUpdate: true,
      providers: {
        codex: {
          driver: "codex",
          retired: () => Deferred.await(current),
        },
      },
    });
    const retire = Story.run(
      "retire the provider instance",
      Effect.suspend(() => {
        const retired = current;
        current = Deferred.makeUnsafe<void>();
        return Deferred.succeed(retired, undefined);
      }),
    );
    return { retiring, retire };
  };

  const turnOff = Story.updateSettings({
    providerInstances: {
      [ProviderInstanceId.make("codex")]: {
        driver: ProviderDriverKind.make("codex"),
        enabled: false,
      },
    },
  });

  const released = (thread: ThreadId) => [
    Story.call(Provider.interruptTurn, { threadId: thread }),
    Story.succeed(Provider.interruptTurn),
  ];

  it.effect("says why a turn is not continued when its provider is turned off under it", () => {
    const { retiring, retire } = retiringProvider("cut-retired-off");
    const t1 = Thread.ref("cut-retired-off");
    return retiring(
      Story.runningTurn(t1, "work"),
      turnOff,
      retire,
      released(t1),
      Story.runs(t1, ["cancelled"]),
      Story.projection(t1, (p) => assert.include(notices(p)[0], "turned off")),
    );
  });

  it.effect("continues a turn whose provider was reconfigured under it", () => {
    const { retiring, retire } = retiringProvider("cut-retired-reconfigured");
    const t1 = Thread.ref("cut-retired-reconfigured");
    return retiring(
      Story.runningTurn(t1, "work"),
      retire,
      released(t1),
      Story.turnStarts(t1),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["cancelled", "completed"]),
    );
  });

  // A real settings change retires the instance first and publishes its replacement later, so the
  // continuation is claimed while the instance is missing.
  const replacedProvider = (name: string) => {
    const retired = Deferred.makeUnsafe<void>();
    const reconciled = Deferred.makeUnsafe<void>();
    let rebuilding = false;
    let registered = true;
    const replaced = Story.make({
      name,
      continueThreadsAfterServerUpdate: true,
      providers: {
        codex: {
          driver: "codex",
          retired: () => (rebuilding ? Effect.never : Deferred.await(retired)),
          registered: () => registered,
          reconciled: () => (rebuilding ? Deferred.await(reconciled) : Effect.void),
        },
      },
    });
    const retire = Story.run(
      "retire the provider instance and start its replacement",
      Effect.suspend(() => {
        rebuilding = true;
        registered = false;
        return Deferred.succeed(retired, undefined);
      }),
    );
    const finish = (outcome: "available" | "unavailable") =>
      Story.run(
        `finish the settings change with the provider ${outcome}`,
        Effect.suspend(() => {
          registered = outcome === "available";
          return Deferred.succeed(reconciled, undefined);
        }),
      );
    return { replaced, retire, finish };
  };

  // Each attempt is scheduled from the one before, so one long advance would run only one of them.
  const everyAttempt = Array.from({ length: 5 }, () => Story.advance("1 second"));

  it.effect("continues a cut turn once its provider's slow replacement is ready", () => {
    const { replaced, retire, finish } = replacedProvider("cut-slow-replacement");
    const t1 = Thread.ref("cut-slow-replacement");
    return replaced(
      Story.runningTurn(t1, "work"),
      retire,
      released(t1),
      everyAttempt,
      Story.runs(t1, ["cancelled"]),
      Story.projection(t1, (p) => {
        assert.deepEqual(notices(p), []);
        // The clients offer Stop for as long as this holds.
        assert.deepEqual(retryPending(p), [1]);
      }),
      // Past the first attempt's wait, so a later attempt picks the provider up.
      Story.advance("2 minutes"),
      Story.advance("1 second"),
      finish("available"),
      Story.turnStarts(t1),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["cancelled", "completed"]),
      Story.projection(t1, (p) => {
        assert.deepEqual(notices(p), []);
        assert.deepEqual(retryPending(p), []);
      }),
    );
  });

  it.effect("offers Stop for a turn a restart cut until it is continued", () => {
    const waiting = Story.make({
      name: "restart-cut-waits",
      continueThreadsAfterServerUpdate: true,
      providers: { codex: { driver: "codex", reconciled: () => Effect.never } },
    });
    const t1 = Thread.ref("restart-cut-waits");
    return waiting(
      Story.runningTurn(t1, "work"),
      Story.reconcile("startup"),
      Story.projection(t1, (p) => assert.deepEqual(retryPending(p), [1])),
      Story.when(Thread.interrupt(t1, { run: 0, holdQueue: true })),
      Story.advance("2 minutes"),
      Story.runs(t1, ["cancelled"]),
      Story.projection(t1, (p) => {
        assert.deepEqual(retryPending(p), []);
        assert.include(notices(p)[0], "it was stopped");
      }),
    );
  });

  it.effect("shows a turn stopped after it was given up as stopped", () => {
    const { replaced, retire, finish } = replacedProvider("cut-given-up-stopped");
    const t1 = Thread.ref("cut-given-up-stopped");
    return replaced(
      Story.runningTurn(t1, "work"),
      retire,
      released(t1),
      finish("unavailable"),
      everyAttempt,
      Story.projection(t1, (p) => {
        assert.include(notices(p)[0], "not available with its current settings");
        assert.deepEqual(retryPending(p), []);
      }),
      Story.shell(t1, (shell) => assert.isDefined(shell.latestRunGivenUpAt)),
      // A client that has not yet seen the notice sends this.
      Story.when(Thread.interrupt(t1, { run: 0, holdQueue: true })),
      Story.projection(t1, (p) => {
        const outcome = p.turnItems.find((item) => item.type === "run_interrupt_result");
        assert.equal(outcome?.runId, p.runs[0]?.id);
        // The wait for the provider is not time the turn worked.
        assert.deepEqual(outcome?.startedAt, p.runs[0]?.completedAt);
      }),
      Story.shell(t1, (shell) => assert.isUndefined(shell.latestRunGivenUpAt)),
    );
  });

  it.effect("says why when the new settings leave a cut turn's provider unavailable", () => {
    const { replaced, retire, finish } = replacedProvider("cut-replacement-unavailable");
    const t1 = Thread.ref("cut-replacement-unavailable");
    return replaced(
      Story.runningTurn(t1, "work"),
      retire,
      released(t1),
      finish("unavailable"),
      everyAttempt,
      Story.runs(t1, ["cancelled"]),
      Story.projection(t1, (p) => {
        assert.lengthOf(notices(p), 1);
        assert.include(notices(p)[0], "not available with its current settings");
      }),
    );
  });

  it.effect("gives up on a cut turn whose provider's replacement never ends", () => {
    const { replaced, retire } = replacedProvider("cut-replacement-hangs");
    const t1 = Thread.ref("cut-replacement-hangs");
    return replaced(
      Story.runningTurn(t1, "work"),
      retire,
      released(t1),
      Array.from({ length: 5 }, () => [
        Story.advance("2 minutes"),
        Story.advance("1 second"),
      ]).flat(),
      Story.runs(t1, ["cancelled"]),
      Story.projection(t1, (p) => {
        assert.lengthOf(notices(p), 1);
        assert.include(notices(p)[0], "not available with its current settings");
      }),
    );
  });

  it.effect.each([
    {
      name: "stopped",
      command: (thread: ThreadId) => Thread.stop(thread),
      unloads: false,
    },
    {
      name: "snoozed",
      command: (thread: ThreadId) => Thread.snooze(thread, "2100-01-01T00:00:00.000Z"),
      unloads: false,
    },
    {
      name: "archived",
      command: (thread: ThreadId) => Thread.archive(thread),
      unloads: true,
    },
  ])("says why a cut turn $name as its continuation is sent is not continued", (blocked) => {
    const { name, command, unloads } = blocked;
    const release = Deferred.makeUnsafe<void>();
    let holdNext = false;
    let held = false;
    // The continuation looks its adapter up between reading the thread and dispatching.
    const racing = Story.make({
      name: `cut-race-${name}`,
      continueThreadsAfterServerUpdate: true,
      providers: {
        codex: {
          driver: "codex",
          lookupHeld: () => {
            if (!holdNext) return undefined;
            holdNext = false;
            held = true;
            return Deferred.await(release);
          },
        },
      },
    });
    const t1 = Thread.ref(`cut-race-${name}`);
    return racing(
      Story.runningTurn(t1, "work"),
      Story.emitBeforeEffects(lost(t1)),
      Story.run(
        "hold the continuation at its adapter lookup",
        Effect.sync(() => {
          holdNext = true;
        }),
      ),
      Story.when(command(t1)),
      Story.run(
        "let the continuation dispatch",
        Effect.suspend(() => {
          assert.isTrue(held);
          return Deferred.succeed(release, undefined);
        }),
      ),
      ...(unloads ? [Story.call(Provider.unloadThread), Story.succeed(Provider.unloadThread)] : []),
      Story.runs(t1, ["cancelled"]),
      Story.projection(t1, (p) => {
        assert.lengthOf(notices(p), 1);
        assert.include(notices(p)[0], name);
      }),
    );
  });

  it.effect.each([
    { name: "that was stopped", stopped: true, reason: "it was stopped" },
    { name: "whose provider is turned off", stopped: false, reason: "turned off" },
  ])("refuses a cut turn $name without waiting for its provider", ({ stopped, reason }) => {
    const waiting = Story.make({
      name: `cut-refused-at-once-${String(stopped)}`,
      continueThreadsAfterServerUpdate: true,
      providers: { codex: { driver: "codex", reconciled: () => Effect.never } },
    });
    const t1 = Thread.ref(`cut-refused-at-once-${String(stopped)}`);
    return waiting(
      Story.runningTurn(t1, "work"),
      // Leaves the continuation unclaimed until the next step has blocked it.
      Story.emitBeforeEffects(lost(t1)),
      stopped ? Story.when(Thread.interrupt(t1, { run: 0, followRestart: true })) : turnOff,
      // The wait never ends and no time passes, so a refusal that waited would not be here.
      Story.projection(t1, (p) => {
        assert.lengthOf(notices(p), 1);
        assert.include(notices(p)[0], reason);
      }),
    );
  });

  it.effect("names a Stop over an unavailable provider", () => {
    const { replaced, retire, finish } = replacedProvider("cut-stopped-while-replaced");
    const t1 = Thread.ref("cut-stopped-while-replaced");
    return replaced(
      Story.runningTurn(t1, "work"),
      retire,
      released(t1),
      Story.when(Thread.interrupt(t1, { run: 0, followRestart: true })),
      finish("unavailable"),
      Story.runs(t1, ["cancelled"]),
      Story.projection(t1, (p) => {
        assert.lengthOf(notices(p), 1);
        assert.include(notices(p)[0], "it was stopped");
      }),
    );
  });

  // Turning a provider off while a continuation starts. Each thread has a session of its own, so
  // losing one thread's process leaves the others be.
  const startingProvider = (name: string) => {
    let current = Deferred.makeUnsafe<void>();
    const scripted = Story.make({
      name,
      continueThreadsAfterServerUpdate: true,
      providers: {
        codex: {
          driver: "codex",
          scriptOpenSession: true,
          capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
          retired: () => Deferred.await(current),
        },
      },
    });
    const retire = Story.run(
      "retire the provider instance",
      Effect.suspend(() => Deferred.succeed(current, undefined)),
    );
    return { scripted, retire };
  };

  const opened = (thread: ThreadId) => [
    Story.call(Provider.openSession, { threadId: thread }),
    Story.succeed(Provider.openSession),
  ];

  const runningScripted = (thread: ThreadId) => [
    Story.when(Thread.create(thread)),
    Story.when(Thread.send(thread, "work")),
    ...opened(thread),
    ...Story.turnStarts(thread),
  ];

  // The process is gone, so the continuation opens a session of its own and waits there.
  const lostWhileRunning = (thread: ThreadId) => [
    Story.emit(Provider.streamFailed(thread, { cause: "provider process exited" })),
    ...released(thread),
    Story.call(Provider.openSession, { threadId: thread }),
  ];

  const refused = (thread: ThreadId) =>
    Story.projection(thread, (p) =>
      assert.include(notices(p)[0], "Not continued: its provider is turned off"),
    );

  it.effect("does not start a continuation whose provider was turned off while it started", () => {
    const { scripted } = startingProvider("cut-off-while-starting");
    const t1 = Thread.ref("cut-off-while-starting");
    return scripted(
      runningScripted(t1),
      lostWhileRunning(t1),
      turnOff,
      Story.succeed(Provider.openSession),
      Story.runs(t1, ["cancelled", "failed"]),
      refused(t1),
      // A failed continuation is usually started again; a refused one is final and says so once.
      Story.advance("5 minutes"),
      Story.runs(t1, ["cancelled", "failed"]),
      Story.projection(t1, (p) => assert.lengthOf(notices(p), 1)),
    );
  });

  it.effect("says why when the retired provider fails a continuation's session open", () => {
    const { scripted, retire } = startingProvider("cut-off-open-fails");
    const t1 = Thread.ref("cut-off-open-fails");
    return scripted(
      runningScripted(t1),
      lostWhileRunning(t1),
      turnOff,
      retire,
      // Sign-in refusals are not retried, so this settles the start as failed at once.
      Story.fail(
        Provider.openSession,
        (call) =>
          new ProviderAdapter.ProviderAdapterOpenSessionError({
            driver: call.driver,
            providerSessionId: call.providerSessionId,
            cause: "Provider configuration changed before session start.",
            requiresSignIn: true,
          }),
      ),
      Story.runs(t1, ["cancelled", "failed"]),
      refused(t1),
      Story.projection(t1, (p) =>
        assert.deepEqual(
          p.turnItems.filter((item) => item.runId === p.runs[1]?.id && item.type === "error"),
          [],
        ),
      ),
    );
  });

  it.effect("says why at once when a starting continuation's provider is removed", () => {
    let registered = true;
    const removable = Story.make({
      name: "cut-removed-while-starting",
      continueThreadsAfterServerUpdate: true,
      providers: {
        codex_work: {
          driver: "codex",
          scriptOpenSession: true,
          capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
          registered: () => registered,
        },
      },
    });
    const t1 = Thread.ref("cut-removed-while-starting");
    return removable(
      runningScripted(t1),
      lostWhileRunning(t1),
      Story.updateSettings({ providerInstances: {} }),
      Story.run(
        "remove the provider instance",
        Effect.sync(() => {
          registered = false;
        }),
      ),
      Story.fail(
        Provider.openSession,
        (call) =>
          new ProviderAdapter.ProviderAdapterOpenSessionError({
            driver: call.driver,
            providerSessionId: call.providerSessionId,
            cause: "Provider configuration changed before session start.",
          }),
      ),
      // Before a continuation that failed to start is started again, which takes a minute.
      everyAttempt,
      Story.runs(t1, ["cancelled", "failed"]),
      refused(t1),
      Story.projection(t1, (p) =>
        assert.deepEqual(
          p.turnItems.filter((item) => item.runId === p.runs[1]?.id && item.type === "error"),
          [],
        ),
      ),
      Story.advance("5 minutes"),
      Story.projection(t1, (p) => assert.lengthOf(notices(p), 1)),
    );
  });

  it.effect("keeps a queued agent message held when a starting continuation is refused", () => {
    const { scripted } = startingProvider("cut-off-queued");
    const t1 = Thread.ref("cut-off-queued");
    return scripted(
      runningScripted(t1),
      Story.when(Thread.queue(t1, "report back", { createdBy: "agent", creationSource: "mcp" })),
      lostWhileRunning(t1),
      turnOff,
      Story.succeed(Provider.openSession),
      Story.runs(t1, ["cancelled", "queued:held", "failed"]),
      refused(t1),
    );
  });

  it.effect("settles a delegated task whose starting continuation is refused", () => {
    const { scripted } = startingProvider("cut-off-delegated");
    const parent = Thread.ref("cut-off-delegating-parent");
    const child = Thread.ref("cut-off-delegating-child");
    return scripted(
      runningScripted(parent),
      Story.when(Thread.delegate(parent, "child job", { as: child, completionWake: "always" })),
      opened(child),
      Story.turnStarts(child, /child job/),
      lostWhileRunning(child),
      turnOff,
      Story.succeed(Provider.openSession),
      refused(child),
      // The task ends as it does when the refusal comes before the continuation is dispatched.
      Story.projection(parent, (p) => assert.equal(p.subagents[0]?.status, "cancelled")),
    );
  });

  it.effect("ends a delegated task whose cut child turn is refused before it is dispatched", () => {
    const parent = Thread.ref("cut-off-early-parent");
    const child = Thread.ref("cut-off-early-child");
    return story(
      Story.runningTurn(parent, "coordinate"),
      Story.when(Thread.delegate(parent, "child job", { as: child, completionWake: "always" })),
      Story.turnStarts(child, /child job/),
      Story.emitBeforeEffects(lost(child)),
      turnOff,
      Story.projection(child, (p) => assert.include(notices(p)[0], "turned off")),
      Story.projection(parent, (p) => assert.equal(p.subagents[0]?.status, "cancelled")),
    );
  });

  it.effect("does not tell a continued turn's reader to retry it", () => {
    const t1 = Thread.ref("cut-no-retry-advice");
    const errors = (projection: OrchestrationV2ThreadProjection) =>
      projection.turnItems.flatMap((item) => (item.type === "error" ? [item.failure.message] : []));
    return story(
      Story.runningTurn(t1, "work"),
      Story.emit(
        Provider.turnFailed(t1, {
          message: "The agent process exited. Check the server logs, then retry the turn.",
          class: "transport_error",
          runtimeLost: true,
        }),
      ),
      Story.turnStarts(t1),
      Story.projection(t1, (p) =>
        assert.deepEqual(errors(p), ["The agent process exited. Check the server logs."]),
      ),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });

  it.effect("keeps a delegated task open while its cut child turn is continued", () => {
    const parent = Thread.ref("cut-delegating-parent");
    const child = Thread.ref("cut-delegating-child");
    return story(
      Story.runningTurn(parent, "coordinate"),
      Story.when(Thread.delegate(parent, "child job", { as: child, completionWake: "always" })),
      Story.turnStarts(child, /child job/),
      Story.emit(Provider.turnCompleted(parent)),

      Story.emit(lost(child)),
      Story.turnStarts(child),
      Story.projection(parent, (p) => assert.equal(p.subagents[0]?.status, "running")),
      Story.emit(Provider.assistantMessage(child, "DONE")),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(parent),
      Story.projection(parent, (p) => {
        assert.equal(p.subagents[0]?.status, "completed");
        assert.include(p.subagents[0]?.result, "DONE");
      }),
      Story.emit(Provider.turnCompleted(parent)),
    );
  });

  it.effect("still wakes for awaited work when the provider exits as its turn completes", () => {
    const backgroundStory = Story.make({
      name: "exit-on-completion",
      providers: {
        claudeAgent: { driver: "claudeAgent", backgroundTasksEndWithProcess: true },
      },
    });
    const t1 = Thread.ref("exit-on-completion");
    return backgroundStory(
      Story.runningTurn(t1, "work"),
      Story.emit(
        Provider.backgroundTasks(t1, [
          { taskId: "b8sleep180", kind: "command", description: "sleep 180", awaited: true },
        ]),
      ),
      Story.emit(Provider.noWait(Provider.turnCompleted(t1))),
      Story.emit(Provider.streamEnded(t1)),
      Story.turnStarts(t1, /b8sleep180/),
    );
  });

  it.effect("tells the continued turn what background work the lost provider took", () => {
    const backgroundStory = Story.make({
      name: "cut-background",
      providers: {
        claudeAgent: { driver: "claudeAgent", backgroundTasksEndWithProcess: true },
      },
    });
    const t1 = Thread.ref("cut-background-work");
    const sleep = {
      taskId: "b8sleep180",
      kind: "command" as const,
      description: "sleep 180",
      awaited: true as const,
    };
    return backgroundStory(
      Story.runningTurn(t1, "work"),
      Story.emit(Provider.backgroundTasks(t1, [sleep])),
      // What the Claude adapter sends when its process exits: the loss, then a failed turn.
      Story.emit(Provider.backgroundWorkLost(t1, [sleep])),
      Story.emit(Provider.backgroundTasks(t1, [])),
      Story.emit(lost(t1)),
      Story.turnStarts(t1, /b8sleep180/),
      // Recorded before the run ends, so the continuation cannot be written without it.
      Story.events(t1, (events) => {
        const recorded = events.findIndex((e) => e.type === "run.background-work-cancelled");
        const cut = events.findIndex(
          (e) => e.type === "run.updated" && e.payload.status === "cancelled",
        );
        assert.isAtLeast(recorded, 0);
        assert.isBelow(recorded, cut);
      }),
    );
  });

  it.effect("says nothing about a finished turn whose background work is not restarted", () => {
    const backgroundStory = Story.make({
      name: "settled-refusal",
      providers: {
        claudeAgent: { driver: "claudeAgent", backgroundTasksEndWithProcess: true },
      },
    });
    const t1 = Thread.ref("settled-refusal");
    return backgroundStory(
      Story.runningTurn(t1, "work"),
      Story.emit(
        Provider.backgroundTasks(t1, [
          { taskId: "b8sleep180", kind: "command", description: "sleep 180", awaited: true },
        ]),
      ),
      Story.emit(Provider.noWait(Provider.turnCompleted(t1))),
      Story.updateSettings({
        providerInstances: {
          [ProviderInstanceId.make("claudeAgent")]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            enabled: false,
          },
        },
      }),
      Story.emit(Provider.streamEnded(t1)),
      Story.runs(t1, ["completed"]),
      Story.projection(t1, (p) => assert.deepEqual(notices(p), [])),
    );
  });

  it.effect("says nothing when the retry for a finished turn's lost work is refused", () => {
    const backgroundStory = Story.make({
      name: "settled-retry-refusal",
      providers: {
        claudeAgent: { driver: "claudeAgent", backgroundTasksEndWithProcess: true },
      },
    });
    const t1 = Thread.ref("settled-retry-refusal");
    return backgroundStory(
      Story.runningTurn(t1, "work"),
      Story.emit(
        Provider.backgroundTasks(t1, [
          { taskId: "b8sleep180", kind: "command", description: "sleep 180", awaited: true },
        ]),
      ),
      Story.emit(Provider.noWait(Provider.turnCompleted(t1))),
      Story.emit(Provider.streamEnded(t1)),
      Story.call(Provider.startTurn, { threadId: t1, text: /b8sleep180/ }),
      Story.fail(
        Provider.startTurn,
        Provider.startError("session busy", { refusedBeforePrompt: true }),
      ),
      Story.when(Thread.snooze(t1, "2099-01-01T00:00:00.000Z")),
      Story.advance("1 minute"),
      Story.runs(t1, ["completed", "failed"]),
      Story.projection(t1, (p) => assert.deepEqual(notices(p), [])),
    );
  });

  const tick = {
    createdBy: "agent" as const,
    creationSource: "server" as const,
    scheduledTaskId: ScheduledTaskId.make("task:cut-tick"),
    freshContext: true,
  };

  const scheduledRunCut = (thread: ThreadId) => [
    Story.when(Thread.create(thread)),
    Story.when(Thread.send(thread, "first tick", tick)),
    Story.turnStarts(thread, /first tick/),
    Story.emit(Provider.turnRunning(thread)),
    Story.when(Thread.queue(thread, "second tick", tick), Thread.queue(thread, "mine")),
  ];

  it.effect("releases a scheduled tick when the cut turn is not continued", () => {
    const t1 = Thread.ref("cut-declined-tick");
    return story(
      ...scheduledRunCut(t1),
      Story.emitBeforeEffects(lost(t1)),
      Story.updateSettings({ continueThreadsAfterServerUpdate: false }),
      Story.turnStarts(t1, /second tick/),
      Story.projection(t1, (p) => assert.isTrue(p.runs[2]?.queueHeld)),
    );
  });

  it.effect("releases a scheduled tick when the continuation itself fails", () => {
    const t1 = Thread.ref("cut-failed-tick");
    return story(
      ...scheduledRunCut(t1),
      Story.emit(lost(t1)),
      Story.turnStarts(t1),
      Story.emit(Provider.turnFailed(t1, { message: "still down", class: "transport_error" })),
      Story.turnStarts(t1, /second tick/),
    );
  });

  const refuseStart = (thread: ThreadId) => [
    Story.call(Provider.startTurn, { threadId: thread }),
    Story.fail(
      Provider.startTurn,
      Provider.startError("session busy", { refusedBeforePrompt: true }),
    ),
  ];
  const stillDown = (thread: ThreadId) =>
    Story.emit(Provider.turnFailed(thread, { message: "still down", class: "transport_error" }));
  const tickReleased = (thread: ThreadId) => [
    Story.turnStarts(thread, /second tick/),
    // What the person queued still waits for them.
    Story.projection(thread, (p) => {
      const mine = p.messages.find((message) => message.text === "mine");
      assert.isTrue(p.runs.find((run) => run.userMessageId === mine?.id)?.queueHeld);
    }),
  ];

  it.effect.each([
    {
      name: "a retry finds continuing turned off",
      steps: (t: ThreadId) => [
        Story.emit(lost(t)),
        refuseStart(t),
        Story.updateSettings({ continueThreadsAfterServerUpdate: false }),
        Story.advance("1 minute"),
      ],
    },
    {
      name: "every start retry is refused",
      steps: (t: ThreadId) => [
        Story.emit(lost(t)),
        refuseStart(t),
        Story.advance("1 minute"),
        refuseStart(t),
        Story.advance("3 minutes"),
        refuseStart(t),
      ],
    },
    {
      name: "a retry starts and then fails",
      steps: (t: ThreadId) => [
        Story.emit(lost(t)),
        refuseStart(t),
        Story.advance("61 seconds"),
        Story.turnStarts(t),
        stillDown(t),
      ],
    },
    {
      name: "the server restarts on the continuation and the next one fails",
      steps: (t: ThreadId) => [
        Story.emit(lost(t)),
        Story.turnStarts(t),
        Story.reconcile("startup"),
        Story.turnStarts(t),
        stillDown(t),
      ],
    },
    {
      name: "restarts reach the loss limit",
      steps: (t: ThreadId) => [
        ...[1, 2, 3].flatMap(() => [
          Story.advance("8 minutes"),
          Story.reconcile("startup"),
          Story.turnStarts(t),
        ]),
        Story.advance("8 minutes"),
        Story.reconcile("startup"),
      ],
    },
    {
      name: "a restart's own continuation fails",
      steps: (t: ThreadId) => [Story.reconcile("startup"), Story.turnStarts(t), stillDown(t)],
    },
  ])("releases a scheduled tick when $name", ({ name, steps }) => {
    const t1 = Thread.ref(`cut-tick-${name.replaceAll(/[^a-z]+/g, "-")}`);
    return story(...scheduledRunCut(t1), ...steps(t1), ...tickReleased(t1));
  });

  it.effect("still says the runtime exited when a lost turn's continuation is retried", () => {
    const t1 = Thread.ref("cut-retry-wording");
    return story(
      Story.runningTurn(t1, "work"),
      Story.emit(lost(t1)),
      refuseStart(t1),
      Story.advance("1 minute"),
      Story.turnStarts(t1),
      Story.projection(t1, (p) => {
        assert.deepEqual(
          p.messages.flatMap((m) => (m.notification ? [m.notification.summary] : [])),
          [
            "The agent runtime exited and T3 Code resumed this turn",
            "The agent runtime exited and T3 Code resumed this turn",
          ],
        );
      }),
    );
  });

  const retryPending = (p: OrchestrationV2ThreadProjection) =>
    p.runs.flatMap((run) => (run.restartRetryPending === true ? [run.ordinal] : []));

  it.effect("marks a continuation waiting to start again until it starts", () => {
    const t1 = Thread.ref("cut-retry-marked");
    return story(
      Story.runningTurn(t1, "work"),
      Story.emit(lost(t1)),
      refuseStart(t1),
      Story.projection(t1, (p) => assert.deepEqual(retryPending(p), [2])),
      Story.advance("1 minute"),
      Story.projection(t1, (p) => assert.deepEqual(retryPending(p), [])),
      refuseStart(t1),
      Story.projection(t1, (p) => assert.deepEqual(retryPending(p), [3])),
      Story.advance("3 minutes"),
      refuseStart(t1),
      Story.projection(t1, (p) => assert.deepEqual(retryPending(p), [])),
    );
  });

  it.effect("does not start again a continuation stopped while it waits", () => {
    const t1 = Thread.ref("cut-retry-stopped");
    return story(
      Story.runningTurn(t1, "work"),
      Story.emit(lost(t1)),
      refuseStart(t1),
      // What a client's Stop sends.
      Story.when(Thread.interrupt(t1, { run: 1, holdQueue: true })),
      Story.advance("1 minute"),
      Story.runs(t1, ["cancelled", "failed"]),
      Story.shell(t1, (shell) => {
        assert.include(shell.lastError ?? "", "could not start");
        assert.notMatch(shell.lastError ?? "", /retry the turn/iu);
      }),
      Story.projection(t1, (p) => {
        assert.deepEqual(retryPending(p), []);
        assert.isTrue(
          p.turnItems.some(
            (item) => item.type === "run_interrupt_result" && item.runId === p.runs[1]?.id,
          ),
        );
        assert.include(notices(p)[0], "stopped");
      }),
    );
  });

  it.effect("does not start again a continuation whose thread was archived while it waits", () => {
    const t1 = Thread.ref("cut-retry-archived");
    return story(
      Story.runningTurn(t1, "work"),
      Story.emit(lost(t1)),
      refuseStart(t1),
      Story.projection(t1, (p) => assert.deepEqual(retryPending(p), [2])),
      Story.when(Thread.archive(t1)),
      Story.call(Provider.unloadThread),
      Story.succeed(Provider.unloadThread),
      Story.when(Thread.unarchive(t1)),
      Story.projection(t1, (p) => assert.deepEqual(retryPending(p), [])),
      Story.advance("1 minute"),
      Story.runs(t1, ["cancelled", "failed"]),
      Story.projection(t1, (p) => {
        assert.lengthOf(notices(p), 1);
        assert.include(notices(p)[0], "archived");
      }),
    );
  });

  it.effect("does not retry a continuation whose thread was archived as it started", () => {
    const t1 = Thread.ref("cut-start-archived");
    return story(
      Story.runningTurn(t1, "work"),
      Story.emit(lost(t1)),
      Story.call(Provider.startTurn, { threadId: t1 }),
      Story.when(Thread.archive(t1)),
      Story.when(Thread.unarchive(t1)),
      Story.fail(
        Provider.startTurn,
        Provider.startError("session busy", { refusedBeforePrompt: true }),
      ),
      Story.call(Provider.unloadThread),
      Story.succeed(Provider.unloadThread),
      Story.projection(t1, (p) => assert.deepEqual(retryPending(p), [])),
      Story.advance("1 minute"),
      Story.runs(t1, ["cancelled", "failed"]),
    );
  });

  it.effect("ends a delegated task whose child is deleted while its continuation waits", () => {
    const parent = Thread.ref("cut-retry-deleted-parent");
    const child = Thread.ref("cut-retry-deleted-child");
    return story(
      Story.runningTurn(parent, "coordinate"),
      Story.when(Thread.delegate(parent, "child job", { as: child, completionWake: "always" })),
      Story.turnStarts(child, /child job/),
      Story.emit(lost(child)),
      refuseStart(child),
      Story.when(Thread.delete(child)),
      Story.call(Provider.unloadThread, { threadId: child }),
      Story.succeed(Provider.unloadThread),
      Story.call(Provider.steerTurn, { threadId: parent, delegatedCompletion: true }),
      Story.succeed(Provider.steerTurn),
      Story.projection(parent, (p) => assert.equal(p.subagents[0]?.status, "failed")),
    );
  });

  it.effect("settles a thread whose continuation waits to start again only after a Stop", () => {
    const t1 = Thread.ref("cut-retry-settled");
    return story(
      Story.runningTurn(t1, "work"),
      Story.emit(lost(t1)),
      refuseStart(t1),
      Story.when(Thread.settle(t1)),
      Story.rejected("OrchestratorDispatchError", /Stop it before settling/),
      Story.when(Thread.interrupt(t1, { run: 1, holdQueue: true })),
      Story.when(Thread.settle(t1)),
      // The stopped continuation holds back nothing that comes after it.
      Story.call(Provider.unloadThread),
      Story.succeed(Provider.unloadThread),
      Story.when(Thread.unsettle(t1)),
      Story.advance("1 minute"),
      Story.runs(t1, ["cancelled", "failed"]),
      Story.projection(t1, (p) => assert.include(notices(p)[0], "stopped")),
    );
  });

  it.effect("ends a delegated task whose child is archived while its continuation waits", () => {
    const parent = Thread.ref("cut-retry-archived-parent");
    const child = Thread.ref("cut-retry-archived-child");
    return story(
      Story.runningTurn(parent, "coordinate"),
      Story.when(Thread.delegate(parent, "child job", { as: child, completionWake: "always" })),
      Story.turnStarts(child, /child job/),
      Story.emit(lost(child)),
      refuseStart(child),
      Story.projection(parent, (p) => assert.equal(p.subagents[0]?.status, "running")),
      Story.when(Thread.archive(child)),
      Story.call(Provider.unloadThread, { threadId: child }),
      Story.succeed(Provider.unloadThread),
      Story.call(Provider.steerTurn, { threadId: parent, delegatedCompletion: true }),
      Story.succeed(Provider.steerTurn),
      Story.projection(parent, (p) => assert.equal(p.subagents[0]?.status, "failed")),
    );
  });

  it.effect("continues a turn the server restarted on while its lost stream was settling", () => {
    const t1 = Thread.ref("cut-restart-window");
    return story(
      Story.runningTurn(t1, "work"),
      Story.emit(Provider.noWait(Provider.streamFailed(t1, { cause: "provider process exited" }))),
      // The server dies before the turn's end is stored.
      Story.call(Provider.interruptTurn, { threadId: t1 }),
      Story.reconcile("startup", { abortInFlightCalls: true }),
      // Its pending interrupt call belongs to the dead server.
      Story.succeed(Provider.interruptTurn),
      Story.turnStarts(t1),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["cancelled", "completed"]),
    );
  });
});

describe("Spec: Restored database", () => {
  const story = Story.make({ name: "restored-database", continueThreadsAfterServerUpdate: false });

  // Checkpoint refs live in the repository, so a restored database does not take them back.
  it.effect("gives a run started after a restore its own identity and starting state", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const cwd = yield* checkpointWorkspace("restored-database");
      const file = path.join(cwd, "state.txt");
      const thread = Thread.ref("restored");
      const write = (contents: string) =>
        Story.run(`write ${contents}`, fs.writeFileString(file, `${contents}\n`));
      const lost: Array<RunId> = [];
      let startRef = "";
      const completedTurn = (
        start: string,
        prompt: string,
        whileRunning: ReadonlyArray<Step> = [],
      ) => [
        write(`${start}-start`),
        Story.when(Thread.send(thread, prompt)),
        ...Story.turnStarts(thread, prompt),
        ...whileRunning,
        write(`${start}-end`),
        Story.emit(Provider.turnCompleted(thread)),
      ];

      yield* story(
        Story.when(Thread.create(thread, { worktreePath: cwd })),
        Story.backUpDatabase(),
        completedTurn("lost", "first"),
        Story.projection(thread, ({ runs }) => {
          lost.push(runs[0]!.id);
        }),

        Story.restoreDatabase(),
        // The new run is running, so an id shared with the lost run would stop it.
        completedTurn("kept", "second", [
          Story.when({
            _tag: "CommandBuilder",
            label: "interrupt the lost run",
            threadId: thread,
            build: (ctx, threadId) =>
              Effect.succeed({
                type: "run.interrupt",
                commandId: ctx.nextCommandId("interrupt-lost"),
                threadId,
                runId: lost[0]!,
              }),
          }),
          Story.rejected("OrchestratorDispatchError", /not interruptible/i),
        ]),
        Story.projection(thread, ({ runs, checkpoints }) => {
          assert.notEqual(runs[0]!.id, lost[0]);
          startRef = checkpoints.find((checkpoint) => checkpoint.ordinalWithinScope === 0)!.ref;
        }),
        Story.run(
          "the new run's starting checkpoint holds its own starting state",
          Effect.suspend(() =>
            spawner
              .string(ChildProcess.make("git", ["show", `${startRef}:state.txt`], { cwd }))
              .pipe(Effect.map((contents) => assert.equal(contents, "kept-start\n"))),
          ),
        ),

        Story.when(Thread.rollback(thread, 0)),
        Story.call(Provider.rollbackThread, { threadId: thread }),
        Story.succeed(Provider.rollbackThread),
        Story.run(
          "the rewind restores the new run's starting state",
          fs
            .readFileString(file)
            .pipe(Effect.map((contents) => assert.equal(contents, "kept-start\n"))),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

// A turn whose end state was never captured is still diffed, from the next run's starting snapshot.
describe("Spec: Turns without an end snapshot", () => {
  const story = Story.make({ name: "uncaptured-turns", continueThreadsAfterServerUpdate: false });

  const workspace = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const git = (cwd: string, args: ReadonlyArray<string>) =>
      spawner.string(ChildProcess.make("git", args, { cwd })).pipe(Effect.asVoid);
    const turn = (cwd: string, thread: ReturnType<typeof Thread.ref>, contents: string) => [
      Story.when(Thread.send(thread, contents)),
      ...Story.turnStarts(thread, contents),
      Story.run(
        `write ${contents}`,
        fs.writeFileString(path.join(cwd, "state.txt"), `${contents}\n`),
      ),
      Story.emit(Provider.turnCompleted(thread)),
    ];
    return { fs, path, git, turn };
  });

  it.effect("diffs across the turn during which Git was initialised", () =>
    Effect.gen(function* () {
      const { fs, git, turn } = yield* workspace;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-story-git-init-" });
      const thread = Thread.ref("git-init");

      yield* story(
        Story.when(Thread.create(thread, { worktreePath: cwd })),
        turn(cwd, thread, "one"),
        Story.run("initialise Git", git(cwd, ["init"])),
        turn(cwd, thread, "two"),
        turn(cwd, thread, "three"),
        Story.diff(thread, { from: 0, to: 2 }, (diff) => {
          assert.include(diff, "-one");
          assert.include(diff, "+two");
        }),
        Story.diff(thread, { from: 0, to: 3 }, (diff) => {
          assert.include(diff, "-one");
          assert.include(diff, "+three");
        }),
        Story.diff(thread, { from: 1, to: 3 }, (diff) => {
          assert.include(diff, "-one");
          assert.include(diff, "+three");
        }),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("diffs from a turn whose capture ended in an error", () =>
    Effect.gen(function* () {
      const { fs, path, git, turn } = yield* workspace;
      const cwd = yield* checkpointWorkspace("uncaptured-turns");
      const thread = Thread.ref("capture-error");
      // A required clean filter that fails stops Git adding the file, so the capture fails.
      const broken = path.join(cwd, "state.broken");

      yield* story(
        Story.when(Thread.create(thread, { worktreePath: cwd })),
        Story.when(Thread.send(thread, "one")),
        ...Story.turnStarts(thread, "one"),
        Story.run(
          "write one and leave a file Git cannot add",
          Effect.gen(function* () {
            yield* fs.writeFileString(path.join(cwd, "state.txt"), "one\n");
            yield* git(cwd, ["config", "filter.broken.clean", "false"]);
            yield* git(cwd, ["config", "filter.broken.required", "true"]);
            yield* fs.writeFileString(
              path.join(cwd, ".git", "info", "attributes"),
              "*.broken filter=broken\n",
            );
            yield* fs.writeFileString(broken, "broken\n");
          }),
        ),
        Story.emit(Provider.turnCompleted(thread)),
        Story.projection(thread, ({ checkpoints }) => {
          assert.equal(
            checkpoints.find((checkpoint) => checkpoint.ordinalWithinScope === 1)?.status,
            "error",
          );
        }),
        Story.run("remove the file", fs.remove(broken)),
        turn(cwd, thread, "two"),
        turn(cwd, thread, "three"),
        Story.diff(thread, { from: 1, to: 3 }, (diff) => {
          assert.include(diff, "-one");
          assert.include(diff, "+three");
        }),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
