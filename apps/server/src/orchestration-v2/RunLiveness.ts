import type { RunAttemptId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2RunLiveness,
  OrchestrationV2TurnItem,
  RunStartPhase,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderAdapterEvent } from "@t3tools/provider-core/server/ProviderAdapter";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { PROVIDER_RETRY_BUDGET_MS } from "@t3tools/provider-core/server/failure";
import { Quiescence } from "@t3tools/shared/Quiescence";
import { deriveBlockedOnThreadWait } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

/**
 * Covers preparing the folder, opening the session and the provider reporting a turn together.
 * Longer than any adapter's limit on starting, so an adapter that gives up reports its failure
 * first. Waiting for the first reply counts as silence, since the provider's turn exists by then.
 */
export const RUN_START_BOUND_MS = PROVIDER_RETRY_BUDGET_MS;
/** Past the budget after which adapters end a turn whose request went unanswered. */
export const RUN_QUIET_BOUND_MS = PROVIDER_RETRY_BUDGET_MS + 60_000;
const LABEL_MAX_CHARS = 120;

type LastSeen = NonNullable<OrchestrationV2RunLiveness["lastSeen"]>;
type ActiveStatus = "preparing" | "starting" | "running";

interface ActiveRun {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly attemptId: RunAttemptId | null;
  status: ActiveStatus;
  readonly beganAtMs: number;
  started: boolean;
  lastAtMs: number;
  last: LastSeen | undefined;
  readonly open: Map<TurnItemId, LastSeen>;
  /** The provider announced a retry; ProviderSessionManager ends that turn if it stays silent. */
  readonly retrying: Set<TurnItemId>;
  /** What the stored run says. */
  recorded: OrchestrationV2RunLiveness | undefined;
  startupPhase: string | undefined;
  readonly wake: Queue.Queue<void>;
}

const activeStatus = (status: OrchestrationV2Run["status"]): ActiveStatus | null =>
  status === "preparing" || status === "starting" || status === "running" ? status : null;

function itemLabel(item: OrchestrationV2TurnItem): string | undefined {
  const text =
    item.type === "command_execution"
      ? item.input
      : item.type === "dynamic_tool"
        ? (item.title ?? item.toolName)
        : item.type === "subagent"
          ? (item.title ?? item.prompt)
          : item.type === "error"
            ? item.failure.message
            : null;
  const line = text?.replace(/\s+/gu, " ").trim();
  if (!line) return undefined;
  return line.length > LABEL_MAX_CHARS ? `${line.slice(0, LABEL_MAX_CHARS - 1)}…` : line;
}

const isWork = (type: OrchestrationV2TurnItem["type"]) =>
  type === "command_execution" ||
  type === "dynamic_tool" ||
  type === "subagent" ||
  type === "file_change" ||
  type === "file_search" ||
  type === "web_search" ||
  type === "compaction";

/** The run and thread an event names. Both can be a native subagent's own. */
function eventSource(event: ProviderAdapterEvent): {
  readonly threadId?: ThreadId | undefined;
  readonly runId?: RunId | null | undefined;
  readonly attemptId?: RunAttemptId | null | undefined;
} {
  switch (event.type) {
    case "turn_item.updated":
      return event.turnItem;
    case "message.updated":
      return event.message;
    case "node.updated":
      return event.node;
    case "plan.updated":
      return event.plan;
    case "subagent.updated":
      return event.subagent;
    case "provider_turn.updated":
      return {
        threadId: event.threadId,
        attemptId:
          event.providerTurn.status === "pending" ? undefined : event.providerTurn.runAttemptId,
      };
    case "command_output.delta":
    case "steer.updated":
    case "runtime_request.updated":
      return { threadId: event.threadId };
    default:
      return {};
  }
}

export class RunActivity extends Context.Service<
  RunActivity,
  {
    /**
     * Counts a provider event as progress of the run it belongs to. An event that names no active
     * run, such as one from a native subagent's thread, counts for every thread on its session: a
     * run called quiet too late misleads less than one called quiet while its subagents work.
     */
    readonly note: (
      event: ProviderAdapterEvent,
      sessionThreadIds: Iterable<ThreadId>,
    ) => Effect.Effect<void>;
    /** The run being watched on each thread. */
    readonly runs: Map<ThreadId, ActiveRun>;
  }
>()("t3/orchestration-v2/RunLiveness/RunActivity") {}

export const layerActivity = Layer.sync(RunActivity, () => {
  const runs = new Map<ThreadId, ActiveRun>();
  const progress = (run: ActiveRun, nowMs: number) => {
    run.lastAtMs = nowMs;
    return run.recorded === undefined ? Effect.void : Queue.offer(run.wake, undefined);
  };
  return RunActivity.of({
    runs,
    // Runs for every provider event; a span would be per-event noise.
    note: Effect.fnUntraced(function* (event, sessionThreadIds) {
      if (runs.size === 0 || event.type === "prompt_suggestion.updated") return;
      const nowMs = yield* Clock.currentTimeMillis;
      if (event.type === "provider_session.updated") {
        // Adapters rewrite the session for many reasons; only its startup phase says where a turn is.
        const { startupPhase, startupPhaseThreadId } = event.providerSession;
        for (const threadId of sessionThreadIds) {
          const run = runs.get(threadId);
          if (run === undefined || (startupPhaseThreadId ?? threadId) !== threadId) continue;
          if (run.startupPhase === startupPhase) continue;
          run.startupPhase = startupPhase;
          yield* progress(run, nowMs);
        }
        return;
      }
      const source = eventSource(event);
      const run = source.threadId === undefined ? undefined : runs.get(source.threadId);
      if (run === undefined) {
        for (const threadId of sessionThreadIds) {
          const shared = runs.get(threadId);
          if (shared !== undefined) yield* progress(shared, nowMs);
        }
        return;
      }
      // An earlier turn's background work reports on the same thread and starts nothing.
      if (source.runId === run.runId || (source.attemptId && source.attemptId === run.attemptId)) {
        if (event.type !== "turn_item.updated" || event.turnItem.type !== "user_message") {
          run.started = true;
        }
      }
      if (event.type === "turn_item.updated" && event.turnItem.runId === run.runId) {
        noteItem(run, event.turnItem);
      }
      yield* progress(run, nowMs);
    }),
  });
});

function noteItem(run: ActiveRun, item: OrchestrationV2TurnItem) {
  if (item.type === "user_message") return;
  const label = itemLabel(item);
  const seen: LastSeen = { type: item.type, ...(label === undefined ? {} : { label }) };
  run.last = seen;
  if (item.status === "running" && isWork(item.type)) {
    run.open.set(item.id, { ...seen, running: true });
  } else {
    run.open.delete(item.id);
  }
  // Only a retry with its turn and thread is watched for a stall; any other one can go quiet.
  if (
    item.type === "error" &&
    item.retry !== undefined &&
    item.status === "running" &&
    item.providerTurnId !== null &&
    item.providerThreadId !== null
  ) {
    run.retrying.add(item.id);
  } else {
    run.retrying.delete(item.id);
  }
}

const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

const START_PHASE: Record<ActiveStatus, RunStartPhase> = {
  preparing: "workspace",
  starting: "session",
  running: "prompt",
};

/** What the run should say about itself now; undefined while there is nothing to say. */
function currentLiveness(run: ActiveRun, nowMs: number): OrchestrationV2RunLiveness | undefined {
  if (!run.started) {
    if (nowMs - run.beganAtMs < RUN_START_BOUND_MS) return undefined;
    return {
      state: "not_started",
      since: iso(run.beganAtMs),
      phase: START_PHASE[run.status],
    };
  }
  if (run.retrying.size > 0 || nowMs - run.lastAtMs < RUN_QUIET_BOUND_MS) return undefined;
  const lastSeen = [...run.open.values()].at(-1) ?? run.last;
  return {
    state: "quiet",
    since: iso(run.lastAtMs),
    ...(lastSeen === undefined ? {} : { lastSeen }),
  };
}

const sameLiveness = (
  left: OrchestrationV2RunLiveness | undefined,
  right: OrchestrationV2RunLiveness | undefined,
) =>
  left?.state === right?.state &&
  left?.since === right?.since &&
  left?.phase === right?.phase &&
  left?.lastSeen?.type === right?.lastSeen?.type &&
  left?.lastSeen?.label === right?.lastSeen?.label &&
  left?.lastSeen?.running === right?.lastSeen?.running;

/**
 * Records on an active run that it has not started or has gone quiet, and takes it back when the
 * provider reports again. It only observes: it never stops, retries or moves a run.
 */
export const layerWatch = Layer.effectDiscard(
  Effect.gen(function* () {
    const { runs } = yield* RunActivity;
    const eventSink = yield* EventSink.EventSinkV2;
    const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const quiescence = yield* Quiescence;
    const watches = yield* FiberMap.make<ThreadId>();

    /** A run that waits for a person or for another thread is not quiet. */
    const waitsForOthers = Effect.fn("RunLiveness.waitsForOthers")(function* (run: ActiveRun) {
      const { turnItems, runtimeRequests } = yield* projectionStore.getThreadRecords(
        run.threadId,
        ["turnItems", "runtimeRequests"],
        {
          turnItemRunIds: [run.runId],
          turnItemStatuses: ["running", "waiting"],
          runtimeRequestStatuses: ["pending"],
        },
      );
      return (
        // The run goes on past a question that is answered with a message.
        runtimeRequests.some((request) => request.responseCapability.type !== "message") ||
        turnItems.some((item) => item.status === "waiting") ||
        deriveBlockedOnThreadWait({ activeRun: { id: run.runId, status: "running" }, turnItems })
      );
    });

    const record = Effect.fn("RunLiveness.record")(function* (
      run: ActiveRun,
      liveness: OrchestrationV2RunLiveness | undefined,
    ) {
      if (run.attemptId === null) return;
      const { runs: stored } = yield* projectionStore.getThreadRecords(run.threadId, ["runs"], {
        runIds: [run.runId],
      });
      const current = stored[0];
      if (current === undefined) return;
      const { liveness: _previous, ...rest } = current;
      const written = yield* eventSink.writeIfRunCurrent({
        threadId: run.threadId,
        runId: run.runId,
        activeAttemptId: run.attemptId,
        expectedStatus: run.status,
        updateLivenessOnly: true,
        events: [
          {
            id: yield* idAllocator.allocate.event({ threadId: run.threadId }),
            type: "run.updated",
            threadId: run.threadId,
            runId: run.runId,
            providerInstanceId: current.providerInstanceId,
            occurredAt: yield* DateTime.now,
            payload: liveness === undefined ? rest : { ...rest, liveness },
          },
        ],
      });
      if (written.committed) run.recorded = liveness;
    });

    /** Brings the stored run in line; the time until it can need that again. */
    const reconcile = Effect.fn("RunLiveness.reconcile")(function* (run: ActiveRun) {
      let liveness = currentLiveness(run, yield* Clock.currentTimeMillis);
      const waits = liveness !== undefined && (yield* waitsForOthers(run));
      if (waits) {
        run.lastAtMs = yield* Clock.currentTimeMillis;
        liveness = undefined;
      }
      if (!sameLiveness(liveness, run.recorded)) yield* record(run, liveness);
      if (waits) return RUN_QUIET_BOUND_MS;
      if (liveness !== undefined) return null;
      const nowMs = yield* Clock.currentTimeMillis;
      return Math.max(
        1,
        run.started
          ? (run.retrying.size > 0 ? nowMs : run.lastAtMs) + RUN_QUIET_BOUND_MS - nowMs
          : run.beganAtMs + RUN_START_BOUND_MS - nowMs,
      );
    });

    const watch = (run: ActiveRun) =>
      quiescence.busy(reconcile(run)).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.run-liveness.failed", {
            runId: run.runId,
            cause,
          }).pipe(Effect.as(RUN_QUIET_BOUND_MS)),
        ),
        Effect.flatMap((waitMs) =>
          waitMs === null
            ? Queue.take(run.wake)
            : Queue.take(run.wake).pipe(Effect.timeoutOption(Duration.millis(waitMs))),
        ),
        Effect.forever,
      );

    const onRun = Effect.fnUntraced(function* (stored: OrchestrationV2Run) {
      const known = runs.get(stored.threadId);
      const status = activeStatus(stored.status);
      if (status === null) {
        if (known?.runId !== stored.id) return;
        if (stored.status === "waiting") {
          // It can run again, and has still started then.
          yield* FiberMap.remove(watches, stored.threadId);
          return;
        }
        runs.delete(stored.threadId);
        yield* FiberMap.remove(watches, stored.threadId);
        return;
      }
      if (known?.runId === stored.id && known.attemptId === stored.activeAttemptId) {
        known.status = status;
        known.recorded = stored.liveness;
        if (yield* FiberMap.has(watches, stored.threadId)) {
          yield* Queue.offer(known.wake, undefined);
        } else {
          known.lastAtMs = yield* Clock.currentTimeMillis;
          yield* FiberMap.run(watches, stored.threadId, watch(known));
        }
        return;
      }
      const nowMs = yield* Clock.currentTimeMillis;
      const run: ActiveRun = {
        threadId: stored.threadId,
        runId: stored.id,
        attemptId: stored.activeAttemptId,
        status,
        beganAtMs: nowMs,
        started: false,
        lastAtMs: nowMs,
        last: undefined,
        open: new Map(),
        retrying: new Set(),
        recorded: stored.liveness,
        startupPhase: undefined,
        wake: yield* Queue.sliding<void>(1),
      };
      runs.set(stored.threadId, run);
      yield* FiberMap.run(watches, stored.threadId, watch(run));
    });

    const onEvent = (event: OrchestrationV2DomainEvent): Effect.Effect<void> => {
      if (event.type === "run.created" || event.type === "run.updated") return onRun(event.payload);
      if (event.type !== "provider-turn.updated" || event.payload.status === "pending") {
        return Effect.void;
      }
      const run = runs.get(event.threadId);
      if (run === undefined || run.started || event.payload.runAttemptId !== run.attemptId) {
        return Effect.void;
      }
      run.started = true;
      return Queue.offer(run.wake, undefined).pipe(Effect.asVoid);
    };

    const afterSequence = yield* eventSink.latestSequence().pipe(Effect.orDie);
    yield* forkParked(
      eventSink.stream({ afterSequence, reactor: "lifecycle" }).pipe(
        Stream.runForEach(({ event }) => onEvent(event)),
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.run-liveness.stream-ended", { cause }),
        ),
      ),
    );
  }),
);
