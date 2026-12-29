import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, RunId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import { ClaudeBackgroundWorkBlocksQueryReplacementError } from "../src/orchestration-v2/Adapters/ClaudeAdapter.ts";
import * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

const remoteChild = {
  environmentId: EnvironmentId.make("box"),
  threadId: Thread.ref("remote"),
  label: "Box",
};

describe("Spec: Delegated Completion Delivery", () => {
  const story = Story.make({ name: "delegated-completion" });

  const referenceStory = Story.make({
    name: "delegated-references",
    providers: { codex: { prefersMessageReferences: true } },
  });

  const taskReference = /^.*task_status .*"taskId":"node:delegated-task:[^"]+"}$/;

  it.effect("waits for an unread child steer before waking the parent", () => {
    const parent = Thread.ref("steer-parent");
    const child = Thread.ref("steer-child");
    return story(
      Story.runningTurn(parent, "delegate a review"),
      Story.when(Thread.delegate(parent, "review diff", { as: child, completionWake: "always" })),
      Story.turnStarts(child),
      Story.emit(Provider.turnCompleted(parent)),
      Story.emit(Provider.assistantMessage(child, "DIFF_REVIEWED")),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(parent, /DIFF_REVIEWED/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.send(child, "review the follow-up")),
      Story.turnStarts(child, "review the follow-up"),
      Story.when(Thread.steer(child, "check the tests too")),
      Story.call(Provider.steerTurn, { threadId: child }),
      Story.succeed(Provider.steerTurn),
      Story.emit(Provider.steerUpdated(child, { status: "pending" })),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(child, "check the tests too"),
      Story.projection(parent, (p) => {
        assert.lengthOf(p.subagents, 2);
        assert.isNull(p.subagents[1]?.result);
      }),
      Story.emit(Provider.assistantMessage(child, "TESTS_REVIEWED")),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(parent, /TESTS_REVIEWED/),
      Story.emit(Provider.turnCompleted(parent)),
    );
  });

  it.effect(
    "wakes an idle parent when an async delegated child finishes and marks delivery delivered",
    () => {
      const parent = Thread.ref("wake-parent");
      const child = Thread.ref("wake-child");
      return referenceStory(
        Story.runningTurn(parent, "delegate a review"),
        Story.when(Thread.delegate(parent, "review diff", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /review diff/),

        // Parent finishes its own turn while the child is still running.
        Story.emit(Provider.turnCompleted(parent)),

        // Child produces its answer and completes -> continuation worker automatically wakes parent.
        Story.emit(Provider.assistantMessage(child, "FOUND_BUG_42")),
        Story.emit(Provider.turnCompleted(child)),

        Story.turnStarts(parent, taskReference),
        Story.emit(Provider.turnCompleted(parent)),

        Story.runs(parent, ["completed", "completed"]),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.status, "completed");
          assert.equal(task.result, "FOUND_BUG_42");
          assert.equal(task.completionDelivery?.state, "delivered");
        }),
      );
    },
  );

  it.effect(
    "batches sibling completions into one queued wake, rewrites on partial ack, and cancels once all are acked",
    () => {
      const parent = Thread.ref("batch-parent");
      const first = Thread.ref("batch-first");
      const second = Thread.ref("batch-second");
      return referenceStory(
        Story.runningTurn(parent, "spawn two workers"),
        Story.when(Thread.delegate(parent, "worker one", { as: first, completionWake: "always" })),
        Story.turnStarts(first, /worker one/),

        Story.when(Thread.delegate(parent, "worker two", { as: second, completionWake: "always" })),
        Story.turnStarts(second, /worker two/),

        // First child finishes while parent is running; provider declines live steer -> queues wake.
        Story.emit(Provider.assistantMessage(first, "RESULT_ONE")),
        Story.emit(Provider.turnCompleted(first)),
        Story.call(Provider.steerTurn, {
          threadId: parent,
          text: taskReference,
          delegatedCompletion: true,
        }),
        Story.fail(Provider.steerTurn, Provider.steerDeclined()),

        // Second child finishes while wake is queued -> batched into the same queued wake.
        Story.emit(Provider.assistantMessage(second, "RESULT_TWO")),
        Story.emit(Provider.turnCompleted(second)),

        Story.runs(parent, ["running", "queued"]),

        // Acknowledging the first child rewrites the queued wake to contain only the second child.
        Story.when(Thread.acknowledgeDelegated(parent, first)),
        Story.projection(parent, (p) => {
          const queuedWake = p.runs.find((r) => r.status === "queued");
          assert.isDefined(queuedWake);
          const wakeMessage = p.messages.find((m) => m.id === queuedWake.userMessageId);
          assert.isDefined(wakeMessage);
          assert.notInclude(wakeMessage.text, "RESULT_ONE");
          assert.include(wakeMessage.text, "RESULT_TWO");
        }),

        // Acknowledging the second child cancels the queued wake completely.
        Story.when(Thread.acknowledgeDelegated(parent, second)),
        Story.runs(parent, ["running", "cancelled"]),
        Story.projection(parent, (p) => {
          assert.isNull(p.runs[0]?.delegatedCompletion?.delivery ?? null);
        }),

        Story.emit(Provider.turnCompleted(parent)),
      );
    },
  );

  it.effect(
    "treats repeated acknowledge and dispose with distinct command IDs as idempotent no-ops and never revives disposed",
    () => {
      const parent = Thread.ref("idempotent-parent");
      const child = Thread.ref("idempotent-child");
      return story(
        Story.runningTurn(parent, "start task"),
        Story.when(Thread.delegate(parent, "child job", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /child job/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "DONE_JOB")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /DONE_JOB/),
        Story.emit(Provider.turnCompleted(parent)),

        // Repeated acknowledge stays acknowledged.
        Story.when(Thread.acknowledgeDelegated(parent, child)),
        Story.when(Thread.acknowledgeDelegated(parent, child)),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "acknowledged");
        }),

        // Repeated dispose stays disposed, and a stale acknowledge after dispose never revives it.
        Story.when(Thread.disposeDelegated(parent, child)),
        Story.when(Thread.disposeDelegated(parent, child)),
        Story.when(Thread.acknowledgeDelegated(parent, child)),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "disposed");
        }),
      );
    },
  );

  it.effect.each(["interrupt", "stop"] as const)(
    "[#64596] a shared remote reply survives a turn interrupt but not Stop (%s)",
    (action) => {
      const parent = Thread.ref("shared-reply");
      const answer = RunId.make("run:answer");
      const stop = action === "stop";
      return story(
        Story.runningTurn(parent, "ask about docs"),
        Story.when(Thread.delegate(parent, "docs", { remoteChild })),
        Story.emit(Provider.turnCompleted(parent)),
        Story.when(Thread.send(parent, "ask about tests")),
        Story.turnStarts(parent),
        Story.when(Thread.delegate(parent, "tests", { remoteChild })),

        // Both follow-ups landed in one remote turn. The second caller claims its reply first.
        Story.when(Thread.completeRemoteDelegated(parent, 1, answer, "BOTH_DONE")),
        Story.call(Provider.steerTurn, { threadId: parent, delegatedCompletion: true }),
        Story.fail(Provider.steerTurn, Provider.steerDeclined()),
        Story.when(Thread.completeRemoteDelegated(parent, 0, answer, "BOTH_DONE")),
        Story.when(Thread.interrupt(parent, { holdQueue: stop })),
        Story.turnInterrupts(parent),
        ...(stop
          ? []
          : [Story.turnStarts(parent, /BOTH_DONE/), Story.emit(Provider.turnCompleted(parent))]),
        Story.projection(parent, ({ subagents }) => {
          assert.deepEqual(
            subagents.map((task) => task.completionDelivery?.state),
            [stop ? "disposed" : "delivered", "disposed"],
          );
        }),
      );
    },
  );

  it.effect(
    "[#64596] an interrupted wake hands its shared remote reply back to its parent run",
    () => {
      const parent = Thread.ref("shared-wake-reply");
      const answer = RunId.make("run:answer");
      return story(
        Story.runningTurn(parent, "ask about docs and build"),
        Story.when(Thread.delegate(parent, "docs", { remoteChild })),
        Story.when(Thread.delegate(parent, "build", { remoteChild })),
        Story.emit(Provider.turnCompleted(parent)),
        Story.when(
          Thread.completeRemoteDelegated(parent, 1, RunId.make("run:build"), "BUILD_DONE"),
        ),
        Story.turnStarts(parent, /BUILD_DONE/),
        Story.when(Thread.delegate(parent, "tests", { remoteChild })),

        // The wake's own follow-up claims the reply that the first run also waits for.
        Story.when(Thread.completeRemoteDelegated(parent, 2, answer, "BOTH_DONE")),
        Story.call(Provider.steerTurn, { threadId: parent, delegatedCompletion: true }),
        Story.fail(Provider.steerTurn, Provider.steerDeclined()),
        Story.when(Thread.completeRemoteDelegated(parent, 0, answer, "BOTH_DONE")),
        Story.when(Thread.interrupt(parent, { holdQueue: false })),
        Story.turnInterrupts(parent),
        Story.turnStarts(parent, /BOTH_DONE/),
        Story.emit(Provider.turnCompleted(parent)),
      );
    },
  );

  it.effect(
    "interrupting a completion wake disposes both cohorts and ignores late child results",
    () => {
      const parent = Thread.ref("interrupt-wake-parent");
      const round1 = Thread.ref("interrupt-wake-round1");
      const round2 = Thread.ref("interrupt-wake-round2");
      return story(
        Story.runningTurn(parent, "kick off round 1"),
        Story.when(Thread.delegate(parent, "round 1", { as: round1, completionWake: "always" })),
        Story.turnStarts(round1, /round 1/),
        Story.emit(Provider.turnCompleted(parent)),

        // Round 1 finishes -> wake run starts on parent and delegates round 2.
        Story.emit(Provider.assistantMessage(round1, "ROUND_1_DONE")),
        Story.emit(Provider.turnCompleted(round1)),
        Story.turnStarts(parent, /ROUND_1_DONE/),
        Story.when(Thread.delegate(parent, "round 2", { as: round2, completionWake: "always" })),
        Story.turnStarts(round2, /round 2/),

        // User interrupts the wake run -> both cohorts are stopped and both tasks are disposed.
        Story.when(Thread.interrupt(parent)),
        Story.turnInterrupts(parent),
        Story.projection(parent, (p) => {
          assert.equal(p.runs[0]?.delegatedCompletion?.disposition, "stopped");
          assert.equal(p.runs[1]?.delegatedCompletion?.disposition, "stopped");
          assert.equal(p.subagents[0]?.completionDelivery?.state, "disposed");
          assert.equal(p.subagents[1]?.completionDelivery?.state, "disposed");
        }),

        // Round 2 finishes later -> records result while staying disposed and never wakes parent.
        Story.emit(Provider.assistantMessage(round2, "LATE_ROUND_2")),
        Story.emit(Provider.turnCompleted(round2)),
        Story.runs(parent, ["completed", "interrupted"]),
        Story.projection(parent, (p) => {
          const late = p.subagents[1];
          assert.equal(late?.status, "completed");
          assert.equal(late?.completionDelivery?.state, "disposed");
        }),
      );
    },
  );

  it.effect.each([
    { action: "interrupting a later turn keeps", stop: false, rows: ["running"] },
    { action: "Stop on a later turn ends", stop: true, rows: ["interrupted"] },
  ])("[#64706] $action the row of a task an earlier turn delegated", ({ stop, rows }) => {
    const parent = Thread.ref(`interrupt-later-parent-${stop}`);
    const child = Thread.ref(`interrupt-later-child-${stop}`);
    return story(
      Story.runningTurn(parent, "delegate a review"),
      Story.when(Thread.delegate(parent, "review diff", { as: child, completionWake: "always" })),
      Story.turnStarts(child, /review diff/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.send(parent, "something else")),
      Story.turnStarts(parent, "something else"),

      Story.when(Thread.interrupt(parent, { holdQueue: stop })),
      Story.turnInterrupts(parent),
      ...(stop ? [Story.turnInterrupts(child)] : []),
      Story.runs(parent, ["completed", "interrupted"]),
      Story.projection(parent, (p) => {
        assert.deepEqual(
          p.turnItems.flatMap((item) => (item.type === "subagent" ? [item.status] : [])),
          rows,
        );
      }),
      ...(stop
        ? []
        : [
            Story.emit(Provider.assistantMessage(child, "DIFF_REVIEWED")),
            Story.emit(Provider.turnCompleted(child)),
            Story.turnStarts(parent, /DIFF_REVIEWED/),
            Story.emit(Provider.turnCompleted(parent)),
          ]),
    );
  });

  it.effect("names a delegated task's siblings so that the two can message each other", () => {
    const parent = Thread.ref("sibling-parent");
    const first = Thread.ref("sibling-first");
    const second = Thread.ref("sibling-second");
    const from = (sender: typeof first) =>
      ({
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: sender,
        deliveryIntent: "auto",
      }) as const;
    return story(
      Story.runningTurn(parent, "split the work"),
      Story.when(Thread.delegate(parent, "Build the API", { as: first })),
      // Alone, it is told of no one.
      Story.turnStarts(first, /Build the API$/),
      Story.when(Thread.delegate(parent, "Run the suite", { remoteChild })),
      Story.when(Thread.delegate(parent, "Build the /settings page", { as: second })),
      Story.turnStarts(
        second,
        /Build the \/settings page\n\n\[T3 Code: .* pass the environmentId listed with it\. .* leave environmentId out\. .*\]\n- \{"title":"Build the API","threadId":"[^"]*delegated-task[^"]*"\}\n- \{"title":"Run the suite","threadId":"thread:remote","environmentId":"box"\}$/,
      ),
      // The brief a person reads is the parent's own.
      Story.projection(second, (p) => {
        assert.equal(p.messages[0]?.text, "Build the /settings page");
      }),

      Story.when(Thread.send(first, "What does it return?", from(second))),
      Story.call(Provider.steerTurn, {
        threadId: first,
        text: /^\[T3 Code: the agent in T3 thread ".*" sent this message, not the user\.\]\n\nWhat does it return\?$/,
      }),
      Story.succeed(Provider.steerTurn),
      Story.when(Thread.send(second, "A list of orders.", from(first))),
      Story.call(Provider.steerTurn, {
        threadId: second,
        text: /^\[T3 Code: the agent in T3 thread ".*" sent this message, not the user\.\]\n\nA list of orders\.$/,
      }),
      Story.succeed(Provider.steerTurn),
    );
  });

  it.effect("waits for a child's self-queued run before settling and waking the parent", () => {
    const parent = Thread.ref("self-queued-parent");
    const child = Thread.ref("self-queued-child");
    return story(
      Story.runningTurn(parent, "delegate multi-step child"),
      Story.when(Thread.delegate(parent, "step 1", { as: child, completionWake: "always" })),
      Story.turnStarts(child, /step 1/),
      Story.emit(Provider.turnCompleted(parent)),

      // Child queues a follow-up on its own thread before finishing step 1.
      Story.when(Thread.queue(child, "step 2")),
      Story.emit(Provider.assistantMessage(child, "INTERMEDIATE_STEP_1")),
      Story.emit(Provider.turnCompleted(child)),

      // Step 2 starts on child; parent's delegated task is still running (not settled on step 1).
      Story.turnStarts(child, "step 2"),
      Story.projection(parent, (p) => {
        assert.notEqual(p.subagents[0]?.status, "completed");
      }),

      // Once step 2 finishes, child settles and wakes parent with step 2's final answer.
      Story.emit(Provider.assistantMessage(child, "FINAL_STEP_2")),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(parent, /FINAL_STEP_2/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.runs(parent, ["completed", "completed"]),
    );
  });
});

/**
 * High-consequence regression guards migrated from DelegatedCompletionDelivery & RestartContinuation.
 */
describe("Regressions: Delegated Completion & Restart Recovery", () => {
  const autoContinueStory = Story.make({
    name: "delegated-restart-regressions-on",
    continueThreadsAfterServerUpdate: true,
  });

  const noContinueStory = Story.make({
    name: "delegated-restart-regressions-off",
    continueThreadsAfterServerUpdate: false,
  });

  it.effect(
    "[PR #15323] holds a restart-cancelled child for its continuation's result before waking the parent",
    () => {
      const parent = Thread.ref("hold-child-parent");
      const child = Thread.ref("hold-child-worker");
      return autoContinueStory(
        Story.runningTurn(parent, "delegate resilient worker"),
        Story.when(Thread.delegate(parent, "deep audit", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /deep audit/),
        Story.emit(Provider.turnCompleted(parent)),

        // Server restarts while child is running -> child continues; parent does NOT prematurely settle it.
        Story.reconcile("startup"),
        Story.turnStarts(child),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.status, "running");
          assert.equal(p.runs.length, 1);
        }),

        // Continuation finishes -> parent wakes with the continuation's result.
        Story.emit(Provider.assistantMessage(child, "RESUMED_AUDIT_RESULT")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /RESUMED_AUDIT_RESULT/),
        Story.emit(Provider.turnCompleted(parent)),
      );
    },
  );

  it.effect(
    "[#63204] holds a follow-up whose awaited command a restart cut after a later follow-up",
    () => {
      const parent = Thread.ref("cut-wait-parent");
      const child = Thread.ref("cut-wait-child");
      return autoContinueStory(
        Story.runningTurn(parent, "delegate the build"),
        Story.when(Thread.delegate(parent, "get ready", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /get ready/),
        Story.emit(Provider.turnCompleted(parent)),
        Story.emit(Provider.assistantMessage(child, "READY")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /READY/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(Thread.send(child, "build and wait")),
        Story.turnStarts(child, "build and wait"),
        Story.emit(
          Provider.backgroundTasks(child, [{ taskId: "build", kind: "command", awaited: true }]),
        ),
        Story.emit(Provider.assistantMessage(child, "INTERIM")),
        Story.emit(Provider.turnCompleted(child)),

        Story.when(Thread.send(child, "one more note")),
        Story.turnStarts(child, "one more note"),
        Story.emit(Provider.assistantMessage(child, "NOTED")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /NOTED/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.reconcile("startup"),
        Story.turnStarts(child, /build/),
        Story.projection(parent, (p) => {
          assert.deepEqual(
            p.subagents.map((task) => task.result),
            ["READY", null, "NOTED"],
          );
        }),
        Story.emit(Provider.assistantMessage(child, "FINAL")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /FINAL/),
        Story.emit(Provider.turnCompleted(parent)),
      );
    },
  );

  it.effect.each([
    { asked: "only the first follow-up", first: { required: ["built"] }, second: undefined },
    { asked: "only the second follow-up", first: undefined, second: { required: ["note"] } },
  ])(
    "[#65222] a cut command's rerun owes its own follow-up's result when $asked asked for one",
    ({ first, second }) => {
      const parent = Thread.ref("cut-schema-parent");
      const child = Thread.ref("cut-schema-child");
      return autoContinueStory(
        Story.runningTurn(parent, "delegate the build"),
        Story.when(Thread.delegate(parent, "get ready", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /get ready/),
        Story.emit(Provider.turnCompleted(parent)),
        Story.emit(Provider.assistantMessage(child, "READY")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /READY/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(
          Thread.send(child, "build and wait", first === undefined ? {} : { outputSchema: first }),
        ),
        Story.turnStarts(child, /build and wait/),
        Story.emit(
          Provider.backgroundTasks(child, [{ taskId: "build", kind: "command", awaited: true }]),
        ),
        Story.emit(Provider.assistantMessage(child, "INTERIM")),
        Story.emit(Provider.turnCompleted(child)),

        Story.when(
          Thread.send(child, "one more note", second === undefined ? {} : { outputSchema: second }),
        ),
        Story.turnStarts(child, /one more note/),
        Story.emit(Provider.assistantMessage(child, "NOTED")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /NOTED/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.reconcile("startup"),
        Story.turnStarts(child, /build/),
        Story.projection(child, (p) => {
          const rerun = p.runs.find((run) => run.restartContinuationOfRunId !== undefined);
          assert.isDefined(rerun);
          assert.deepEqual(rerun.outputSchema, first);
        }),
        Story.emit(Provider.assistantMessage(child, "FINAL")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /FINAL/),
        Story.emit(Provider.turnCompleted(parent)),
      );
    },
  );

  it.effect("[PR #15323] settles a restart-cancelled child when continuation is disabled", () => {
    const parent = Thread.ref("no-cont-child-parent");
    const child = Thread.ref("no-cont-child-worker");
    return noContinueStory(
      Story.runningTurn(parent, "delegate worker"),
      Story.when(Thread.delegate(parent, "work", { as: child, completionWake: "always" })),
      Story.turnStarts(child, /work/),
      Story.emit(Provider.turnCompleted(parent)),

      // Restart with continuation disabled cancels child -> child settles and wakes parent.
      Story.reconcile("startup"),
      Story.turnStarts(parent),
      Story.emit(Provider.turnCompleted(parent)),
      Story.projection(parent, (p) => {
        assert.notEqual(p.subagents[0]?.status, "running");
      }),
    );
  });

  it.effect(
    "stopping a delegated child with a queued message does not report the task ended until discarded",
    () => {
      const parent = Thread.ref("stop-race-parent");
      const child = Thread.ref("stop-race-child");
      return noContinueStory(
        Story.runningTurn(parent, "Delegate the work"),
        Story.when(Thread.delegate(parent, "Do the work", { as: child, completionWake: "always" })),
        Story.turnStarts(child),
        Story.emit(Provider.turnCompleted(parent)),

        // User queues a follow-up in the child pane, then presses Stop there.
        Story.when(
          Thread.queue(child, "Actually, do it this way"),
          Thread.interrupt(child, { holdQueue: true }),
        ),
        Story.turnInterrupts(child),
        Story.runs(child, ["interrupted", "queued:held"]),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.notInclude(["completed", "failed", "cancelled", "interrupted"], task.status);
          assert.isFalse(
            p.messages.some((message) => message.delegatedCompletion?.taskIds.includes(task.id)),
          );
        }),

        // Discarding the held message leaves the stopped run as the task's result.
        Story.when(Thread.cancelQueued(child)),
        Story.turnStarts(parent),
        Story.emit(Provider.turnCompleted(parent)),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.status, "interrupted");
        }),
      );
    },
  );

  it.effect(
    "stopping a usage-limited delegated child with a queued agent follow-up settles the parent task",
    () => {
      const parent = Thread.ref("stop-limit-agent-parent");
      const child = Thread.ref("stop-limit-agent-child");
      return noContinueStory(
        Story.runningTurn(parent, "Delegate the work"),
        Story.when(Thread.delegate(parent, "Do the work", { as: child, completionWake: "always" })),
        Story.turnStarts(child),
        Story.emit(Provider.turnCompleted(parent)),

        // An agent follow-up (no delegatedTaskId) is queued while the child hits its usage limit.
        Story.when(
          Thread.queue(child, "Check one more case", {
            createdBy: "agent",
            creationSource: "mcp",
          }),
        ),
        Story.emit(
          Provider.turnFailed(child, {
            message: "Usage limit reached",
            class: "usage_limit",
            code: "usage_limit",
            resetInMs: 60 * 60_000,
          }),
        ),
        Story.runs(child, ["failed", "queued"]),

        // Stopping the child holds the queued agent run, so the parent must receive the failure.
        Story.when(Thread.stop(child)),
        Story.runs(child, ["failed", "queued:held"]),
        Story.turnStarts(parent),
        Story.emit(Provider.turnCompleted(parent)),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.status, "failed");
          assert.isTrue(
            p.messages.some((message) => message.delegatedCompletion?.taskIds.includes(task.id)),
          );
        }),
      );
    },
  );

  it.effect(
    "a child's completion wakes its parent after the parent's idle compaction failed",
    () => {
      const parent = Thread.ref("idle-compact-parent");
      const child = Thread.ref("idle-compact-child");
      return noContinueStory(
        Story.runningTurn(parent, "Delegate the audit"),
        Story.when(Thread.delegate(parent, "Audit", { as: child, completionWake: "always" })),
        Story.turnStarts(child),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(
          Thread.send(parent, "/compact", {
            createdBy: "agent",
            creationSource: "server",
            idleCompaction: "onReturn",
          }),
        ),
        Story.call(Provider.compactThread, { threadId: parent, text: "/compact" }),
        Story.succeed(Provider.compactThread),
        Story.emit(Provider.turnRunning(parent)),
        Story.emit(Provider.assistantMessage(child, "AUDIT_DONE")),
        Story.emit(Provider.turnCompleted(child)),

        Story.emit(
          Provider.turnFailed(parent, {
            message: "A PreCompact hook blocked it.",
            runEndsAs: "completed",
          }),
        ),
        Story.turnStarts(parent, /AUDIT_DONE/),
        Story.runs(parent, ["completed", "completed", "running"]),
        Story.emit(Provider.turnCompleted(parent)),
      );
    },
  );

  it.effect(
    "does not call a thread failed for its idle compaction, except at a usage limit",
    () => {
      const failed = Thread.ref("idle-compact-failed");
      const limited = Thread.ref("idle-compact-limited");
      const compacting = (
        thread: typeof failed,
        failure: Parameters<typeof Provider.turnFailed>[1],
      ) => [
        Story.runningTurn(thread, "hello"),
        Story.emit(Provider.turnCompleted(thread)),
        Story.when(Thread.send(thread, "/compact", { idleCompaction: "onReturn" })),
        Story.call(Provider.compactThread, { threadId: thread, text: "/compact" }),
        Story.succeed(Provider.compactThread),
        Story.emit(Provider.turnRunning(thread)),
        Story.emit(Provider.turnFailed(thread, failure)),
      ];
      return noContinueStory(
        ...compacting(failed, { message: "The model gave no summary.", runEndsAs: "completed" }),
        Story.shell(failed, (shell) => {
          assert.equal(shell.status, "completed");
          assert.isNull(shell.lastError ?? null);
        }),
        ...compacting(limited, { message: "Usage limit reached", class: "usage_limit" }),
        Story.shell(limited, (shell) => assert.equal(shell.status, "failed")),
      );
    },
  );

  it.effect("a child's usage limit reaches the parent as a failure, not as its answer", () => {
    const parent = Thread.ref("limited-parent");
    const child = Thread.ref("limited-child");
    return noContinueStory(
      Story.runningTurn(parent, "Delegate the audit"),
      Story.when(Thread.delegate(parent, "Audit", { as: child, completionWake: "always" })),
      Story.turnStarts(child),
      Story.emit(Provider.turnCompleted(parent)),
      Story.emit(Provider.assistantMessage(child, "HALF_THE_AUDIT")),
      Story.emit(
        Provider.turnFailed(child, {
          message: "You have used your allowance.",
          class: "usage_limit",
          code: "usage_limit",
          resetInMs: 60 * 60_000,
        }),
      ),
      // The wake says which it is and when the limit ends, and keeps the text apart from both.
      Story.turnStarts(
        parent,
        /a failure, not an answer: usage_limit, resets at \d{4}-[^\n]*\nYou have used your allowance\.\n\nLast assistant message before the run failed:\n\nHALF_THE_AUDIT/,
      ),
      Story.emit(Provider.turnCompleted(parent)),
      Story.projection(parent, (p) => {
        const task = p.subagents[0];
        assert.isDefined(task);
        assert.equal(task.status, "failed");
        assert.equal(task.failure?.class, "usage_limit");
        assert.equal(task.failure?.message, "You have used your allowance.");
        assert.isString(task.failure?.resetAt);
        assert.isFalse(task.failure?.retryable);
        const item = p.turnItems.find((row) => row.type === "subagent");
        assert.deepEqual(item?.type === "subagent" ? item.failure : undefined, task.failure);
      }),
    );
  });

  it.effect("a delegated child that fails to start reaches its parent after a failed read", () => {
    const parent = Thread.ref("terminal-retry-parent");
    const child = Thread.ref("terminal-retry-child");
    const childError = "Failed to initialize session: No space left on device";
    let failNextRead = false;
    const retryStory = Story.make({
      name: "delegated-terminal-retry",
      providers: { codex: { driver: "codex", scriptEnsureThread: true } },
      wrapProjectionStore: (store) => ({
        ...store,
        getThreadRecords: Effect.fn("test.getThreadRecords")(function* (threadId, fields, filter) {
          if (failNextRead && filter?.subagentChildThreadIds !== undefined) {
            failNextRead = false;
            return yield* new ProjectionStore.ProjectionStoreReadError({ threadId });
          }
          return yield* store.getThreadRecords(threadId, fields, filter);
        }),
      }),
    });
    return retryStory(
      Story.when(Thread.create(parent), Thread.send(parent, "Delegate a review")),
      Story.call(Provider.ensureThread, { threadId: parent }),
      Story.succeed(Provider.ensureThread),
      Story.turnStarts(parent, "Delegate a review"),

      Story.when(
        Thread.delegate(parent, "Review the change", { as: child, completionWake: "always" }),
      ),
      Story.call(Provider.ensureThread, { threadId: child }),
      Story.projection(parent, () => {
        failNextRead = true;
      }),
      // Child startup attempts fail until retries exhaust, and the first parent lookup fails once.
      Story.fail(Provider.ensureThread, Provider.ensureThreadError(new Error(childError))),
      ...[1, 2, 4, 8].flatMap((seconds) => [
        Story.advance(`${seconds} seconds`),
        Story.call(Provider.ensureThread, { threadId: child }),
        Story.fail(Provider.ensureThread, Provider.ensureThreadError(new Error(childError))),
      ]),
      Story.emit(Provider.turnCompleted(parent)),
      Story.advance("30 seconds"),

      Story.turnStarts(parent),
      Story.emit(Provider.turnCompleted(parent)),
      Story.projection(parent, (p) => {
        assert.isFalse(failNextRead, "the injected read failed once");
        const task = p.subagents[0];
        assert.isDefined(task);
        assert.equal(task.status, "failed");
        assert.equal(task.result, childError);
        assert.isTrue(
          p.messages.some((message) => message.delegatedCompletion?.taskIds.includes(task.id)),
        );
      }),
    );
  });

  it.effect(
    "retries a delegated completion wake after backoff when the delivery run fails before its prompt lands",
    () => {
      const parent = Thread.ref("wake-retry-parent");
      const child = Thread.ref("wake-retry-child");
      const startStory = Story.make({ name: "delegated-wake-start-retry" });
      return startStory(
        Story.runningTurn(parent, "Delegate work"),
        Story.when(Thread.delegate(parent, "Run checks", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /Run checks/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "CHECKS_PASSED")),
        Story.emit(Provider.turnCompleted(child)),

        // First wake run fails before the provider accepts the prompt.
        Story.call(Provider.startTurn, { threadId: parent, text: /CHECKS_PASSED/ }),
        Story.fail(Provider.startTurn, Provider.startError("transient session busy")),

        // Still claimed (not falsely marked delivered) while waiting for backoff.
        Story.runs(parent, ["completed", "failed"]),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.completionDelivery?.state, "claimed");
        }),

        // After 5s backoff, the retry wake starts and delivers the child result.
        Story.advance("5 seconds"),
        Story.turnStarts(parent, /CHECKS_PASSED/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.runs(parent, ["completed", "failed", "completed"]),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.completionDelivery?.state, "delivered");
        }),
      );
    },
  );

  it.effect(
    "stops retrying a delegated completion wake after the retry budget is exhausted",
    () => {
      const parent = Thread.ref("wake-retry-cap-parent");
      const child = Thread.ref("wake-retry-cap-child");
      const capStory = Story.make({ name: "delegated-wake-start-retry-cap" });
      return capStory(
        Story.runningTurn(parent, "Delegate work"),
        Story.when(Thread.delegate(parent, "Run checks", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /Run checks/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "CHECKS_PASSED")),
        Story.emit(Provider.turnCompleted(child)),

        // Attempt 1 fails -> 5s backoff.
        Story.call(Provider.startTurn, { threadId: parent, text: /CHECKS_PASSED/ }),
        Story.fail(
          Provider.startTurn,
          Provider.startError("transient failure 1", { refusedBeforePrompt: true }),
        ),
        Story.advance("5 seconds"),

        // Attempt 2 fails -> 30s backoff.
        Story.call(Provider.startTurn, { threadId: parent, text: /CHECKS_PASSED/ }),
        Story.fail(
          Provider.startTurn,
          Provider.startError("transient failure 2", { refusedBeforePrompt: true }),
        ),
        Story.advance("30 seconds"),

        // Attempt 3 fails -> budget exhausted, no further retry.
        Story.call(Provider.startTurn, { threadId: parent, text: /CHECKS_PASSED/ }),
        Story.fail(
          Provider.startTurn,
          Provider.startError("transient failure 3", { refusedBeforePrompt: true }),
        ),
        Story.advance("10 minutes"),

        Story.runs(parent, ["completed", "failed", "failed", "failed"]),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.completionDelivery?.state, "delivered");
        }),
      );
    },
  );

  it.effect(
    "[#66258] keeps a delegated result undelivered while background work refuses every wake",
    () => {
      const parent = Thread.ref("wake-refused-parent");
      const child = Thread.ref("wake-refused-child");
      const refusedStory = Story.make({ name: "delegated-wake-background-refusal" });
      const refuseWake = [
        Story.call(Provider.startTurn, { threadId: parent, text: /CHECKS_PASSED/ }),
        Story.fail(
          Provider.startTurn,
          Provider.startError(new ClaudeBackgroundWorkBlocksQueryReplacementError()),
        ),
      ] as const;
      return refusedStory(
        Story.runningTurn(parent, "Delegate work"),
        Story.when(Thread.delegate(parent, "Run checks", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /Run checks/),
        Story.emit(Provider.turnCompleted(parent)),
        Story.emit(Provider.assistantMessage(child, "CHECKS_PASSED")),
        Story.emit(Provider.turnCompleted(child)),

        ...refuseWake,
        Story.advance("5 seconds"),
        ...refuseWake,
        Story.advance("30 seconds"),
        ...refuseWake,

        Story.projection(parent, (p) => {
          assert.notEqual(p.subagents[0]?.completionDelivery?.state, "delivered");
        }),
      );
    },
  );

  const releases: ReadonlyArray<
    | "refusal-clears"
    | "work-ends"
    | "conversation-is-set-aside"
    | "turn-starts"
    | "turn-starts-after-conversation-is-set-aside"
    | "sibling-finishes"
  > = [
    "refusal-clears",
    "work-ends",
    "conversation-is-set-aside",
    "turn-starts",
    "turn-starts-after-conversation-is-set-aside",
    "sibling-finishes",
  ];
  it.effect.each(releases)(
    "[#66258] delivers a wake refused for background work once when %s",
    (release) => {
      const parent = Thread.ref(`wake-held-${release}-parent`);
      const child = Thread.ref(`wake-held-${release}-child`);
      const sibling = Thread.ref(`wake-held-${release}-sibling`);
      let working = true;
      let workingConversation: string | null = null;
      const heldStory = Story.make({
        name: `delegated-wake-held-${release}`,
        providers: {
          codex: {
            driver: "codex",
            ...(release === "conversation-is-set-aside"
              ? {
                  hasPendingBackgroundWorkForThread: ({ id }) =>
                    Effect.sync(() => id === workingConversation || workingConversation === null),
                }
              : {
                  capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
                  hasPendingBackgroundWork: () => Effect.sync(() => working),
                }),
          },
        },
      });
      const refuseWake = [
        Story.call(Provider.startTurn, { threadId: parent, text: /CHECKS_PASSED/ }),
        Story.fail(
          Provider.startTurn,
          Provider.startError(new ClaudeBackgroundWorkBlocksQueryReplacementError()),
        ),
      ] as const;
      const heldAfterRetries = [
        ...refuseWake,
        Story.advance("30 seconds"),
        ...refuseWake,
        // Out of timed retries with the work still running, so nothing is tried on a timer.
        Story.advance("10 minutes"),
        Story.runs(parent, ["completed", "failed", "failed", "failed"]),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "claimed");
          if (release === "work-ends") working = false;
          workingConversation = p.runs[0]!.providerThreadId;
        }),
      ] as const;
      return heldStory(
        Story.runningTurn(parent, "Delegate work"),
        Story.when(Thread.delegate(parent, "Run checks", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /Run checks/),
        ...(release === "sibling-finishes"
          ? [
              Story.when(
                Thread.delegate(parent, "Run lint", { as: sibling, completionWake: "always" }),
              ),
              Story.turnStarts(sibling, /Run lint/),
            ]
          : []),
        Story.emit(Provider.backgroundTasks(parent, [{ taskId: "build", kind: "command" }])),
        Story.emit(Provider.turnCompleted(parent)),
        Story.emit(Provider.assistantMessage(child, "CHECKS_PASSED")),
        Story.emit(Provider.turnCompleted(child)),

        ...refuseWake,
        Story.advance("5 seconds"),
        ...(release === "refusal-clears"
          ? // A restored setting lets the live process take the wake while its work still runs.
            [Story.turnStarts(parent, /CHECKS_PASSED/)]
          : release === "work-ends"
            ? [
                ...heldAfterRetries,
                Story.emit(Provider.backgroundTasks(parent, [])),
                Story.turnStarts(parent, /CHECKS_PASSED/),
              ]
            : release === "conversation-is-set-aside"
              ? [
                  ...heldAfterRetries,
                  Story.damage(parent, "provider_threads"),
                  Story.projection(parent, () => {}),
                  Story.advance("1 second"),
                  Story.turnStarts(parent, /CHECKS_PASSED/),
                ]
              : release === "sibling-finishes"
                ? [
                    ...heldAfterRetries,
                    // A new result is tried at once, with its own retries, and carries the held one.
                    Story.emit(Provider.assistantMessage(sibling, "LINT_PASSED")),
                    Story.emit(Provider.turnCompleted(sibling)),
                    Story.call(Provider.startTurn, { threadId: parent, text: /CHECKS_PASSED/ }),
                    Story.fail(Provider.startTurn, Provider.startError("transient session busy")),
                    Story.advance("5 seconds"),
                    Story.turnStarts(parent, /CHECKS_PASSED[^]*LINT_PASSED/),
                  ]
                : [
                    ...heldAfterRetries,
                    ...(release === "turn-starts"
                      ? []
                      : [
                          Story.damage(parent, "provider_threads"),
                          Story.projection(parent, () => {}),
                        ]),
                    Story.when(Thread.send(parent, "How is it going?")),
                    Story.turnStarts(parent, /How is it going\?/),
                    Story.call(Provider.steerTurn, { threadId: parent, text: /CHECKS_PASSED/ }),
                    Story.succeed(Provider.steerTurn),
                  ]),
        Story.emit(Provider.turnCompleted(parent)),
        Story.runs(
          parent,
          release === "refusal-clears"
            ? ["completed", "failed", "completed"]
            : release === "sibling-finishes"
              ? ["completed", "failed", "failed", "failed", "failed", "completed"]
              : ["completed", "failed", "failed", "failed", "completed"],
        ),
        Story.projection(parent, (p) => {
          assert.deepEqual(
            p.subagents.map((task) => task.completionDelivery?.state),
            release === "sibling-finishes" ? ["delivered", "delivered"] : ["delivered"],
          );
        }),
      );
    },
  );

  it.effect.each(
    (["provider_threads", "provider_sessions"] as const).flatMap((name) =>
      (["before the task ends", "when the task ends"] as const).map((met) => ({ name, met })),
    ),
  )("wakes a parent whose unreadable $name are met $met", ({ name, met }) => {
    const key = `${name}-${met.split(" ")[0]}`;
    const parent = Thread.ref(`wake-healed-${key}-parent`);
    const child = Thread.ref(`wake-healed-${key}-child`);
    const healedStory = Story.make({
      name: `delegated-wake-healed-${key}`,
      providers: {
        codex: {
          driver: "codex",
          capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
        },
      },
    });
    let conversation: string | null = null;
    return healedStory(
      Story.runningTurn(parent, "Delegate work"),
      Story.when(Thread.delegate(parent, "Run checks", { as: child, completionWake: "always" })),
      Story.turnStarts(child, /Run checks/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.projection(parent, (p) => {
        conversation = p.runs[0]!.providerThreadId;
      }),
      Story.damage(parent, name),
      ...(met === "before the task ends" ? [Story.projection(parent, () => {})] : []),
      Story.emit(Provider.assistantMessage(child, "CHECKS_PASSED")),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(parent, /CHECKS_PASSED/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.runs(parent, ["completed", "completed"]),
      Story.projection(parent, (p) => {
        assert.isFalse(p.providerThreads.some(({ id }) => id === conversation));
        assert.equal(p.subagents[0]?.completionDelivery?.state, "delivered");
      }),
    );
  });

  it.effect(
    "does not retry a delegated completion wake that failed after the provider accepted its prompt",
    () => {
      const parent = Thread.ref("wake-delivered-fail-parent");
      const child = Thread.ref("wake-delivered-fail-child");
      const deliveredFailStory = Story.make({ name: "delegated-wake-delivered-fail" });
      return deliveredFailStory(
        Story.runningTurn(parent, "Delegate work"),
        Story.when(Thread.delegate(parent, "Run checks", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /Run checks/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "CHECKS_PASSED")),
        Story.emit(Provider.turnCompleted(child)),

        Story.turnStarts(parent, /CHECKS_PASSED/),
        Story.emit(Provider.turnFailed(parent, { message: "mid-turn provider failure" })),
        Story.advance("1 minute"),

        Story.runs(parent, ["completed", "failed"]),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.completionDelivery?.state, "delivered");
        }),
      );
    },
  );

  it.effect("Stop on a parent ends work that only a finished delegate's session reports", () => {
    const working = new Set<string>();
    const probed = Story.make({
      name: "delegated-probed-work",
      providers: {
        codex: {
          hasPendingBackgroundWorkForThread: ({ appThreadId }) =>
            Effect.sync(() => appThreadId !== null && working.has(appThreadId)),
        },
      },
    });
    const parent = Thread.ref("probed-parent");
    const [busy, idle] = [Thread.ref("probed-busy"), Thread.ref("probed-idle")];
    return probed(
      Story.runningTurn(parent, "delegate two reviews"),
      ...[busy, idle].flatMap((child) => [
        Story.when(Thread.delegate(parent, "review diff", { as: child, completionWake: "always" })),
        ...Story.turnStarts(child),
      ]),
      Story.emit(Provider.turnCompleted(parent)),
      ...[busy, idle].flatMap((child) => [
        Story.emit(Provider.assistantMessage(child, "REVIEWED")),
        Story.emit(Provider.turnCompleted(child)),
        ...Story.turnStarts(parent, /REVIEWED/),
        Story.emit(Provider.turnCompleted(parent)),
      ]),
      Story.projection(parent, (p) => {
        assert.deepEqual(
          p.subagents.map((task) => task.status),
          ["completed", "completed"],
        );
        const busyId = p.subagents[0]?.childThreadId;
        assert(busyId != null);
        working.add(busyId);
      }),
      Story.when(Thread.stop(parent)),
      // An interrupt of the parent or of the idle one would be left pending and fail the story.
      Story.call(Provider.interruptTurn, { threadId: busy }),
      Story.succeed(Provider.interruptTurn),
    );
  });

  it.effect("keeps a finished delegate's session until its detached command ends", () => {
    let commandRunning = true;
    const detachedCommandStory = Story.make({
      name: "delegate-detached-command",
      providers: {
        codex: {
          capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
          backgroundTasksEndWithProcess: true,
          idleTimeoutMs: 30 * 60_000,
          hasPendingBackgroundWork: () => Effect.succeed(false),
          hasRunningDetachedCommand: Effect.sync(() => commandRunning),
        },
      },
    });
    const parent = Thread.ref("detached-command-parent");
    const child = Thread.ref("detached-command-child");
    return detachedCommandStory(
      Story.runningTurn(parent, "delegate a build"),
      Story.when(Thread.delegate(parent, "start build", { as: child, completionWake: "always" })),
      Story.turnStarts(child, /start build/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.emit(
        Provider.turnItem(child, {
          id: "build",
          type: "command_execution",
          status: "running",
          input: "make",
        }),
      ),
      Story.emit(Provider.assistantMessage(child, "BUILD_STARTED")),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(parent, /BUILD_STARTED/),
      Story.emit(Provider.turnCompleted(parent)),

      Story.when(Thread.autoSettle(child)),
      Story.rejected("OrchestratorDispatchError", /still has a running background command/),
      Story.projection(child, (p) => {
        assert.isNull(p.thread.settledAt);
        assert.lengthOf(p.providerSessions, 1);
        commandRunning = false;
      }),
      Story.when(Thread.autoSettle(child)),
      Story.projection(child, (p) => {
        assert.isNotNull(p.thread.settledAt);
        assert.isEmpty(p.providerSessions);
      }),
    );
  });
});
