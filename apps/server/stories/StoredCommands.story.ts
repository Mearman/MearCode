import { assert, describe, it } from "@effect/vitest";
import { CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2SeenThread,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Effect from "effect/Effect";

import type { ProviderEventBuilder } from "../testkit/story/ProviderEvents.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";
import type { CommandBuilder, CommandContext } from "../testkit/story/ThreadCommands.ts";

const ask = "approval-required" as const;
const full = "full-access" as const;

/** What a device last showed of a thread, and what it stored while that was on screen. */
const deviceOn = (threadId: ThreadId) => {
  let seen: OrchestrationV2SeenThread | undefined;
  return {
    looks: Story.shell(threadId, ({ sendState, ...shell }) => {
      const { holdCauses = [], ...changes } = sendState ?? {};
      seen = {
        ...changes,
        runtimeMode: shell.runtimeMode,
        interactionMode: shell.interactionMode,
        latestRunId: shell.activeRunId ?? shell.latestRunId,
        holdCauses,
        ownCommandIds: [],
      };
    }),
    stored: (
      command: CommandBuilder,
      options: {
        readonly own?: ReadonlyArray<string>;
        readonly runtimeMode?: RuntimeMode;
        readonly interactionMode?: ProviderInteractionMode;
      } = {},
    ) => {
      const { own = [], ...modes } = options;
      return Thread.stored(command, () => {
        assert.isDefined(seen);
        return {
          ...modes,
          seen: { ...seen, ownCommandIds: own.map((id) => CommandId.make(id)) },
        };
      });
    },
  };
};

const questions = [{ id: "q", header: "Clean up", question: "Delete these?", options: [] }];

/** A question with its card, which the provider waits on or which is answered with a message. */
const asksQuestion = (t: ThreadId, mode: "live" | "message"): ProviderEventBuilder => {
  const request = Provider.userInputRequest(t, { id: "ask", responseMode: "message" });
  return {
    ...request,
    build: (turn, ctx) =>
      Effect.map(request.build(turn, ctx), (built) => ({
        ...built,
        events: built.events.map((event) => {
          if (event.type === "turn_item.updated" && event.turnItem.type === "user_input_request") {
            const { responseMode: _, ...item } = event.turnItem;
            return {
              ...event,
              turnItem: {
                ...item,
                questions,
                ...(mode === "message" ? { responseMode: "message" as const } : {}),
              },
            };
          }
          return event.type === "runtime_request.updated" && mode === "live"
            ? {
                ...event,
                runtimeRequest: {
                  ...event.runtimeRequest,
                  responseCapability: {
                    type: "live" as const,
                    providerSessionId: turn.providerSessionId,
                  },
                },
              }
            : event;
        }),
      })),
  };
};
const answers = (t: ThreadId) => Thread.respond(t, "ask", { answers: { q: "Yes" } });
const answerText = /Delete these\?\nYes$/;

const questionIs = (t: ThreadId, status: "pending" | "resolved") =>
  Story.projection(t, ({ runtimeRequests }) =>
    assert.equal(runtimeRequests.find((request) => request.id === "ask")?.status, status),
  );
const modeIs = (t: ThreadId, mode: RuntimeMode) =>
  Story.projection(t, ({ thread }) => assert.equal(thread.runtimeMode, mode));
const refused = (reason: "mode-changed" | "stopped-or-held") =>
  Story.rejected("OrchestratorDispatchError", /after this was written/, reason);

const finishedTurn = (t: ThreadId, text: string) => [
  Story.when(Thread.send(t, text)),
  Story.turnStarts(t, text),
  Story.emit(Provider.turnCompleted(t)),
];

describe("Spec: What a stored message was written against", () => {
  const story = Story.make({ name: "stored-seen", continueThreadsAfterServerUpdate: false });
  const start = (t: ThreadId, runtimeMode: RuntimeMode = ask) => [
    Story.when(Thread.create(t, { runtimeMode })),
    ...finishedTurn(t, "first"),
  ];

  it.effect("takes the modes with the message, and neither when it is refused", () => {
    const t = Thread.ref("stored-modes");
    const device = deviceOn(t);
    return story(
      ...start(t),
      device.looks,
      Story.when(
        device.stored(Thread.send(t, "go on"), { runtimeMode: full, interactionMode: "plan" }),
      ),
      Story.turnStarts(t, "go on"),
      Story.emit(Provider.turnCompleted(t)),
      Story.projection(t, ({ thread }) => {
        assert.equal(thread.runtimeMode, full);
        assert.equal(thread.interactionMode, "plan");
      }),

      // The device still shows the thread as it was before its own message.
      Story.when(device.stored(Thread.send(t, "late"), { runtimeMode: ask })),
      refused("mode-changed"),
      modeIs(t, full),
      Story.runs(t, ["completed", "completed"]),
    );
  });

  it.effect("refuses one written before a mode that was changed and changed back", () => {
    const t = Thread.ref("stored-mode-back");
    const device = deviceOn(t);
    return story(
      ...start(t),
      device.looks,
      Story.when(Thread.setRuntimeMode(t, full), Thread.setRuntimeMode(t, ask)),
      Story.when(device.stored(Thread.send(t, "go on"), { runtimeMode: full })),
      refused("mode-changed"),
      modeIs(t, ask),

      // An interaction mode counts by itself, also for a message that chooses none.
      device.looks,
      Story.when(Thread.setInteractionMode(t, "plan"), Thread.setInteractionMode(t, "default")),
      Story.when(device.stored(Thread.send(t, "go on"))),
      refused("mode-changed"),

      // Written after that was shown, it goes through.
      device.looks,
      Story.when(device.stored(Thread.send(t, "go on"), { runtimeMode: full })),
      Story.turnStarts(t, "go on"),
      modeIs(t, full),
    );
  });

  it.effect("accepts two of one device that choose the same mode", () => {
    const t = Thread.ref("stored-mode-twice");
    const device = deviceOn(t);
    return story(
      ...start(t),
      device.looks,
      Story.when(
        Thread.withId(device.stored(Thread.send(t, "one"), { runtimeMode: full }), "one"),
        device.stored(Thread.send(t, "two"), { runtimeMode: full, own: ["one"] }),
      ),
      Story.turnStarts(t, "one"),
      Story.emit(Provider.turnCompleted(t)),
      Story.turnStarts(t, "two"),
      modeIs(t, full),
    );
  });

  it.effect("refuses the second when somebody else lowers the mode between them", () => {
    const t = Thread.ref("stored-mode-between");
    const device = deviceOn(t);
    return story(
      ...start(t),
      device.looks,
      Story.when(Thread.withId(device.stored(Thread.send(t, "one"), { runtimeMode: full }), "one")),
      Story.turnStarts(t, "one"),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(Thread.setRuntimeMode(t, ask)),
      Story.when(device.stored(Thread.send(t, "two"), { runtimeMode: full, own: ["one"] })),
      refused("mode-changed"),
      modeIs(t, ask),
    );
  });

  it.effect("refuses one when a build that records nothing changed the mode after its own", () => {
    const t = Thread.ref("stored-mode-unrecorded");
    const device = deviceOn(t);
    return story(
      ...start(t),
      device.looks,
      Story.when(Thread.withId(device.stored(Thread.send(t, "one"), { runtimeMode: full }), "one")),
      Story.turnStarts(t, "one"),
      Story.emit(Provider.turnCompleted(t)),
      Story.changeModeUnrecorded(t, ask),
      Story.when(device.stored(Thread.send(t, "two"), { own: ["one"] })),
      refused("mode-changed"),

      // Once that is on screen, the last recorded change is still the device's own.
      device.looks,
      Story.when(device.stored(Thread.send(t, "two"), { own: ["one"] })),
      Story.turnStarts(t, "two"),
      modeIs(t, ask),
    );
  });

  it.effect("refuses one written before a Stop, also once the thread ran on", () => {
    const t = Thread.ref("stored-stop");
    const device = deviceOn(t);
    return story(
      Story.runningTurn(t, "first"),
      device.looks,
      Story.when(Thread.stop(t)),
      Story.turnInterrupts(t),
      ...finishedTurn(t, "someone went on"),
      Story.when(device.stored(Thread.send(t, "go on"))),
      refused("stopped-or-held"),
      Story.runs(t, ["interrupted", "completed"]),

      device.looks,
      Story.when(device.stored(Thread.send(t, "go on"))),
      Story.turnStarts(t, "go on"),
    );
  });

  it.effect(
    "accepts one written after the device's own Stop, which hides no change of mode",
    () => {
      const t = Thread.ref("stored-own-stop");
      const device = deviceOn(t);
      const stop = Thread.withId(Thread.interrupt(t, { holdQueue: true }), "own-stop");
      return story(
        Story.runningTurn(t, "first"),
        Story.when(Thread.queue(t, "waiting")),
        device.looks,
        Story.when(stop),
        Story.turnInterrupts(t),
        Story.runs(t, ["interrupted", "queued:held"]),
        // Its hold is the Stop's own, so the message releases it.
        Story.when(device.stored(Thread.send(t, "after"), { own: ["own-stop"] })),
        Story.turnStarts(t, "after"),
        Story.emit(Provider.turnCompleted(t)),
        Story.turnStarts(t, "waiting"),
        Story.emit(Provider.turnCompleted(t)),

        device.looks,
        Story.when(Thread.setRuntimeMode(t, ask)),
        Story.when(Thread.withId(Thread.stop(t), "own-stop-2")),
        Story.when(
          device.stored(Thread.send(t, "too late"), { own: ["own-stop-2"], runtimeMode: full }),
        ),
        refused("mode-changed"),
        modeIs(t, ask),
      );
    },
  );

  it.effect("applies the device's Stop and refuses its message when the mode was lowered", () => {
    const t = Thread.ref("stored-stop-lowered");
    const device = deviceOn(t);
    const stop = Thread.withId(Thread.interrupt(t, { holdQueue: true }), "own-stop");
    return story(
      Story.runningTurn(t, "first"),
      device.looks,
      Story.when(Thread.setRuntimeMode(t, ask)),
      Story.when(stop),
      Story.turnInterrupts(t),
      Story.when(device.stored(Thread.send(t, "after"), { own: ["own-stop"], runtimeMode: full })),
      refused("mode-changed"),
      modeIs(t, ask),
      Story.runs(t, ["interrupted"]),
    );
  });

  it.effect("compares an answer that becomes a message, and steers only the run shown", () => {
    const t = Thread.ref("stored-answer");
    const device = deviceOn(t);
    return story(
      Story.runningTurn(t, "first"),
      Story.emit(asksQuestion(t, "message")),
      Story.emit(Provider.turnCompleted(t)),
      device.looks,
      Story.when(Thread.setInteractionMode(t, "plan")),
      Story.when(device.stored(answers(t))),
      refused("mode-changed"),
      questionIs(t, "pending"),

      device.looks,
      Story.when(Thread.send(t, "someone went on")),
      Story.turnStarts(t, "someone went on"),
      Story.when(device.stored(answers(t))),
      questionIs(t, "resolved"),
      Story.runs(t, ["completed", "running", "queued"]),
      Story.emit(Provider.turnCompleted(t)),
      Story.turnStarts(t, answerText),
    );
  });

  it.effect("compares nothing for an answer that a provider waits on", () => {
    const t = Thread.ref("stored-answer-live");
    const device = deviceOn(t);
    return story(
      Story.runningTurn(t, "first"),
      Story.emit(asksQuestion(t, "live")),
      device.looks,
      Story.when(Thread.setInteractionMode(t, "plan")),
      Story.when(device.stored(answers(t))),
      questionIs(t, "resolved"),
      Story.call(Provider.respondToRuntimeRequest, { threadId: t }),
      Story.succeed(Provider.respondToRuntimeRequest),
    );
  });
});

describe("Spec: A stored command between a restart and the turn it cut", () => {
  const codex = { driver: "codex" };
  const story = Story.make({
    name: "stored-restart",
    continueThreadsAfterServerUpdate: true,
    providers: { codex, other: codex },
  });
  const continuesThen = (t: ThreadId, text: string | RegExp) => [
    Story.turnStarts(t, /Continue where you left off/),
    Story.emit(Provider.turnCompleted(t)),
    Story.turnStarts(t, text),
    Story.emit(Provider.turnCompleted(t)),
  ];

  for (const [kind, command] of [
    ["message", (t: ThreadId) => Thread.send(t, "stored")],
    ["steer of the cut run", (t: ThreadId) => Thread.steerRun(t, 0, "stored")],
    ["restart of the cut run", (t: ThreadId) => Thread.steerRun(t, 0, "stored", "restart_active")],
  ] as const) {
    it.effect(`lets the turn go on before a ${kind}, which then runs once`, () => {
      const t = Thread.ref("stored-after-cut");
      const device = deviceOn(t);
      let waited = false;
      return story(
        Story.runningTurn(t, "first"),
        device.looks,
        Story.reconcile("startup", { beforeEffects: [device.stored(command(t))] }),
        Story.events(t, (events) => {
          waited = events.some(
            (event) => event.type === "run.updated" && event.payload.queueAwaitsContinuation,
          );
          // Only one that asked to join the turn says why it queued instead.
          assert.equal(
            events.flatMap((event) =>
              event.type === "run.created" && event.payload.status === "queued"
                ? [event.payload.queuedBecause]
                : [],
            )[0],
            kind === "message" ? undefined : "turn_starting",
          );
        }),
        ...continuesThen(t, "stored"),
        Story.projection(t, ({ runs }) => {
          assert.isTrue(waited);
          assert.deepEqual(
            runs.map((run) => run.status),
            ["cancelled", "completed", "completed"],
          );
          assert.isTrue(runs.every((run) => run.queueAwaitsContinuation === undefined));
        }),
      );
    });
  }

  it.effect("lets the turn go on before the answer to a question it had asked", () => {
    const t = Thread.ref("stored-answer-after-cut");
    const device = deviceOn(t);
    return story(
      Story.runningTurn(t, "first"),
      Story.emit(asksQuestion(t, "message")),
      device.looks,
      Story.reconcile("startup", { beforeEffects: [device.stored(answers(t))] }),
      ...continuesThen(t, answerText),
      Story.runs(t, ["cancelled", "completed", "completed"]),
    );
  });

  it.effect("starts the answer at once when the turn had waited for nothing else", () => {
    const t = Thread.ref("stored-answer-kept");
    const device = deviceOn(t);
    return story(
      Story.runningTurn(t, "first"),
      Story.emit(asksQuestion(t, "live")),
      device.looks,
      Story.reconcile("startup", { beforeEffects: [device.stored(answers(t))] }),
      Story.turnStarts(t, answerText),
      Story.emit(Provider.turnCompleted(t)),
      Story.runs(t, ["cancelled", "completed"]),
    );
  });

  it.effect("lets the turn go on first when it had also waited for an approval", () => {
    const t = Thread.ref("stored-answer-beside-approval");
    const device = deviceOn(t);
    return story(
      Story.runningTurn(t, "first"),
      Story.emit(asksQuestion(t, "live")),
      Story.emit(Provider.approvalRequest(t, { id: "approval" })),
      device.looks,
      Story.reconcile("startup", { beforeEffects: [device.stored(answers(t))] }),
      ...continuesThen(t, answerText),
      Story.runs(t, ["cancelled", "completed", "completed"]),
    );
  });

  it.effect("releases a queue held since the restart only for a message that saw it held", () => {
    const t = Thread.ref("stored-held");
    const before = deviceOn(t);
    const after = deviceOn(t);
    return story(
      Story.runningTurn(t, "first"),
      Story.when(Thread.queue(t, "waiting")),
      before.looks,
      Story.reconcile("startup", { beforeEffects: [before.stored(Thread.send(t, "too early"))] }),
      refused("stopped-or-held"),
      Story.turnStarts(t, /Continue where you left off/),
      Story.runs(t, ["cancelled", "queued:held", "running"]),

      // Cut again, now with the hold on screen.
      after.looks,
      Story.advance("1 second"),
      Story.reconcile("startup", { beforeEffects: [after.stored(Thread.send(t, "stored"))] }),
      ...continuesThen(t, "waiting"),
      Story.turnStarts(t, "stored"),
      Story.emit(Provider.turnCompleted(t)),
      Story.projection(t, ({ runs }) =>
        assert.isTrue(
          runs.every((run) => run.status === "completed" || run.status === "cancelled"),
        ),
      ),
    );
  });

  it.effect("tells a queue held since the restart from one that a Stop held", () => {
    const t = Thread.ref("stored-held-anew");
    const device = deviceOn(t);
    const other = deviceOn(t);
    return story(
      Story.runningTurn(t, "first"),
      Story.when(Thread.queue(t, "waiting")),
      Story.when(Thread.withId(Thread.interrupt(t, { holdQueue: true }), "own-stop")),
      Story.turnInterrupts(t),
      Story.shell(t, (shell) => assert.deepEqual(shell.sendState?.holdCauses, ["stopped"])),
      device.looks,
      other.looks,
      Story.when(other.stored(Thread.send(t, "go on"), { own: ["own-stop"] })),
      Story.turnStarts(t, /go on$/),
      Story.reconcile("startup", {
        beforeEffects: [device.stored(Thread.send(t, "too early"), { own: ["own-stop"] })],
      }),
      refused("stopped-or-held"),
      Story.shell(t, (shell) => assert.deepEqual(shell.sendState?.holdCauses, ["restart"])),
      Story.turnStarts(t, /Continue where you left off/),
    );
  });

  it.effect("starts the message when the turn is not continued after all", () => {
    const t = Thread.ref("stored-declined");
    const device = deviceOn(t);
    return story(
      Story.runningTurn(t, "first"),
      device.looks,
      Story.reconcile("startup", {
        beforeEffects: [
          device.stored(Thread.send(t, "stored")),
          // A turn is not continued by another provider than the one it was cut on.
          Thread.setModel(t, { instanceId: ProviderInstanceId.make("other"), model: "other" }),
        ],
      }),
      Story.turnStarts(t, /stored$/),
      Story.runs(t, ["cancelled", "running"]),
    );
  });

  it.effect("refuses a settle, and the turn goes on", () => {
    const t = Thread.ref("stored-settle");
    const settle = Thread.settle(t);
    const rows: Array<Pick<OrchestrationV2ThreadShell, "latestRunId" | "status">> = [];
    const look = ({ latestRunId, status }: OrchestrationV2ThreadShell) => {
      rows.push({ latestRunId, status });
    };
    return story(
      Story.runningTurn(t, "first"),
      Story.shell(t, look),
      Story.reconcile("startup", {
        beforeEffects: [
          {
            ...settle,
            build: (ctx: CommandContext, threadId: ThreadId) =>
              ctx.orchestrator.getThreadShell(threadId).pipe(
                Effect.tap((shell) => Effect.sync(() => shell !== null && look(shell))),
                Effect.orDie,
                Effect.andThen(settle.build(ctx, threadId, threadId)),
              ),
          },
        ],
      }),
      Story.rejected("OrchestratorDispatchError", /is still running/),
      // A snooze is not refused. The device drops it, and a settle too, because the row differs.
      Story.shell(t, () => {
        assert.strictEqual(rows.length, 2);
        assert.notDeepEqual(rows[1], rows[0]);
      }),
      Story.turnStarts(t, /Continue where you left off/),
      Story.runs(t, ["cancelled", "running"]),
    );
  });

  it.effect("settles at once when a Stop reached the cut turn", () => {
    const t = Thread.ref("stored-stopped-settle");
    return story(
      Story.runningTurn(t, "first"),
      Story.reconcile("startup", { beforeEffects: [Thread.stop(t), Thread.settle(t)] }),
      Story.runs(t, ["cancelled"]),
      Story.shell(t, (shell) => assert.isNotNull(shell.settledAt)),
    );
  });

  // The start of the continuation failed, so the next try is a minute away.
  const continuationRetries = (t: ThreadId) => [
    Story.turnStarts(t, /Continue where you left off/),
    Story.emit(
      Provider.turnFailed(t, {
        message: "The provider timed out.",
        class: "transport_error",
        promptDropped: true,
      }),
    ),
  ];
  for (const [kind, command, starts] of [
    ["Resume", (t: ThreadId) => Thread.resumeQueue(t), /waiting$/],
    ["Send now", (t: ThreadId) => Thread.startQueued(t), /waiting$/],
    [
      "a stored message",
      (t: ThreadId, device: ReturnType<typeof deviceOn>) => device.stored(Thread.send(t, "stored")),
      /stored$/,
    ],
  ] as const) {
    it.effect(`starts a turn at once for ${kind} after a Stop ended the retries`, () => {
      const t = Thread.ref("stored-stopped-retry");
      const device = deviceOn(t);
      return story(
        Story.runningTurn(t, "first"),
        Story.when(Thread.queue(t, "waiting")),
        Story.reconcile("startup"),
        ...continuationRetries(t),
        Story.when(Thread.stop(t)),
        Story.runs(t, ["cancelled", "queued:held", "failed"]),
        device.looks,
        Story.when(command(t, device)),
        Story.turnStarts(t, starts),
      );
    });
  }

  it.effect("holds the queue for the failure when no retry of a continuation was stored", () => {
    const t = Thread.ref("stored-retry-lost");
    const device = deviceOn(t);
    return story(
      Story.runningTurn(t, "first"),
      device.looks,
      Story.reconcile("startup", { beforeEffects: [device.stored(Thread.send(t, "stored"))] }),
      Story.failWrites(true, "provider-runtime.continue"),
      ...continuationRetries(t),
      Story.failWrites(false, "provider-runtime.continue"),
      Story.runs(t, ["cancelled", "queued", "failed"]),
      Story.advance("121 seconds"),
      // As when the last retry failed: it says why it waits, and Resume starts it.
      Story.runs(t, ["cancelled", "queued:held", "failed"]),
      Story.shell(t, (shell) => assert.deepEqual(shell.sendState?.holdCauses, ["provider_failed"])),
      Story.when(Thread.resumeQueue(t)),
      Story.turnStarts(t, /stored$/),
    );
  });

  it.effect("holds a stored message for the failure when the retry is refused", () => {
    const t = Thread.ref("stored-retry-refused");
    const device = deviceOn(t);
    return story(
      Story.runningTurn(t, "first"),
      device.looks,
      Story.reconcile("startup", { beforeEffects: [device.stored(Thread.send(t, "stored"))] }),
      ...continuationRetries(t),
      Story.runs(t, ["cancelled", "queued", "failed"]),
      Story.updateSettings({ continueThreadsAfterServerUpdate: false }),
      Story.advance("1 minute"),
      Story.runs(t, ["cancelled", "queued:held", "failed"]),
      Story.shell(t, (shell) => assert.deepEqual(shell.sendState?.holdCauses, ["provider_failed"])),
    );
  });

  it.effect("lets a turn that lost its provider go on before a stored message", () => {
    const t = Thread.ref("stored-after-loss");
    const device = deviceOn(t);
    return story(
      Story.runningTurn(t, "first"),
      device.looks,
      Story.emitBeforeEffects(
        Provider.turnFailed(t, {
          message: "The agent process exited.",
          class: "transport_error",
          runtimeLost: true,
        }),
        device.stored(Thread.send(t, "stored")),
      ),
      ...continuesThen(t, "stored"),
      Story.runs(t, ["cancelled", "completed", "completed"]),
    );
  });

  const work = { taskId: "watcher", kind: "command", description: "Watch the build" } as const;
  const openTasks = ({
    providerThreads,
  }: Pick<OrchestrationV2ThreadProjection, "providerThreads">) =>
    providerThreads.flatMap((thread) =>
      (thread.pendingBackgroundTasks ?? []).map((task) => task.taskId),
    );
  const openWork = (t: ThreadId, expected: ReadonlyArray<string>) =>
    Story.projection(t, (projection) => assert.deepEqual(openTasks(projection), expected));
  const isStopped = (t: ThreadId) =>
    Story.shell(t, (shell) =>
      assert.match(shell.sendState?.stopCommandId ?? "", /^server:force-stop:/),
    );

  // The story's provider outlives the restart, so its session is still there to be ended.
  const processEnds = (t: ThreadId) => [
    Story.call(Provider.interruptTurn, { threadId: t }),
    Story.succeed(Provider.interruptTurn),
  ];

  // A prompt sent to an agent that still works would join the turn that the Force stop ended.
  const stoppedBeforeStart = (t: ThreadId) => [
    Story.call(Provider.interruptTurn, { threadId: t, requestRuntimeRestart: true }),
    Story.notCalled(Provider.startTurn),
    Story.succeed(Provider.interruptTurn),
  ];

  it.effect("ends the cut turn at a Force stop, and refuses what was written before", () => {
    const t = Thread.ref("stored-force-stop");
    const device = deviceOn(t);
    return story(
      Story.runningTurn(t, "first"),
      device.looks,
      Story.reconcile("startup", {
        beforeEffects: [Thread.forceStop(t), device.stored(Thread.send(t, "too late"))],
      }),
      refused("stopped-or-held"),
      processEnds(t),
      isStopped(t),
      Story.advance("5 minutes"),
      Story.runs(t, ["cancelled"]),

      device.looks,
      Story.when(device.stored(Thread.send(t, "stored"))),
      Story.turnStarts(t, /stored$/),
    );
  });

  for (const [kind, tasks] of [
    ["with nothing left running", []],
    ["with background work left running", [work]],
  ] as const) {
    it.effect(`ends the retries of a continuation at a Force stop, ${kind}`, () => {
      const t = Thread.ref("stored-force-stop-retry");
      const device = deviceOn(t);
      return story(
        Story.runningTurn(t, "first"),
        Story.reconcile("startup"),
        Story.turnStarts(t, /Continue where you left off/),
        tasks.length === 0 ? [] : Story.emit(Provider.backgroundTasks(t, tasks)),
        Story.emit(
          Provider.turnFailed(t, {
            message: "The provider timed out.",
            class: "transport_error",
            promptDropped: true,
          }),
        ),
        openWork(
          t,
          tasks.map((task) => task.taskId),
        ),
        device.looks,
        Story.when(Thread.forceStop(t)),
        processEnds(t),
        openWork(t, []),
        isStopped(t),
        Story.when(device.stored(Thread.send(t, "too late"))),
        refused("stopped-or-held"),
        Story.advance("5 minutes"),
        Story.runs(t, ["cancelled", "failed"]),
      );
    });
  }

  it.effect("ends a cut turn that is due to go on while the Force stop is under way", () => {
    const t = Thread.ref("stored-force-stop-meanwhile");
    return story(
      Story.runningTurn(t, "first"),
      Story.reconcile("startup", {
        beforeEffects: [Thread.forceStop(t, { meanwhile: [] })],
      }),
      Story.runs(t, ["cancelled"]),
      processEnds(t),
      isStopped(t),
    );
  });

  for (const [kind, command] of [
    ["Resume", Thread.resumeQueue],
    ["Send now", (t: ThreadId) => Thread.startQueued(t)],
  ] as const) {
    it.effect(`settles the work before the queue that ${kind} starts during a Force stop`, () => {
      const t = Thread.ref("stored-force-stop-resumed");
      return story(
        Story.runningTurn(t, "first"),
        Story.when(Thread.queue(t, "waiting")),
        Story.reconcile("startup"),
        Story.turnStarts(t, /Continue where you left off/),
        Story.emit(Provider.backgroundTasks(t, [work])),
        Story.emit(
          Provider.turnFailed(t, {
            message: "The provider timed out.",
            class: "transport_error",
            promptDropped: true,
          }),
        ),
        openWork(t, ["watcher"]),
        Story.when(Thread.forceStop(t, { meanwhile: [command(t)] })),
        openWork(t, []),
        isStopped(t),
        processEnds(t),
        Story.turnStarts(t, /waiting$/),
        Story.emit(Provider.turnCompleted(t)),
        Story.advance("5 minutes"),
        Story.runs(t, ["cancelled", "failed", "completed"]),
      );
    });
  }

  it.effect("keeps the queue that a restart held when a Force stop ends the cut turn", () => {
    const t = Thread.ref("stored-force-stop-queue-held");
    return story(
      Story.runningTurn(t, "first"),
      Story.when(Thread.queue(t, "waiting")),
      Story.reconcile("startup", { beforeEffects: [Thread.forceStop(t)] }),
      processEnds(t),
      Story.advance("5 minutes"),
      Story.runs(t, ["cancelled", "queued:held"]),
      Story.shell(t, (shell) => assert.deepEqual(shell.sendState?.holdCauses, ["restart"])),
      Story.when(Thread.resumeQueue(t)),
      Story.turnStarts(t, /waiting$/),
    );
  });

  it.effect(
    "leaves the tasks a provider still reports to the release that a Force stop ends with",
    () => {
      const t = Thread.ref("stored-force-stop-reported");
      return Story.make({
        name: "stored-force-stop-reported",
        providers: {
          codex: {
            ...codex,
            backgroundTasksEndWithProcess: true,
            hasPendingBackgroundWorkForThread: () => Effect.succeed(true),
          },
        },
      })(
        Story.runningTurn(t, "first"),
        Story.emit(Provider.backgroundTasks(t, [work])),
        Story.emit(Provider.turnCompleted(t)),
        openWork(t, ["watcher"]),
        Story.when(
          Thread.forceStop(t, {
            atKill: (projection) => assert.deepEqual(openTasks(projection), ["watcher"]),
          }),
        ),
        openWork(t, []),
      );
    },
  );

  it.effect("captures the stopped turn's files once an agent it could not kill has ended", () => {
    const t = Thread.ref("stored-force-stop-capture");
    const order: Array<string> = [];
    return Story.make({
      name: "stored-force-stop-capture",
      wrapProjectionStore: (store) => ({
        ...store,
        getCheckpointCaptureContext: (...args) =>
          Effect.suspend(() => {
            order.push("captured");
            return store.getCheckpointCaptureContext(...args);
          }),
      }),
      providers: {
        codex: {
          ...codex,
          onSessionClose: Effect.gen(function* () {
            // Enough for a capture that does not wait to have read the files.
            for (let turn = 0; turn < 200; turn += 1) yield* Effect.yieldNow;
            order.push("agent ended");
          }),
        },
      },
    })(
      Story.runningTurn(t, "first"),
      Story.when(Thread.forceStop(t, { meanwhile: [] })),
      ...processEnds(t),
      Story.runs(t, ["interrupted"]),
      Story.projection(t, () => assert.deepEqual(order, ["agent ended", "captured"])),
    );
  });

  it.effect.each(["still runs", "left work behind"] as const)(
    "tells an agent that another thread uses to stop a turn that %s",
    (turn) => {
      const t = Thread.ref("stored-force-stop-shared");
      const other = Thread.ref("stored-force-stop-shared-other");
      return story(
        Story.runningTurn(other, "other work"),
        Story.runningTurn(t, "first"),
        ...(turn === "still runs"
          ? []
          : [
              Story.emit(Provider.backgroundTasks(t, [work])),
              Story.emit(Provider.turnCompleted(t)),
            ]),
        Story.when(Thread.forceStop(t)),
        // Unloading does not stop a turn, so the agent has to be told first.
        Story.call(Provider.interruptTurn, { threadId: t, requestRuntimeRestart: true }),
        Story.succeed(Provider.interruptTurn),
        Story.call(Provider.unloadThread, { threadId: t }),
        Story.succeed(Provider.unloadThread),
        Story.emit(Provider.turnCompleted(other)),
        Story.runs(t, [turn === "still runs" ? "interrupted" : "completed"]),
        Story.runs(other, ["completed"]),
      );
    },
  );

  it.effect("tells a shared agent to stop what a turn before a fresh context left running", () => {
    const t = Thread.ref("stored-force-stop-older-thread");
    const other = Thread.ref("stored-force-stop-older-thread-other");
    return story(
      Story.runningTurn(other, "other work"),
      Story.runningTurn(t, "first"),
      Story.emit(Provider.commandItem(t, { id: "cmd:dev-server", command: "vp dev" })),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(Thread.send(t, "second", { freshContext: true })),
      Story.turnStarts(t, "second"),
      Story.when(Thread.forceStop(t)),
      Story.call(Provider.interruptTurn, { threadId: t, requestRuntimeRestart: true }),
      Story.call(Provider.interruptTurn, { threadId: t, requestRuntimeRestart: true }),
      Story.succeed(Provider.interruptTurn),
      Story.succeed(Provider.interruptTurn),
      Story.call(Provider.unloadThread, { threadId: t }),
      Story.succeed(Provider.unloadThread),
      Story.call(Provider.unloadThread, { threadId: t }),
      Story.succeed(Provider.unloadThread),
      Story.emit(Provider.turnCompleted(other)),
      Story.runs(t, ["completed", "interrupted"]),
      Story.projection(t, ({ turnItems }) =>
        assert.equal(turnItems.find((item) => item.id === "cmd:dev-server")?.status, "interrupted"),
      ),
    );
  });

  it.effect.each([
    { kind: "of the thread's own", driver: "claudeAgent", serves: false },
    { kind: "that no other thread uses", driver: "codex", serves: true },
  ])("closes an agent $kind that ignores the Stop, then starts its queue", ({ driver, serves }) => {
    const t = Thread.ref("stored-force-stop-own-agent");
    const opens = [
      Story.call(Provider.openSession, { threadId: t }),
      Story.succeed(Provider.openSession),
    ];
    return Story.make({
      name: "stored-force-stop-own-agent",
      providers: {
        agent: {
          driver,
          capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: serves } },
          scriptOpenSession: true,
        },
      },
    })(
      Story.when(Thread.create(t)),
      Story.when(Thread.send(t, "first")),
      ...opens,
      Story.turnStarts(t, "first"),
      Story.when(Thread.queue(t, "waiting")),
      Story.when(Thread.forceStop(t)),
      Story.call(Provider.interruptTurn, { threadId: t, requestRuntimeRestart: true }),
      Story.notCalled(Provider.startTurn),
      Story.advance("5 seconds"),
      processEnds(t),
      // The agent may still work in the old session, so the queued message gets a new one.
      ...opens,
      Story.turnStarts(t, /waiting$/),
      Story.emit(Provider.turnCompleted(t)),
      Story.runs(t, ["interrupted", "completed"]),
    );
  });

  it.effect("closes an agent that never took the stopped prompt, then starts its queue", () => {
    const t = Thread.ref("stored-force-stop-unanswered-start");
    const opens = [
      Story.call(Provider.openSession, { threadId: t }),
      Story.succeed(Provider.openSession),
    ];
    return Story.make({
      name: "stored-force-stop-unanswered-start",
      providers: { codex: { ...codex, scriptOpenSession: true } },
    })(
      Story.when(Thread.create(t)),
      Story.when(Thread.send(t, "first")),
      ...opens,
      // Never answered, so there is no turn that a Force stop could interrupt.
      Story.call(Provider.startTurn, { threadId: t, text: "first" }),
      Story.when(Thread.queue(t, "waiting")),
      Story.when(Thread.forceStop(t)),
      // The old session may still run the first prompt, so the queued message gets a new one.
      ...opens,
      Story.turnStarts(t, /waiting$/),
      Story.emit(Provider.turnCompleted(t)),
      Story.runs(t, ["interrupted", "completed"]),
    );
  });

  it.effect.each(["a turn", "only background work"] as const)(
    "keeps a shared agent that never took the stopped prompt while another thread has %s",
    (has) => {
      const t = Thread.ref("stored-force-stop-unanswered-start-shared");
      const other = Thread.ref("stored-force-stop-unanswered-start-shared-other");
      return Story.make({
        name: "stored-force-stop-unanswered-start-shared",
        providers: { codex: { ...codex, scriptOpenSession: true } },
      })(
        Story.when(Thread.create(other)),
        Story.when(Thread.send(other, "other work")),
        Story.call(Provider.openSession, { threadId: other }),
        Story.succeed(Provider.openSession),
        Story.turnStarts(other, "other work"),
        has === "a turn"
          ? []
          : [
              Story.emit(Provider.backgroundTasks(other, [work])),
              Story.emit(Provider.turnCompleted(other)),
            ],
        Story.when(Thread.create(t)),
        Story.when(Thread.send(t, "first")),
        Story.call(Provider.startTurn, { threadId: t, text: "first" }),
        Story.when(Thread.queue(t, "waiting")),
        Story.when(Thread.forceStop(t)),
        // Only the stopped thread is let go. Closing the session would end the other one's work.
        Story.call(Provider.unloadThread, { threadId: t }),
        Story.succeed(Provider.unloadThread),
        Story.notCalled(Provider.openSession),
        Story.turnStarts(t, /waiting$/),
        Story.emit(Provider.turnCompleted(t)),
        Story.runs(t, ["interrupted", "completed"]),
        has === "a turn" ? Story.emit(Provider.turnCompleted(other)) : openWork(other, ["watcher"]),
        Story.runs(other, ["completed"]),
      );
    },
  );

  it.effect("stops work left on a shared agent before its next turn, after killing another", () => {
    const t = Thread.ref("stored-force-stop-two-agents");
    const other = Thread.ref("stored-force-stop-two-agents-other");
    const model = (key: string) => ({
      instanceId: ProviderInstanceId.make(key),
      model: "test-model",
    });
    const story = Story.make({
      name: "stored-force-stop-two-agents",
      providers: {
        codex: { ...codex, hasPendingBackgroundWorkForThread: () => Effect.succeed(true) },
        claude: {
          driver: "claudeAgent",
          capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
        },
      },
    });
    const { codex: shared, claude: own } = story.providers;
    return story(
      Story.runningTurn(other, "other work"),
      Story.runningTurn(t, "first"),
      Story.emit(Provider.commandItem(t, { id: "cmd:dev-server", command: "vp dev" })),
      // Only a queued message may change the provider while the first one still has work.
      Story.when(Thread.queue(t, "second", { modelSelection: model("claude") })),
      Story.emit(Provider.turnCompleted(t)),
      Story.turnStarts(t, /second$/, { provider: own }),
      Story.when(Thread.queue(t, "waiting", { modelSelection: model("codex") })),
      Story.when(Thread.forceStop(t, { kills: true })),
      Story.call(shared.interruptTurn, { threadId: t, requestRuntimeRestart: true }),
      Story.notCalled(Provider.startTurn),
      Story.succeed(shared.interruptTurn),
      Story.call(own.interruptTurn, { threadId: t }),
      Story.succeed(own.interruptTurn),
      // The queued message uses the thread by now.
      Story.notCalled(Provider.unloadThread),
      Story.turnStarts(t, /waiting$/, { provider: shared }),
      Story.emit(Provider.turnCompleted(t)),
      Story.runs(t, ["completed", "interrupted", "completed"]),
    );
  });

  it.effect("starts the queue of a shared agent's thread that ignores the Stop", () => {
    const t = Thread.ref("stored-force-stop-ignored");
    const other = Thread.ref("stored-force-stop-ignored-other");
    return story(
      Story.runningTurn(other, "other work"),
      Story.runningTurn(t, "first"),
      Story.when(Thread.queue(t, "waiting")),
      Story.when(Thread.forceStop(t)),
      Story.call(Provider.interruptTurn, { threadId: t }),
      Story.notCalled(Provider.startTurn),
      Story.advance("5 seconds"),
      // The queued message uses the thread, so it is not unloaded.
      Story.turnStarts(t, /waiting$/),
      Story.emit(Provider.turnCompleted(t)),
      Story.emit(Provider.turnCompleted(other)),
      Story.runs(t, ["interrupted", "completed"]),
    );
  });

  it.effect(
    "captures the stopped turn's files once a shared agent has let go of its thread",
    () => {
      const t = Thread.ref("stored-force-stop-capture-shared");
      const other = Thread.ref("stored-force-stop-capture-shared-other");
      const order: Array<string> = [];
      return Story.make({
        name: "stored-force-stop-capture-shared",
        wrapProjectionStore: (store) => ({
          ...store,
          getCheckpointCaptureContext: (...args) =>
            Effect.suspend(() => {
              if (args[0] === t) order.push("captured");
              return store.getCheckpointCaptureContext(...args);
            }),
        }),
        providers: { codex },
      })(
        Story.runningTurn(other, "other work"),
        Story.runningTurn(t, "first"),
        Story.when(Thread.forceStop(t)),
        Story.runs(t, ["interrupted"]),
        Story.call(Provider.interruptTurn, { threadId: t }),
        Story.succeed(Provider.interruptTurn),
        Story.call(Provider.unloadThread, { threadId: t }),
        Story.projection(t, () => {
          order.push("let go");
        }),
        Story.succeed(Provider.unloadThread),
        Story.projection(t, () => assert.deepEqual(order, ["let go", "captured"])),
        Story.emit(Provider.turnCompleted(other)),
        Story.runs(other, ["completed"]),
      );
    },
  );

  it.effect("starts the queued message once a Force stop ended the running turn", () => {
    const t = Thread.ref("stored-force-stop-queue");
    return story(
      Story.runningTurn(t, "first"),
      Story.when(Thread.queue(t, "waiting")),
      Story.when(Thread.forceStop(t)),
      ...stoppedBeforeStart(t),
      Story.turnStarts(t, /waiting$/),
      Story.emit(Provider.turnCompleted(t)),
      Story.runs(t, ["interrupted", "completed"]),
    );
  });

  it.effect("holds a message that waited for a retry when a Force stop ended the retries", () => {
    const t = Thread.ref("stored-force-stop-held");
    const device = deviceOn(t);
    return story(
      Story.runningTurn(t, "first"),
      Story.reconcile("startup"),
      ...continuationRetries(t),
      device.looks,
      Story.when(device.stored(Thread.send(t, "stored"))),
      Story.runs(t, ["cancelled", "failed", "queued"]),
      Story.when(Thread.forceStop(t)),
      processEnds(t),
      // As after the last retry: it says why it waits, and Resume starts it.
      Story.runs(t, ["cancelled", "failed", "queued:held"]),
      Story.shell(t, (shell) => assert.deepEqual(shell.sendState?.holdCauses, ["provider_failed"])),
    );
  });

  it.effect("starts a message that waited for the cut turn once a Force stop ended that", () => {
    const t = Thread.ref("stored-force-stop-waiting");
    const device = deviceOn(t);
    return story(
      Story.runningTurn(t, "first"),
      device.looks,
      Story.reconcile("startup", {
        beforeEffects: [device.stored(Thread.send(t, "stored")), Thread.forceStop(t)],
      }),
      // The message's turn keeps the session.
      ...stoppedBeforeStart(t),
      Story.turnStarts(t, /stored$/),
      Story.emit(Provider.turnCompleted(t)),
      Story.runs(t, ["cancelled", "completed"]),
    );
  });

  it.effect("lets a message sent on a live link take the turn's place", () => {
    const t = Thread.ref("live-after-cut");
    return story(
      Story.runningTurn(t, "first"),
      Story.reconcile("startup", { beforeEffects: [Thread.send(t, "live")] }),
      Story.turnStarts(t, "live"),
      Story.emit(Provider.turnCompleted(t)),
      Story.runs(t, ["cancelled", "completed"]),
    );
  });
});
