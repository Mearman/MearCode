import { assert, describe, it } from "@effect/vitest";
import { CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2SeenThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Effect from "effect/Effect";

import type { ProviderEventBuilder } from "../testkit/story/ProviderEvents.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";
import type { CommandBuilder } from "../testkit/story/ThreadCommands.ts";

const ask = "approval-required" as const;
const full = "full-access" as const;

/** What a device last showed of a thread, and what it stored while that was on screen. */
const deviceOn = (threadId: ThreadId) => {
  let seen: OrchestrationV2SeenThread | undefined;
  return {
    looks: Story.shell(threadId, ({ sendState, ...shell }) => {
      const { held, ...changes } = sendState ?? {};
      seen = {
        ...changes,
        runtimeMode: shell.runtimeMode,
        interactionMode: shell.interactionMode,
        latestRunId: shell.activeRunId ?? shell.latestRunId,
        held: held === true,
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
