import { expect, it, vi } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderThreadId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { OrchestrationV2ThreadHandoff } from "@t3tools/contracts/orchestrationV2";
import {
  type ScheduledTask,
  type ScheduledTaskError,
  ScheduledTaskUpsertInput,
} from "@t3tools/contracts/scheduledTask";
import { queuedRunsInDeliveryOrder } from "@t3tools/shared/queuedRunOrder";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../../testkit/CapturingCodexAdapter.ts";
import {
  makeMessage,
  makeProviderThread,
  makeRun,
  makeThread,
} from "../../testkit/PersistenceFixtures.ts";
import {
  makeScheduledTaskServiceLayer,
  makeStubLaunchResult,
} from "../../testkit/ScheduledTaskHarness.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

const decodeUpsertInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);

/** The live runs that still wait in a thread, in the order they would start. */
const waitingRuns = (
  threadManagement: ThreadManagementService.ThreadManagementService["Service"],
  threadId: ThreadId,
) =>
  threadManagement.getThreadRecords(threadId, ["runs", "messages"]).pipe(
    Effect.map((records) =>
      queuedRunsInDeliveryOrder(records).map((run) => ({
        run,
        message: records.messages.find((message) => message.id === run.userMessageId)!,
      })),
    ),
  );

/** Runs `work` and waits until this many task runs it started have ended and freed their tasks. */
const untilRunsEnd = <A, E, R>(work: Effect.Effect<A, E, R>, count: number) =>
  Effect.gen(function* () {
    const ended = yield* Deferred.make<void>();
    let remaining = count;
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        const end = span.end.bind(span);
        span.end = (...args) => {
          end(...args);
          if (span.name === "ScheduledTaskService.runTask" && --remaining === 0) {
            Deferred.doneUnsafe(ended, Effect.void);
          }
        };
        return span;
      },
    });
    yield* work.pipe(Effect.withTracer(tracer));
    yield* Deferred.await(ended);
  });

/** The service over `sql`, with its poll pass in hand so that a test drives each due time. */
const polledService = Effect.fnUntraced(function* (sql: SqlClient.SqlClient) {
  const poll = yield* Ref.make<Effect.Effect<void>>(Effect.void);
  const serviceLayer = makeScheduledTaskServiceLayer({
    sql,
    scheduler: {
      register: (name, work) =>
        name !== "scheduled-tasks"
          ? Effect.void
          : Effect.context<Effect.Services<typeof work>>().pipe(
              Effect.flatMap((context) =>
                Ref.set(poll, work.pipe(Effect.provideContext(context), Effect.ignore)),
              ),
            ),
    },
  });
  return { serviceLayer, runDueWork: Effect.flatten(Ref.get(poll)) };
});

/** Creates a thread whose turn runs until a test ends it. */
const seedRunningTurn = Effect.fnUntraced(function* (threadId: ThreadId, projectId: ProjectId) {
  const eventSink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  const providerThread = makeProviderThread(
    threadId,
    ProviderThreadId.make(`provider-thread:${threadId}`),
    now,
  );
  const activeRun = makeRun(threadId, RunId.make(`run:${threadId}:active`), now, {
    status: "running",
    providerThreadId: providerThread.id,
    rootNodeId: NodeId.make(`node:${threadId}:active`),
  });
  yield* eventSink.write({
    events: [
      {
        id: EventId.make(`seed:${threadId}`),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: makeThread(threadId, now, {
          projectId,
          activeProviderThreadId: providerThread.id,
        }),
      },
      {
        id: EventId.make(`seed:${threadId}:provider-thread`),
        type: "provider-thread.updated",
        threadId,
        occurredAt: now,
        payload: providerThread,
      },
      {
        id: EventId.make(`seed:${threadId}:active`),
        type: "run.created",
        threadId,
        runId: activeRun.id,
        occurredAt: now,
        payload: activeRun,
      },
    ],
  });
  return { activeRun, providerThread };
});

it.effect("a timed run takes the place of the one before it that has not started", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const threadId = ThreadId.make("thread:replaced");
    const otherThreadId = ThreadId.make("thread:replaced:other");
    const projectId = ProjectId.make("project-replaced");
    const sql = yield* SqlClient.SqlClient;
    const { serviceLayer, runDueWork } = yield* polledService(sql);

    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const startAt = yield* DateTime.now;
      const { activeRun, providerThread } = yield* seedRunningTurn(threadId, projectId);
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("seed:replaced:other-thread"),
            type: "thread.created",
            threadId: otherThreadId,
            occurredAt: startAt,
            payload: makeThread(otherThreadId, startAt, { projectId }),
          },
        ],
      });
      const addTask = (
        name: string,
        schedule: Record<string, unknown>,
        changes: Record<string, unknown> = {},
      ) =>
        decodeUpsertInput({
          id: `scheduled-task:${name}`,
          title: name,
          prompt: name,
          enabled: true,
          schedule,
          projectId,
          threadId,
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
          ...changes,
        }).pipe(
          Effect.flatMap(service.upsert),
          Effect.map(({ task }) => task),
        );
      const first = yield* addTask("first", { type: "interval", everyMs: 60_000 });
      const second = yield* addTask("second", { type: "interval", everyMs: 60_000 });
      const hook = yield* addTask("hook", { type: "webhook" });
      const waiting = waitingRuns(threadManagement, threadId);
      const taskNamed = (id: ScheduledTaskId) =>
        service.list().pipe(Effect.map(({ tasks }) => tasks.find((task) => task.id === id)!));
      /** Lets both tasks fall due once. */
      const nextInterval = TestClock.adjust("60 seconds").pipe(
        Effect.andThen(untilRunsEnd(runDueWork, 2)),
        Effect.andThen(waiting),
      );

      const before = yield* nextInterval;
      expect(before.map(({ message }) => message.text).toSorted()).toEqual(["first", "second"]);
      yield* service.runNow({ id: first.id });
      yield* untilRunsEnd(
        Effect.forEach(["a", "b"], (body) =>
          service.triggerWebhook({
            hookId: hook.id,
            token: hook.webhook?.path.split("/").at(-1) ?? "",
            method: "POST",
            path: `/api/hooks/${hook.id}`,
            query: "",
            headers: {},
            body: new TextEncoder().encode(body),
            bodyText: body,
          }),
        ),
        2,
      );

      // The same prompt still waits, so a further interval adds nothing to the thread.
      const kept = yield* nextInterval;
      expect(kept.map(({ message }) => message.text)).toEqual([
        ...before.map(({ message }) => message.text),
        "first",
        "hook",
        "hook",
      ]);
      expect(kept.slice(0, 2).map(({ message }) => message.id)).toEqual(
        before.map(({ message }) => message.id),
      );
      expect((yield* threadManagement.getThreadRecords(threadId, ["runs"])).runs).toHaveLength(6);
      expect((yield* taskNamed(first.id)).lastSkippedRun).toEqual({
        at: "2026-07-01T09:02:00.000Z",
        reason: "previous_run_waiting",
      });

      // A changed prompt takes the place and the waiting time of the old one. A waiting run that a
      // person edited is that person's request from then on, so the schedule sends its own beside it.
      yield* addTask("first", { type: "interval", everyMs: 60_000 }, { prompt: "changed" });
      yield* threadManagement.dispatch({
        type: "queued-run.edit",
        commandId: CommandId.make("command:replaced:edit"),
        threadId,
        runId: kept.find(({ message }) => message.scheduledTaskId === second.id)!.run.id,
        text: "edited by a person",
      });
      const changed = yield* nextInterval;
      const waitingTexts = [
        ...before.map(({ message }) =>
          message.text === "first" ? "changed" : "edited by a person",
        ),
        "first",
        "hook",
        "hook",
        "second",
      ];
      expect(changed.map(({ message }) => message.text)).toEqual(waitingTexts);
      expect(changed.slice(0, 2).map(({ run }) => DateTime.formatIso(run.requestedAt))).toEqual(
        before.map(({ run }) => DateTime.formatIso(run.requestedAt)),
      );
      const replaced = yield* taskNamed(first.id);
      expect(replaced.lastSkippedRun).toEqual({
        at: "2026-07-01T09:01:00.000Z",
        reason: "next_run_due",
      });
      // The skipped run is not counted: one waits from the schedule and one from "Run now".
      expect(replaced.runCount).toBe(2);
      expect((yield* taskNamed(second.id)).lastSkippedRun).toBeUndefined();

      // The skipped run is no longer the one before the latest.
      yield* service.runNow({ id: first.id });
      expect((yield* taskNamed(first.id)).lastSkippedRun).toBeUndefined();
      waitingTexts.push("changed");

      // Stock T3 Code edits the message and knows no table of timed runs.
      const { message: stockEdited } = changed.find(({ message }) => message.text === "second")!;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("seed:replaced:stock-edit"),
            type: "message.updated",
            threadId,
            occurredAt: yield* DateTime.now,
            payload: { ...stockEdited, text: "edited in stock T3 Code" },
          },
        ],
      });
      waitingTexts[waitingTexts.indexOf("second")] = "edited in stock T3 Code";
      waitingTexts.push("second");
      expect((yield* nextInterval).map(({ message }) => message.text)).toEqual(waitingTexts);

      // The thread's turn reaches a usage limit. Nothing holds the queue, but nothing can start.
      const limitedAt = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("seed:replaced:limit"),
            type: "turn-item.updated",
            threadId,
            runId: activeRun.id,
            occurredAt: limitedAt,
            payload: {
              id: TurnItemId.make("turn-item:replaced:limit"),
              threadId,
              runId: activeRun.id,
              nodeId: activeRun.rootNodeId!,
              providerThreadId: providerThread.id,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "failed",
              title: null,
              startedAt: limitedAt,
              completedAt: limitedAt,
              updatedAt: limitedAt,
              type: "error",
              failure: {
                class: "usage_limit",
                message: "Usage limit reached",
                code: null,
                retryable: null,
                resetAt: "2026-07-01T12:00:00.000Z",
              },
            },
          },
          {
            id: EventId.make("seed:replaced:limited"),
            type: "run.updated",
            threadId,
            runId: activeRun.id,
            occurredAt: limitedAt,
            payload: { ...activeRun, status: "failed", completedAt: limitedAt },
          },
        ],
      });
      const limited = yield* nextInterval;
      expect(limited.map(({ message }) => message.text)).toEqual(waitingTexts);
      expect(limited.map(({ message }) => message.id)).toEqual(
        expect.arrayContaining(changed.map(({ message }) => message.id)),
      );
      expect(limited.some(({ run }) => run.queueHeld === true)).toBe(false);

      // Pointed at another thread, the task takes its waiting run out of the old one.
      yield* addTask("second", { type: "interval", everyMs: 60_000 }, { threadId: otherThreadId });
      const moved = yield* nextInterval;
      expect(moved.map(({ message }) => message.text)).toEqual(
        waitingTexts.filter((text) => text !== "second"),
      );
      expect((yield* taskNamed(second.id)).lastSkippedRun?.reason).toBe("next_run_due");

      // The turn in the other thread ends without reading a steer, and its outcome is settled. The
      // item stays unread for good and must not block the schedule.
      const elsewhere = yield* threadManagement.getThreadRecords(otherThreadId, [
        "runs",
        "messages",
        "turnItems",
      ]);
      const orphan = elsewhere.turnItems.find((item) => item.type === "user_message")!;
      const orphanedAt = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("seed:replaced:orphan-run"),
            type: "run.updated",
            threadId: otherThreadId,
            runId: elsewhere.runs[0]!.id,
            occurredAt: orphanedAt,
            payload: { ...elsewhere.runs[0]!, status: "interrupted", completedAt: orphanedAt },
          },
        ],
      });
      yield* addTask(
        "second",
        { type: "interval", everyMs: 60_000 },
        { threadId: otherThreadId, sendMode: "auto" },
      );
      // Only the payload, which the scheduler reads. The status column would have it sent again.
      yield* sql`UPDATE orchestration_v2_projection_turn_items
        SET payload_json = json_set(payload_json, '$.inputIntent', 'steer', '$.status', 'pending')
        WHERE turn_item_id = ${orphan.id}`;
      yield* sql`UPDATE scheduled_tasks
        SET pending_outcome_thread_id = NULL, pending_outcome_message_id = NULL
        WHERE task_id = ${second.id}`;

      // Stop holds everything that waits. The schedule still runs at its next time.
      const stoppedAt = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("seed:replaced:stopped"),
            type: "run.updated",
            threadId,
            runId: activeRun.id,
            occurredAt: stoppedAt,
            payload: { ...activeRun, status: "interrupted", completedAt: stoppedAt },
          },
          ...moved.map(({ run }) => ({
            id: EventId.make(`seed:replaced:held:${run.id}`),
            type: "run.updated" as const,
            threadId,
            runId: run.id,
            occurredAt: stoppedAt,
            payload: { ...run, queueHeld: true, queueHoldCause: "stopped" },
          })),
        ],
      });
      yield* nextInterval;
      const { runs, messages } = yield* threadManagement.getThreadRecords(threadId, [
        "runs",
        "messages",
      ]);
      const started = runs.filter(
        (run) => run.id !== activeRun.id && run.status !== "queued" && run.status !== "cancelled",
      );
      expect(started).toHaveLength(1);
      const startedMessage = messages.find((message) => message.id === started[0]?.userMessageId);
      expect(moved.map(({ message }) => message.id)).not.toContain(startedMessage?.id);
      expect((yield* taskNamed(startedMessage!.scheduledTaskId!)).lastSkippedRun?.reason).toBe(
        "next_run_due",
      );
      expect(
        (yield* threadManagement.getThreadRecords(otherThreadId, ["messages"])).messages,
      ).toHaveLength(elsewhere.messages.length + 1);
    }).pipe(Effect.provide(serviceLayer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect.each([
  { reset: "has passed", resetAt: "2026-07-01T09:02:30.000Z", waits: 1 },
  { reset: "is unknown", resetAt: null, waits: 0 },
] as const)("a waiting timed run starts alone once the thread's limit reset $reset", (limit) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const threadId = ThreadId.make("thread:limited");
    const projectId = ProjectId.make("project-limited");
    const sql = yield* SqlClient.SqlClient;
    const { serviceLayer, runDueWork } = yield* polledService(sql);

    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { activeRun } = yield* seedRunningTurn(threadId, projectId);
      yield* threadManagement.sendToThread({
        commandId: CommandId.make("command:limited:person"),
        projectId,
        threadId,
        messageId: MessageId.make("message:limited:person"),
        text: "from a person",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        mode: "queue",
      });
      yield* decodeUpsertInput({
        id: "scheduled-task:limited",
        title: "Check progress",
        prompt: "from the schedule",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId,
        threadId,
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: "codex", model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      }).pipe(Effect.flatMap(service.upsert));
      const nextInterval = TestClock.adjust("60 seconds").pipe(
        Effect.andThen(untilRunsEnd(runDueWork, 1)),
        Effect.andThen(waitingRuns(threadManagement, threadId)),
        Effect.map((queue) =>
          queue.map(({ run, message }) => ({ text: message.text, held: run.queueHeld === true })),
        ),
      );
      const person = { text: "from a person", held: false };
      const queue = [person, { text: "from the schedule", held: false }];
      expect(yield* nextInterval).toEqual(queue);

      const limitedAt = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("seed:limited:error"),
            type: "turn-item.updated",
            threadId,
            runId: activeRun.id,
            occurredAt: limitedAt,
            payload: {
              id: TurnItemId.make("turn-item:limited:error"),
              threadId,
              runId: activeRun.id,
              nodeId: activeRun.rootNodeId!,
              providerThreadId: activeRun.providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "failed",
              title: null,
              startedAt: limitedAt,
              completedAt: limitedAt,
              updatedAt: limitedAt,
              type: "error",
              failure: {
                class: "usage_limit",
                message: "Usage limit reached",
                code: null,
                retryable: null,
                resetAt: limit.resetAt,
              },
            },
          },
          {
            id: EventId.make("seed:limited:run"),
            type: "run.updated",
            threadId,
            runId: activeRun.id,
            occurredAt: limitedAt,
            payload: { ...activeRun, status: "failed", completedAt: limitedAt },
          },
        ],
      });
      for (let interval = 0; interval < limit.waits; interval++) {
        expect(yield* nextInterval).toEqual(queue);
        expect((yield* service.list()).tasks[0]?.lastSkippedRun?.reason).toBe(
          "previous_run_waiting",
        );
      }
      expect(yield* nextInterval).toEqual([person]);
      expect((yield* service.list()).tasks[0]?.lastSkippedRun).toBeUndefined();
    }).pipe(Effect.provide(serviceLayer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("an open list drops the skip note when a run older than the task's last one starts", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const threadId = ThreadId.make("thread:open-list");
    const projectId = ProjectId.make("project-open-list");
    const sql = yield* SqlClient.SqlClient;
    const { serviceLayer, runDueWork } = yield* polledService(sql);

    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* seedRunningTurn(threadId, projectId);
      const { task } = yield* decodeUpsertInput({
        id: "scheduled-task:open-list",
        title: "Check progress",
        prompt: "Check progress",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId,
        threadId,
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: "codex", model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      }).pipe(Effect.flatMap(service.upsert));
      const nextInterval = TestClock.adjust("60 seconds").pipe(
        Effect.andThen(untilRunsEnd(runDueWork, 1)),
      );
      yield* nextInterval;
      yield* service.runNow({ id: task.id });
      yield* nextInterval;
      const waiting = yield* waitingRuns(threadManagement, threadId);
      const move = Effect.fnUntraced(function* (
        run: (typeof waiting)[number]["run"],
        status: "completed" | "running",
      ) {
        const at = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`seed:open-list:${run.id}:${status}`),
              type: "run.updated",
              threadId,
              runId: run.id,
              occurredAt: at,
              payload: {
                ...run,
                status,
                queuePosition: null,
                startedAt: at,
                completedAt: status === "completed" ? at : null,
              },
            },
          ],
        });
      });
      const listed = service.subscribeList().pipe(Stream.map(({ tasks }) => tasks[0]));

      // "Run now" is the task's last run. Once it has ended, nothing follows the older timed run.
      yield* move(waiting.find(({ message }) => message.id.endsWith(":manual"))!.run, "completed");
      yield* listed.pipe(
        Stream.filter((current) => current?.lastRunInProgress !== true),
        Stream.runHead,
      );

      const opened = yield* Deferred.make<void>();
      const dropped = yield* listed.pipe(
        Stream.tap((current) =>
          current?.lastSkippedRun?.reason === "previous_run_waiting"
            ? Deferred.succeed(opened, undefined)
            : Effect.void,
        ),
        Stream.filter((current) => current?.lastSkippedRun === undefined),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* Deferred.await(opened);
      yield* move(waiting.find(({ message }) => message.id.endsWith(":scheduled"))!.run, "running");
      yield* Fiber.join(dropped);
    }).pipe(Effect.provide(serviceLayer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a timed run that replaces a held one right after Stop does not start", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const threadId = ThreadId.make("thread:stopping");
    const projectId = ProjectId.make("project-stopping");
    const sql = yield* SqlClient.SqlClient;
    const { serviceLayer, runDueWork } = yield* polledService(sql);

    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { activeRun } = yield* seedRunningTurn(threadId, projectId);
      const save = (prompt: string) =>
        decodeUpsertInput({
          id: "scheduled-task:stopping",
          title: "Check progress",
          prompt,
          enabled: true,
          schedule: { type: "interval", everyMs: 60_000 },
          projectId,
          threadId,
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        }).pipe(Effect.flatMap(service.upsert));
      const nextInterval = TestClock.adjust("60 seconds").pipe(
        Effect.andThen(untilRunsEnd(runDueWork, 1)),
        Effect.andThen(waitingRuns(threadManagement, threadId)),
      );
      yield* save("before Stop");
      const [waiting] = yield* nextInterval;

      // Stop is recorded and holds the queue at once. The turn goes on until its provider ends it.
      const stoppedAt = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("seed:stopping:request"),
            type: "turn-item.updated",
            threadId,
            runId: activeRun.id,
            occurredAt: stoppedAt,
            payload: {
              id: TurnItemId.make("turn-item:stopping:request"),
              threadId,
              runId: activeRun.id,
              nodeId: activeRun.rootNodeId!,
              providerThreadId: activeRun.providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "completed",
              title: "Interrupt requested",
              startedAt: stoppedAt,
              completedAt: stoppedAt,
              updatedAt: stoppedAt,
              type: "run_interrupt_request",
              message: "Stopped by user",
            },
          },
          {
            id: EventId.make("seed:stopping:held"),
            type: "run.updated",
            threadId,
            runId: waiting!.run.id,
            occurredAt: stoppedAt,
            payload: { ...waiting!.run, queueHeld: true, queueHoldCause: "stopped" },
          },
        ],
      });
      yield* save("after Stop");

      const replaced = yield* nextInterval;
      expect(replaced.map(({ message }) => message.text)).toEqual(["after Stop"]);
      expect(replaced[0]?.run).toMatchObject({ queueHeld: true, queueHoldCause: "stopped" });
    }).pipe(Effect.provide(serviceLayer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("keeps one queued occurrence of a recurring task while its bound thread is busy", () =>
  Effect.gen(function* () {
    const startIso = "2026-07-01T09:00:00.000Z";
    const startAt = DateTime.makeUnsafe(startIso);
    yield* TestClock.setTime(Date.parse(startIso));

    const threadId = ThreadId.make("thread:busy");
    const projectId = ProjectId.make("project-busy-thread");

    const runDueWork = yield* Ref.make<Effect.Effect<void>>(Effect.void);
    const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const sentNow: Array<RunId> = [];
    const sql = yield* SqlClient.SqlClient;
    const modelSelection = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
    } as const;

    const serviceLayer = makeScheduledTaskServiceLayer({
      sql,
      adapters: [
        makeCapturingCodexAdapter(capturedTurns, {
          response: "ok",
          modelSelection,
          holdTurn: Effect.never,
        }),
      ],
      // Capture the poll pass so the test drives each due interval directly.
      scheduler: {
        register: (name, work) =>
          name !== "scheduled-tasks"
            ? Effect.void
            : Effect.context<Effect.Services<typeof work>>().pipe(
                Effect.flatMap((context) =>
                  Ref.set(runDueWork, work.pipe(Effect.provideContext(context), Effect.ignore)),
                ),
              ),
      },
      decorateLaunch: (real) => ({
        ...real,
        isNonGitProject: () => Effect.succeed(false),
      }),
      decorateThreadManagement: (real) => ({
        ...real,
        steerQueuedRun: (input) =>
          real
            .steerQueuedRun(input)
            .pipe(
              Effect.tap((steered) =>
                steered ? Effect.sync(() => void sentNow.push(input.queuedRunId)) : Effect.void,
              ),
            ),
      }),
    });

    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const effectWorker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const service = yield* ScheduledTaskService.ScheduledTaskService;

      // Seed the bound thread and start a real running turn held open by the fake adapter.
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("seed:busy:thread"),
            type: "thread.created",
            threadId,
            occurredAt: startAt,
            payload: makeThread(threadId, startAt, { projectId }),
          },
        ],
      });
      yield* threadManagement.sendToThread({
        commandId: CommandId.make("command:seed-busy-turn"),
        projectId,
        threadId,
        messageId: MessageId.make("message:active"),
        text: "Working on task",
        attachments: [],
        modelSelection,
        createdBy: "user",
        creationSource: "web",
        mode: "auto",
      });
      yield* effectWorker.drain();
      yield* threadManagement
        .streamStoredEventsFrom({
          threadId,
          afterSequence: 0,
          eventType: "provider-turn.updated",
        })
        .pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "provider-turn.updated" && event.payload.status === "running",
          ),
          Stream.runHead,
        );

      const input = yield* decodeUpsertInput({
        id: "scheduled-task:busy-thread",
        title: "Check progress",
        prompt: "Check progress",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId,
        threadId,
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: "codex", model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      const createdFrom = { threadId: ThreadId.make("thread:scheduler") };
      const { task } = yield* service.upsert({ ...input, createdFrom });

      const runPoll = (taskId: ScheduledTaskId = task.id) =>
        Effect.gen(function* () {
          const before = (yield* service.list()).tasks.find((candidate) => candidate.id === taskId);
          yield* Effect.flatten(Ref.get(runDueWork));
          yield* service.subscribeList().pipe(
            Stream.map(({ tasks }) => tasks.find((candidate) => candidate.id === taskId)),
            Stream.filter(
              (current) =>
                current !== undefined &&
                current.lastRunStatus !== "running" &&
                (current.nextRunAt !== before?.nextRunAt ||
                  current.updatedAt !== before?.updatedAt),
            ),
            Stream.runHead,
          );
        });

      for (let interval = 0; interval < 3; interval++) {
        yield* TestClock.adjust("61 seconds");
        yield* runPoll();
        // Each late poll keeps the next occurrence on the task's minute cadence.
        expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(
          `2026-07-01T09:0${interval + 2}:00.000Z`,
        );
      }

      const queuedOccurrencesOf = (taskId: typeof task.id) =>
        threadManagement.getThreadRecords(threadId, ["runs", "messages"]).pipe(
          Effect.map(
            ({ runs, messages }) =>
              runs
                .filter((run) => run.status === "queued")
                .map((run) => messages.find((message) => message.id === run.userMessageId))
                .filter((message) => message?.scheduledTaskId === taskId).length,
          ),
        );
      const queuedOccurrences = queuedOccurrencesOf(task.id);
      // Skipped intervals still move the schedule forward.
      expect(yield* queuedOccurrences).toBe(1);
      const [listed] = (yield* service.list()).tasks;
      expect(Date.parse(listed?.nextRunAt ?? "")).toBeGreaterThan(
        Date.parse("2026-07-01T09:03:03.000Z"),
      );
      // Accepted is not delivered: the agent has not read the waiting copy.
      expect(listed?.lastRunQueued).toBe(true);

      // A steering task sends the waiting copy now instead of skipping or adding a second one.
      const { task: edited } = yield* service.upsert({ ...input, sendMode: "auto" });
      expect(edited.createdFrom).toEqual(createdFrom);
      yield* TestClock.adjust("61 seconds");
      // A finished turn that cannot be decoded does not stop the steer, because it is never read.
      yield* sql`INSERT INTO orchestration_v2_projection_provider_turns
        (provider_turn_id, provider_thread_id, thread_id, node_id, ordinal, status, payload_json)
        VALUES ('provider-turn:old', 'provider-thread:old', ${threadId}, 'node:old', 0, 'completed', '{}')`;
      yield* untilRunsEnd(Effect.flatten(Ref.get(runDueWork)), 1);
      yield* sql`DELETE FROM orchestration_v2_projection_provider_turns
        WHERE provider_turn_id = 'provider-turn:old'`;
      expect(sentNow).toHaveLength(1);
      // The skip said that this copy still waited, which it no longer does.
      expect(listed?.lastSkippedRun?.reason).toBe("previous_run_waiting");
      expect((yield* service.list()).tasks[0]?.lastSkippedRun).toBeUndefined();

      // Promotion removed the queued run while the unread steer is still in flight; the next
      // interval sees the unread steer and does not enqueue a second copy, also after a "Run now".
      yield* service.runNow({ id: task.id });
      yield* TestClock.adjust("61 seconds");
      yield* runPoll();
      const recordsAfterSteer = yield* threadManagement.getThreadRecords(threadId, ["messages"]);
      expect(
        recordsAfterSteer.messages.filter((message) => message.scheduledTaskId === task.id),
      ).toHaveLength(2);
      expect((yield* service.list()).tasks[0]?.lastSkippedRun?.reason).toBe(
        "previous_steer_unread",
      );

      // The provider declines the steer and its message returns to a held queue.
      yield* effectWorker.drain();
      const declinedMessage = recordsAfterSteer.messages.find((message) =>
        message.id.endsWith(":scheduled"),
      )!;
      const heldRunId = RunId.make("run:held-requeued");
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("seed:busy:steer-requeued"),
            type: "run.created",
            threadId,
            occurredAt: yield* DateTime.now,
            payload: makeRun(threadId, heldRunId, yield* DateTime.now, {
              ordinal: 10,
              status: "queued",
              queuePosition: 1,
              queueHeld: true,
              userMessageId: declinedMessage.id,
            }),
          },
          {
            id: EventId.make("seed:busy:steer-requeued-message"),
            type: "message.updated",
            threadId,
            occurredAt: yield* DateTime.now,
            payload: { ...declinedMessage, runId: heldRunId },
          },
        ],
      });
      yield* service.upsert({ ...input, sendMode: "queue" });
      yield* TestClock.adjust("61 seconds");
      yield* untilRunsEnd(Effect.flatten(Ref.get(runDueWork)), 1);
      const [blocked] = (yield* service.list()).tasks;
      // A newer copy would wait behind the same turn, so the held one stays until that ends.
      expect(blocked?.lastRunStatus).toBe("succeeded");
      expect(blocked?.lastRunError).toBeNull();
      expect(blocked?.lastSkippedRun?.reason).toBe("previous_run_waiting");
      expect(
        (yield* waitingRuns(threadManagement, threadId)).map(({ message }) => message.id),
      ).toEqual([declinedMessage.id]);
      expect(yield* queuedOccurrences).toBe(1);

      // Run now is an explicit request, so it still queues behind the waiting one.
      yield* service.runNow({ id: task.id });
      expect(yield* queuedOccurrences).toBe(2);

      // Once the queued copies start, the next interval sends again.
      const beforeStart = yield* threadManagement.getThreadRecords(threadId, ["runs"]);
      const queuedRuns = beforeStart.runs.filter((run) => run.status === "queued");
      const nowRunning = yield* DateTime.now;
      yield* eventSink.write({
        events: queuedRuns.map((run, index) => ({
          id: EventId.make(`seed:busy:start-queued:${index}`),
          type: "run.updated" as const,
          threadId,
          occurredAt: nowRunning,
          payload: { ...run, status: "running" as const, startedAt: nowRunning },
        })),
      });
      yield* TestClock.adjust("61 seconds");
      yield* runPoll();
      expect(yield* queuedOccurrences).toBe(1);
      const [resumed] = (yield* service.list()).tasks;
      expect(resumed?.lastRunStatus).toBe("succeeded");
      expect(resumed?.lastRunError).toBeNull();

      // A one-time task's only scheduled occurrence still sends behind a queued Run now.
      const { task: once } = yield* service.upsert(
        yield* decodeUpsertInput({
          id: "scheduled-task:busy-thread-once",
          title: "Check once",
          prompt: "Check once",
          enabled: true,
          schedule: {
            type: "once",
            runAt: DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 60 })),
          },
          projectId,
          threadId,
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        }),
      );
      yield* service.runNow({ id: once.id });
      yield* TestClock.adjust("61 seconds");
      yield* runPoll(once.id);
      expect(yield* queuedOccurrencesOf(once.id)).toBe(2);
    }).pipe(Effect.provide(serviceLayer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "idle polls still wake for tasks saved later, recorded due times, and beside far-future tasks",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
      const launched = yield* Deferred.make<string>();
      const serviceLayer = makeScheduledTaskServiceLayer({
        decorateLaunch: (real) => ({
          ...real,
          isNonGitProject: () => Effect.succeed(false),
          launch: (input) =>
            Deferred.succeed(launched, input.title).pipe(
              Effect.as(makeStubLaunchResult(ThreadId.make("thread-idle-poll"), input)),
            ),
        }),
      });
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        // The first poll finds no tasks and remembers that nothing is due.
        yield* TestClock.adjust("6 seconds");
        // Its year-10000+ next run sorts first as text; it must not hide the task below.
        yield* service.upsert(
          yield* decodeUpsertInput({
            title: "Far future",
            prompt: "Review the open pull requests.",
            enabled: true,
            schedule: { type: "interval", everyMs: 3e14 },
            projectId: "project-idle-poll",
            workspaceStrategy: { type: "root" },
            modelSelection: { instanceId: "codex", model: "gpt-5.4" },
            runtimeMode: "full-access",
            interactionMode: "default",
          }),
        );
        const created = yield* service.upsert(
          yield* decodeUpsertInput({
            title: "Idle poll",
            prompt: "Review the open pull requests.",
            enabled: true,
            schedule: { type: "interval", everyMs: 60_000 },
            projectId: "project-idle-poll",
            workspaceStrategy: { type: "root" },
            modelSelection: { instanceId: "codex", model: "gpt-5.4" },
            runtimeMode: "full-access",
            interactionMode: "default",
          }),
        );
        // This poll records the new task's due time; the later ones must still fire it.
        yield* TestClock.adjust("6 seconds");
        yield* TestClock.adjust("60 seconds");
        expect(yield* Deferred.await(launched)).toBe(created.task.title);
      }).pipe(Effect.provide(serviceLayer));
    }),
);

it.effect("a fixed-time slot missed while the server was off shows on the task", () =>
  Effect.gen(function* () {
    const at = (hour: number, minute = 0, day = 1) =>
      DateTime.makeZonedUnsafe(
        { year: 2026, month: 7, day, hour, minute, second: 0, millisecond: 0 },
        { timeZone: DateTime.zoneMakeLocal(), adjustForTimeZone: true },
      );
    yield* TestClock.setTime(DateTime.toEpochMillis(at(8)));
    const launches = yield* Ref.make(0);
    const sql = yield* SqlClient.SqlClient;
    const withServer = <A, E>(
      effect: Effect.Effect<A, E, ScheduledTaskService.ScheduledTaskService>,
    ) =>
      effect.pipe(
        Effect.provide(
          Layer.fresh(
            makeScheduledTaskServiceLayer({
              sql,
              decorateLaunch: (real) => ({
                ...real,
                isNonGitProject: () => Effect.succeed(false),
                launch: (input) =>
                  Ref.update(launches, (count) => count + 1).pipe(
                    Effect.as(makeStubLaunchResult(ThreadId.make("thread-missed-slot"), input)),
                  ),
              }),
            }),
          ),
        ),
      );

    const taskId = yield* withServer(
      Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const { task } = yield* service.upsert(
          yield* decodeUpsertInput({
            title: "Morning bookkeeping",
            prompt: "Update yesterday's notes.",
            enabled: true,
            schedule: { type: "fixed_time", timeOfDay: "09:00" },
            projectId: "project-missed-slot",
            workspaceStrategy: { type: "root" },
            modelSelection: { instanceId: "codex", model: "gpt-5.4" },
            runtimeMode: "full-access",
            interactionMode: "default",
          }),
        );
        yield* service.runNow({ id: task.id });
        return task.id;
      }),
    );

    // The server is off across the 09:00 slot and comes back at 09:30.
    yield* TestClock.setTime(DateTime.toEpochMillis(at(9, 30)));
    const [listed] = yield* withServer(
      Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* TestClock.adjust("6 seconds");
        return (yield* service.list()).tasks;
      }),
    );

    expect(listed?.id).toBe(taskId);
    expect(yield* Ref.get(launches)).toBe(1);
    expect(listed?.nextRunAt).toBe(DateTime.formatIso(DateTime.toUtc(at(9, 0, 2))));
    // The skipped slot must not read as the earlier manual run's clean success.
    expect({ status: listed?.lastRunStatus, error: listed?.lastRunError }).not.toEqual({
      status: "succeeded",
      error: null,
    });

    // Off again across the next slot, it comes back five minutes into the one after: that one runs.
    yield* TestClock.setTime(DateTime.toEpochMillis(at(9, 5, 3)));
    const [later] = yield* withServer(
      Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* TestClock.adjust("6 seconds");
        return (yield* service.list()).tasks;
      }),
    );

    expect(yield* Ref.get(launches)).toBe(2);
    expect(later?.nextRunAt).toBe(DateTime.formatIso(DateTime.toUtc(at(9, 0, 4))));

    // It stops during that run and stays off across the next slot. Five minutes into the one
    // after, that one runs too.
    yield* sql`UPDATE scheduled_tasks SET last_run_status = 'running'`;
    yield* TestClock.setTime(DateTime.toEpochMillis(at(9, 5, 5)));
    const [recovered] = yield* withServer(
      Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* TestClock.adjust("6 seconds");
        return (yield* service.list()).tasks;
      }),
    );

    expect(yield* Ref.get(launches)).toBe(3);
    expect(recovered?.nextRunAt).toBe(DateTime.formatIso(DateTime.toUtc(at(9, 0, 6))));

    // The slot was saved an hour's zone to the east, so its 09:00 is 08:00 here. The day still
    // gets one run, at 09:00 here.
    yield* sql`UPDATE scheduled_tasks SET next_run_at = ${DateTime.formatIso(DateTime.toUtc(at(8, 0, 6)))}`;
    const pollAt = (time: DateTime.Zoned) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(DateTime.toEpochMillis(time));
        return yield* withServer(
          Effect.gen(function* () {
            const service = yield* ScheduledTaskService.ScheduledTaskService;
            yield* TestClock.adjust("6 seconds");
            return (yield* service.list()).tasks[0]?.nextRunAt;
          }),
        );
      });
    expect(yield* pollAt(at(8, 0, 6))).toBe(DateTime.formatIso(DateTime.toUtc(at(9, 0, 6))));
    expect(yield* Ref.get(launches)).toBe(3);
    expect(yield* pollAt(at(9, 0, 6))).toBe(DateTime.formatIso(DateTime.toUtc(at(9, 0, 7))));
    expect(yield* Ref.get(launches)).toBe(4);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "holds a fresh-session occurrence while the previous one awaits its background work",
  () =>
    Effect.gen(function* () {
      const startIso = "2026-07-01T09:00:00.000Z";
      const startAt = DateTime.makeUnsafe(startIso);
      yield* TestClock.setTime(Date.parse(startIso));

      const taskId = ScheduledTaskId.make("scheduled-task:awaiting");
      const projectId = ProjectId.make("project-awaiting");
      const threadId = ThreadId.make("thread:awaiting");
      const previousRunId = RunId.make("run:previous");
      const previousMessageId = MessageId.make("message:previous");
      const providerThreadId = ProviderThreadId.make("provider-thread:previous");

      const sends = yield* Ref.make(0);
      const runDueWork = yield* Ref.make<Effect.Effect<void>>(Effect.void);
      const serviceLayer = makeScheduledTaskServiceLayer({
        scheduler: {
          register: (name, work) =>
            name !== "scheduled-tasks"
              ? Effect.void
              : Effect.context<Effect.Services<typeof work>>().pipe(
                  Effect.flatMap((context) =>
                    Ref.set(runDueWork, work.pipe(Effect.provideContext(context), Effect.ignore)),
                  ),
                ),
        },
        decorateLaunch: (real) => ({
          ...real,
          isNonGitProject: () => Effect.succeed(false),
        }),
        decorateThreadManagement: (real) => ({
          ...real,
          sendToThread: (input) =>
            Ref.update(sends, (count) => count + 1).pipe(Effect.andThen(real.sendToThread(input))),
        }),
      });

      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const service = yield* ScheduledTaskService.ScheduledTaskService;

        // Seed the previous occurrence that ended its turn while awaiting a running background command.
        const claudeInstanceId = ProviderInstanceId.make("claudeAgent");
        const claudeModel = { instanceId: claudeInstanceId, model: "claude-haiku-4-5" };
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("seed:awaiting:thread"),
              type: "thread.created",
              threadId,
              occurredAt: startAt,
              payload: makeThread(threadId, startAt, {
                projectId,
                providerInstanceId: claudeInstanceId,
                modelSelection: claudeModel,
                activeProviderThreadId: providerThreadId,
              }),
            },
            {
              id: EventId.make("seed:awaiting:provider-thread"),
              type: "provider-thread.updated",
              threadId,
              occurredAt: startAt,
              payload: makeProviderThread(threadId, providerThreadId, startAt, {
                driver: ProviderDriverKind.make("claudeAgent"),
                providerInstanceId: claudeInstanceId,
                status: "idle",
                pendingBackgroundTasks: [
                  {
                    kind: "command",
                    taskId: "bg-1",
                    runId: previousRunId,
                    awaited: true,
                  },
                ],
              }),
            },
            {
              id: EventId.make("seed:awaiting:run"),
              type: "run.created",
              threadId,
              occurredAt: startAt,
              payload: makeRun(threadId, previousRunId, startAt, {
                status: "completed",
                providerInstanceId: claudeInstanceId,
                modelSelection: claudeModel,
                providerThreadId,
                userMessageId: previousMessageId,
              }),
            },
            {
              id: EventId.make("seed:awaiting:message"),
              type: "message.updated",
              threadId,
              occurredAt: startAt,
              payload: makeMessage(threadId, previousMessageId, startAt, {
                runId: previousRunId,
                role: "user",
                text: "Run the check",
                scheduledTaskId: taskId,
              }),
            },
          ],
        });

        yield* service.upsert(
          yield* decodeUpsertInput({
            id: taskId,
            title: "Run the check",
            prompt: "Run the check",
            enabled: true,
            schedule: { type: "interval", everyMs: 60_000 },
            projectId,
            threadId,
            threadMode: "fresh_session",
            workspaceStrategy: { type: "root" },
            modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" },
            runtimeMode: "full-access",
            interactionMode: "default",
          }),
        );

        yield* TestClock.adjust("61 seconds");
        yield* untilRunsEnd(Effect.flatten(Ref.get(runDueWork)), 1);

        expect(yield* Ref.get(sends)).toBe(0);
        expect((yield* service.list()).tasks[0]?.lastSkippedRun?.reason).toBe(
          "previous_run_background_work",
        );
      }).pipe(Effect.provide(serviceLayer));
    }),
);

it.effect("a dispatch that never returns does not stop other due tasks", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const launched = yield* Ref.make<ReadonlyArray<string>>([]);
    const serviceLayer = makeScheduledTaskServiceLayer({
      decorateLaunch: (real) => ({
        ...real,
        launch: (input) =>
          Ref.update(launched, (titles) => [...titles, input.title]).pipe(
            Effect.andThen(
              input.title === "Hangs"
                ? Effect.never
                : Effect.succeed(
                    makeStubLaunchResult(ThreadId.make(`thread-${input.title}`), input),
                  ),
            ),
          ),
        isNonGitProject: () => Effect.succeed(false),
      }),
    });
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const upsert = (title: string) =>
        decodeUpsertInput({
          title,
          prompt: "Review the open pull requests.",
          enabled: true,
          schedule: { type: "interval", everyMs: 60_000 },
          projectId: "project-hung-dispatch",
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        }).pipe(Effect.flatMap(service.upsert));
      yield* upsert("Hangs");
      yield* TestClock.adjust("1 second");
      yield* upsert("Healthy");
      // Both are due within one tick; the first one's launch never returns.
      for (let minute = 0; minute < 5; minute++) yield* TestClock.adjust("61 seconds");
      expect(yield* Ref.get(launched)).toContain("Healthy");
    }).pipe(Effect.provide(serviceLayer));
  }),
);

const withClockPolls = <A, E, R>(
  schedule: ScheduledTaskUpsertInput["schedule"],
  use: (
    pollAt: (time: string) => Effect.Effect<number, ScheduledTaskError>,
    task: Effect.Effect<ScheduledTask | undefined, ScheduledTaskError>,
  ) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const launches = yield* Ref.make(0);
    const runDueWork = yield* Ref.make<Effect.Effect<void>>(Effect.void);
    const serviceLayer = makeScheduledTaskServiceLayer({
      // Capture the poll pass: a jump of the test clock would poll at every tick in between.
      scheduler: {
        register: (name, work) =>
          name !== "scheduled-tasks"
            ? Effect.void
            : Effect.context<Effect.Services<typeof work>>().pipe(
                Effect.flatMap((context) =>
                  Ref.set(runDueWork, work.pipe(Effect.provideContext(context), Effect.ignore)),
                ),
              ),
      },
      decorateLaunch: (real) => ({
        ...real,
        isNonGitProject: () => Effect.succeed(false),
        launch: (input) =>
          Ref.update(launches, (count) => count + 1).pipe(
            Effect.as(makeStubLaunchResult(ThreadId.make("thread-clock"), input)),
          ),
      }),
    });
    return yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(
        yield* decodeUpsertInput({
          title: "Recurring",
          prompt: "Check progress",
          enabled: true,
          schedule,
          projectId: "project-clock",
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        }),
      );
      return yield* use(
        (time) =>
          TestClock.setTime(Date.parse(time)).pipe(
            Effect.andThen(Effect.flatten(Ref.get(runDueWork))),
            Effect.andThen(service.list()),
            Effect.andThen(Ref.get(launches)),
          ),
        service.list().pipe(Effect.map(({ tasks }) => tasks[0])),
      );
    }).pipe(Effect.provide(serviceLayer));
  });

it.effect("a recurring task keeps running after the clock was briefly ahead", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T10:00:00.000Z"));
    yield* withClockPolls({ type: "interval", everyMs: 300_000 }, (pollAt) =>
      Effect.gen(function* () {
        expect(yield* pollAt("2026-07-02T10:00:00.000Z")).toBe(1);
        // The clock is right again, and an hour passes.
        yield* pollAt("2026-07-01T10:01:00.000Z");
        expect(yield* pollAt("2026-07-01T11:01:00.000Z")).toBeGreaterThan(1);
      }),
    );
  }),
);

it.effect.each([
  { schedule: { type: "fixed_time", timeOfDay: "09:00" }, back: "2026-07-01T09:06:00.000Z" },
  { schedule: { type: "fixed_time", timeOfDay: "09:00" }, back: "2026-07-01T14:00:00.000Z" },
  { schedule: { type: "interval", everyMs: 86_400_000 }, back: "2026-07-01T14:00:00.000Z" },
] as const)("a clock briefly behind does not repeat a $schedule.type run at $back", (row) =>
  Effect.gen(function* () {
    vi.stubEnv("TZ", "UTC");
    yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllEnvs()));
    yield* TestClock.setTime(Date.parse("2026-06-30T09:00:00.000Z"));
    yield* withClockPolls(row.schedule, (pollAt, task) =>
      Effect.gen(function* () {
        expect(yield* pollAt("2026-07-01T09:00:02.000Z")).toBe(1);
        const ran = yield* task;
        yield* pollAt("2026-06-30T09:06:00.000Z");
        expect(yield* pollAt(row.back)).toBe(1);
        expect(yield* task).toMatchObject({
          nextRunAt: ran?.nextRunAt,
          lastRunStatus: ran?.lastRunStatus,
        });
      }),
    );
  }),
);

const movingTo = {
  handoffId: "handoff:scheduled",
  environmentId: EnvironmentId.make("environment:laptop"),
  label: "Work laptop",
} as const;

/** A scheduled task bound to an idle thread, with the poll pass and gate processes in hand. */
const withMovableThread = <A, E>(
  body: (input: {
    readonly service: ScheduledTaskService.ScheduledTaskService["Service"];
    readonly poll: Effect.Effect<void>;
    readonly gateRuns: Ref.Ref<number>;
    readonly duringGate: Ref.Ref<Effect.Effect<void>>;
    readonly setHandoff: (handoff: OrchestrationV2ThreadHandoff | null) => Effect.Effect<void>;
    readonly sends: Effect.Effect<number>;
    readonly schedule: (
      schedule: Record<string, unknown>,
    ) => ReturnType<ScheduledTaskService.ScheduledTaskService["Service"]["upsert"]>;
    readonly awaitTask: (
      matches: (task: {
        readonly enabled: boolean;
        readonly lastRunStatus: string;
        readonly nextRunAt: string | null;
      }) => boolean,
    ) => Effect.Effect<void>;
  }) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:movable");
    const projectId = ProjectId.make("project-movable");
    const sql = yield* SqlClient.SqlClient;
    const runDueWork = yield* Ref.make<Effect.Effect<void>>(Effect.void);
    const gateRuns = yield* Ref.make(0);
    const duringGate = yield* Ref.make<Effect.Effect<void>>(Effect.void);
    const serviceLayer = makeScheduledTaskServiceLayer({
      sql,
      scheduler: {
        register: (name, work) =>
          name !== "scheduled-tasks"
            ? Effect.void
            : Effect.context<Effect.Services<typeof work>>().pipe(
                Effect.flatMap((context) =>
                  Ref.set(runDueWork, work.pipe(Effect.provideContext(context), Effect.ignore)),
                ),
              ),
      },
      processRunner: {
        run: () =>
          Ref.update(gateRuns, (count) => count + 1).pipe(
            Effect.andThen(Effect.flatten(Ref.get(duringGate))),
            Effect.as({
              stdout: "",
              stderr: "",
              code: ChildProcessSpawner.ExitCode(0),
              timedOut: false,
              stdoutTruncated: false,
              stderrTruncated: false,
              stdoutInvalidUtf8: false,
              stderrInvalidUtf8: false,
            }),
          ),
      },
    });

    return yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const now = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("seed:movable:thread"),
            type: "thread.created",
            threadId,
            occurredAt: now,
            // A folder of its own, so a gate script can start without a project record.
            payload: makeThread(threadId, now, { projectId, worktreePath: "/worktree" }),
          },
        ],
      });
      let current: OrchestrationV2ThreadHandoff["state"] | null = null;
      let changes = 0;
      return yield* body({
        service,
        poll: Effect.flatten(Ref.get(runDueWork)),
        gateRuns,
        duringGate,
        setHandoff: (handoff) =>
          Effect.suspend(() => {
            const expected = current;
            current = handoff?.state ?? null;
            return threadManagement.dispatch({
              type: "thread.handoff.update",
              commandId: CommandId.make(`command:test:handoff:${changes++}`),
              threadId,
              expected,
              handoff,
            });
          }).pipe(Effect.asVoid, Effect.orDie),
        sends: threadManagement.getThreadRecords(threadId, ["messages"]).pipe(
          Effect.map(({ messages }) => messages.length),
          Effect.orDie,
        ),
        schedule: (schedule) =>
          decodeUpsertInput({
            id: "scheduled-task:movable",
            title: "Check progress",
            prompt: "Check progress",
            enabled: true,
            schedule,
            projectId,
            threadId,
            workspaceStrategy: { type: "root" },
            modelSelection: { instanceId: "codex", model: "gpt-5.4" },
            runtimeMode: "full-access",
            interactionMode: "default",
            gateScript: "test -f ready",
          }).pipe(Effect.orDie, Effect.flatMap(service.upsert)),
        awaitTask: (matches) =>
          service.subscribeList().pipe(
            Stream.filter(({ tasks }) => tasks[0] !== undefined && matches(tasks[0])),
            Stream.runHead,
            Effect.asVoid,
            Effect.orDie,
          ),
      });
    }).pipe(Effect.provide(serviceLayer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory));

it.effect("starts no gate script for a thread that moved away", () =>
  withMovableThread(({ service, poll, gateRuns, setHandoff, sends, schedule, awaitTask }) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
      yield* schedule({ type: "interval", everyMs: 60_000 });
      yield* setHandoff({
        ...movingTo,
        state: "departed",
        threadId: ThreadId.make("thread:on-laptop"),
      });
      yield* TestClock.adjust("61 seconds");
      yield* poll;
      yield* awaitTask((task) => !task.enabled);

      expect(yield* Ref.get(gateRuns)).toBe(0);
      expect(yield* sends).toBe(0);
      expect((yield* service.list()).tasks[0]?.lastRunError).toMatch(/moved to Work laptop/);
    }),
  ),
);

it.effect.each([
  { state: "pending", startsDuringGate: false },
  { state: "departing", startsDuringGate: false },
  { state: "departing", startsDuringGate: true },
] as const)(
  "a task due while its thread is $state waits for the move (started during the gate: $startsDuringGate)",
  ({ state, startsDuringGate }) =>
    withMovableThread(
      ({ service, poll, gateRuns, duringGate, setHandoff, sends, schedule, awaitTask }) =>
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
          const { task } = yield* schedule({ type: "once", runAt: "2026-07-01T09:01:00.000Z" });
          const startMove = setHandoff({ ...movingTo, state });
          if (startsDuringGate) yield* Ref.set(duringGate, startMove);
          else yield* startMove;
          yield* TestClock.adjust("61 seconds");
          yield* poll;

          const [held] = (yield* service.list()).tasks;
          expect(held?.lastRunStatus).toBe("never");
          expect(held?.lastRunError).toBeNull();
          expect(held?.nextRunAt).toBe(task.nextRunAt);
          expect(yield* sends).toBe(0);
          expect(yield* Ref.get(gateRuns)).toBe(startsDuringGate ? 1 : 0);

          yield* Ref.set(duringGate, Effect.void);
          yield* setHandoff(null);
          yield* TestClock.adjust("5 seconds");
          yield* poll;
          yield* awaitTask((current) => current.lastRunStatus === "succeeded");
          expect(yield* sends).toBe(1);
        }),
    ),
);

it.effect("a fixed-time run held past its grace period goes out once the move ends", () =>
  withMovableThread(({ service, poll, setHandoff, sends, schedule, awaitTask }) =>
    Effect.gen(function* () {
      const at = (hour: number, minute: number) =>
        DateTime.toEpochMillis(
          DateTime.makeZonedUnsafe(
            { year: 2026, month: 7, day: 1, hour, minute, second: 0, millisecond: 0 },
            { timeZone: DateTime.zoneMakeLocal(), adjustForTimeZone: true },
          ),
        );
      yield* TestClock.setTime(at(8, 0));
      const { task } = yield* schedule({ type: "fixed_time", timeOfDay: "09:00" });
      yield* setHandoff({ ...movingTo, state: "departing" });
      yield* TestClock.setTime(at(9, 30));

      const held = yield* Deferred.make<void>();
      const tracer = Tracer.make({
        span: (options) => {
          const span = new Tracer.NativeSpan(options);
          const end = span.end.bind(span);
          span.end = (...args) => {
            end(...args);
            if (span.name === "ScheduledTaskService.holdForMove") {
              Deferred.doneUnsafe(held, Effect.void);
            }
          };
          return span;
        },
      });
      yield* poll.pipe(Effect.withTracer(tracer));
      yield* Deferred.await(held);

      const [waiting] = (yield* service.list()).tasks;
      expect(waiting?.lastRunStatus).toBe("never");
      expect(waiting?.lastRunError).toBeNull();
      expect(waiting?.nextRunAt).toBe(task.nextRunAt);
      expect(yield* sends).toBe(0);

      yield* setHandoff(null);
      yield* poll;
      yield* awaitTask((current) => current.lastRunStatus === "succeeded");
      expect(yield* sends).toBe(1);
    }),
  ),
);
