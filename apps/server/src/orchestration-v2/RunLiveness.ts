import type { RunAttemptId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2RunLiveness,
  OrchestrationV2TurnItem,
  RunStartPhase,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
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

import { DelegateLaunches, type LaunchHold } from "./DelegateLaunches.ts";
import { forkParked } from "../serverActivation.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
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
/** How often a watched run is looked at again. A longer gap means the machine was asleep. */
const TICK_MS = 60_000;

/** Time that leaves out what the machine slept through, for readings of the wall clock. */
export function makeAwakeClock() {
  let last: number | undefined;
  let asleepMs = 0;
  return (nowMs: number): number => {
    // A busy machine can run a tick late, so only a missed one counts as sleep.
    if (last !== undefined && nowMs - last > 2 * TICK_MS) asleepMs += nowMs - last - TICK_MS;
    last = nowMs;
    return nowMs - asleepMs;
  };
}

/** A timer reads `atMs`, which leaves sleep out. People are shown `wallMs`. */
interface Moment {
  readonly atMs: number;
  readonly wallMs: number;
}

/** What the turn start says of a run while it prepares and starts it. */
interface StartProgress {
  readonly hold: (LaunchHold & { readonly since: Moment }) | null;
  /** It is past the folder, at the provider's session. */
  readonly opening: boolean;
}

type LastSeen = NonNullable<OrchestrationV2RunLiveness["lastSeen"]>;
type ActiveStatus = "preparing" | "starting" | "running";

interface ActiveRun {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly attemptId: RunAttemptId | null;
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  status: ActiveStatus;
  /** A start is timed from here. Time spent waiting to be taken up moves it forward. */
  began: Moment;
  /** Since when its start has waited for a worker to take it up. */
  unclaimed: Moment | undefined;
  started: boolean;
  last: Moment;
  lastSeen: LastSeen | undefined;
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
    /**
     * What the turn start is doing for a run: `hold` while it waits for a launch slot, null once it
     * has one, `opening` when it turns to the provider's session. A null patch ends it.
     */
    readonly noteStart: (
      runId: RunId,
      patch: { readonly hold?: LaunchHold | null; readonly opening?: true } | null,
    ) => Effect.Effect<void>;
    readonly starts: ReadonlyMap<RunId, StartProgress>;
    /** An announced retry stayed silent and its turn outlived the stop, so nothing else ends it. */
    readonly retryStalled: (threadId: ThreadId, itemId: TurnItemId) => Effect.Effect<void>;
    readonly now: Effect.Effect<Moment>;
  }
>()("t3/orchestration-v2/RunLiveness/RunActivity") {}

export const layerActivity = Layer.sync(RunActivity, () => {
  const runs = new Map<ThreadId, ActiveRun>();
  const starts = new Map<RunId, StartProgress>();
  const awake = makeAwakeClock();
  const now = Effect.map(Clock.currentTimeMillis, (wallMs) => ({ atMs: awake(wallMs), wallMs }));
  const progress = (run: ActiveRun, now: Moment) => {
    run.last = now;
    return run.recorded === undefined ? Effect.void : Queue.offer(run.wake, undefined);
  };
  return RunActivity.of({
    runs,
    starts,
    now,
    noteStart: Effect.fnUntraced(function* (runId, patch) {
      const run = [...runs.values()].find((candidate) => candidate.runId === runId);
      if (patch === null) {
        starts.delete(runId);
        return;
      }
      const at = yield* now;
      const known = starts.get(runId);
      const hold = patch.hold === undefined ? (known?.hold ?? null) : patch.hold;
      starts.set(runId, {
        opening: patch.opening ?? known?.opening ?? false,
        hold: hold === null ? null : { ...hold, since: known?.hold?.since ?? at },
      });
      if (run === undefined) return;
      if (run.unclaimed !== undefined) {
        const waitedMs = at.atMs - run.unclaimed.atMs;
        run.began = { atMs: run.began.atMs + waitedMs, wallMs: run.began.wallMs + waitedMs };
        run.unclaimed = undefined;
      }
      // The wait for a launch slot is not part of the start.
      if (patch.hold === null) run.began = at;
      yield* Queue.offer(run.wake, undefined);
    }),
    retryStalled: Effect.fnUntraced(function* (threadId, itemId) {
      const run = runs.get(threadId);
      if (run?.retrying.delete(itemId)) yield* Queue.offer(run.wake, undefined);
    }),
    // Runs for every provider event; a span would be per-event noise.
    note: Effect.fnUntraced(function* (event, sessionThreadIds) {
      if (runs.size === 0 || event.type === "prompt_suggestion.updated") return;
      const at = yield* now;
      if (event.type === "provider_session.updated") {
        // Adapters rewrite the session for many reasons; only its startup phase says where a turn is.
        const { startupPhase, startupPhaseThreadId } = event.providerSession;
        for (const threadId of sessionThreadIds) {
          const run = runs.get(threadId);
          if (run === undefined || (startupPhaseThreadId ?? threadId) !== threadId) continue;
          if (run.startupPhase === startupPhase) continue;
          run.startupPhase = startupPhase;
          yield* progress(run, at);
        }
        return;
      }
      const source = eventSource(event);
      const run = source.threadId === undefined ? undefined : runs.get(source.threadId);
      if (run === undefined) {
        for (const threadId of sessionThreadIds) {
          const shared = runs.get(threadId);
          if (shared !== undefined) yield* progress(shared, at);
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
      yield* progress(run, at);
    }),
  });
});

function noteItem(run: ActiveRun, item: OrchestrationV2TurnItem) {
  if (item.type === "user_message") return;
  const label = itemLabel(item);
  const seen: LastSeen = { type: item.type, ...(label === undefined ? {} : { label }) };
  run.lastSeen = seen;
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

const isoMs = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const iso = ({ wallMs }: Moment) => isoMs(wallMs);

type StartReason = Pick<OrchestrationV2RunLiveness, "state" | "phase" | "lastSeen">;

/**
 * Why a start has not reached the provider. A usage limit holds a delegate back whether or not its
 * start was tried, but not a restart that was tried and cannot stop its old turn. Only one that no
 * worker has taken up yet waits for a place; one that was tried and failed can fail for ever.
 */
export function unclaimedReason(input: {
  readonly blockers: EffectOutbox.StartBlockers;
  /** The delegate's provider or model is at its usage limit. */
  readonly limited: boolean;
}): StartReason {
  const { earlierStep, attempted, stopsOldTurn, delegated, turnsLaneFull } = input.blockers;
  if (earlierStep !== null) {
    const phase: RunStartPhase = "earlier_step";
    return { state: "not_started", phase, lastSeen: { type: earlierStep, running: true } };
  }
  if (delegated && input.limited && !(attempted && stopsOldTurn)) return { state: "usage_limit" };
  if (attempted) {
    const phase: RunStartPhase = "retrying";
    return { state: "not_started", phase };
  }
  return { state: delegated || turnsLaneFull ? "waiting_slot" : "not_started" };
}

/** Whether a start is past its bound with no progress noted: never taken up, or between tries. */
const isOverdueUnclaimed = (run: ActiveRun, start: StartProgress | undefined, now: Moment) =>
  !run.started &&
  run.status === "starting" &&
  start === undefined &&
  now.atMs - run.began.atMs >= RUN_START_BOUND_MS;

/** Why a run without a provider turn has none; undefined while its start is within its bound. */
function startLiveness(
  run: ActiveRun,
  start: StartProgress | undefined,
  unclaimed: StartReason | null,
  now: Moment,
): OrchestrationV2RunLiveness | undefined {
  const hold = start?.hold;
  if (hold?.kind === "usage_limit") {
    return { state: "usage_limit", since: iso(hold.since), resetAt: isoMs(hold.resetAtMs) };
  }
  const began = hold?.since ?? run.began;
  if (now.atMs - began.atMs < RUN_START_BOUND_MS) return undefined;
  const since = iso(began);
  if (hold) return { state: "waiting_slot", since };
  if (unclaimed !== null) return { ...unclaimed, since };
  const phase: RunStartPhase =
    run.status === "running" ? "prompt" : start?.opening ? "session" : "workspace";
  return { state: "not_started", since, phase };
}

function quietLiveness(run: ActiveRun, now: Moment): OrchestrationV2RunLiveness | undefined {
  if (run.retrying.size > 0 || now.atMs - run.last.atMs < RUN_QUIET_BOUND_MS) return undefined;
  const lastSeen = [...run.open.values()].at(-1) ?? run.lastSeen;
  return {
    state: "quiet",
    since: iso(run.last),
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
  left?.resetAt === right?.resetAt &&
  left?.lastSeen?.type === right?.lastSeen?.type &&
  left?.lastSeen?.label === right?.lastSeen?.label &&
  left?.lastSeen?.running === right?.lastSeen?.running;

/**
 * Records on an active run that it has not started or has gone quiet, and takes it back when the
 * provider reports again. It only observes: it never stops, retries or moves a run.
 */
export const layerWatch = Layer.effectDiscard(
  Effect.gen(function* () {
    const activity = yield* RunActivity;
    const { runs, starts } = activity;
    const launches = yield* DelegateLaunches;
    const outbox = yield* EffectOutbox.EffectOutboxV2;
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

    /** Only asked of a start with no progress noted; one with progress reports its own hold. */
    const whyUnclaimed = Effect.fn("RunLiveness.whyUnclaimed")(function* (run: ActiveRun) {
      const blockers = yield* outbox.startBlockers(run.threadId, run.runId);
      const quotaBlocks = blockers.delegated ? yield* launches.quotaBlocks : [];
      return unclaimedReason({
        blockers,
        limited: quotaBlocks.some(
          ([instanceId, model]) =>
            instanceId === run.instanceId && (model === null || model === run.model),
        ),
      });
    });

    /** Brings the stored run in line; the time until it is due again, null until something changes. */
    const reconcile = Effect.fn("RunLiveness.reconcile")(function* (run: ActiveRun) {
      const now = yield* activity.now;
      const start = starts.get(run.runId);
      const unclaimed = isOverdueUnclaimed(run, start, now) ? yield* whyUnclaimed(run) : null;
      let liveness = run.started
        ? quietLiveness(run, now)
        : startLiveness(run, start, unclaimed, now);
      const waits = liveness !== undefined && (yield* waitsForOthers(run));
      if (waits) {
        run.last = now;
        liveness = undefined;
      }
      if (!sameLiveness(liveness, run.recorded)) yield* record(run, liveness);
      // Such a start tells nobody when a worker takes it up or its limit changes.
      if (liveness !== undefined && (run.started || start !== undefined)) return null;
      const dueAtMs = run.started
        ? run.last.atMs + RUN_QUIET_BOUND_MS
        : (start?.hold?.since ?? run.began).atMs + RUN_START_BOUND_MS;
      return dueAtMs > now.atMs ? Math.min(TICK_MS, dueAtMs - now.atMs) : TICK_MS;
    });

    const watch = (run: ActiveRun) =>
      quiescence.busy(reconcile(run)).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.run-liveness.failed", {
            runId: run.runId,
            cause,
          }).pipe(Effect.as(TICK_MS)),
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
        if (status === "starting" && known.status !== "starting" && !starts.has(stored.id)) {
          known.unclaimed = yield* activity.now;
        }
        known.status = status;
        known.recorded = stored.liveness;
        if (yield* FiberMap.has(watches, stored.threadId)) {
          yield* Queue.offer(known.wake, undefined);
        } else {
          known.last = yield* activity.now;
          yield* FiberMap.run(watches, stored.threadId, watch(known));
        }
        return;
      }
      const now = yield* activity.now;
      const run: ActiveRun = {
        threadId: stored.threadId,
        runId: stored.id,
        attemptId: stored.activeAttemptId,
        status,
        instanceId: stored.providerInstanceId,
        model: stored.modelSelection.model,
        began: now,
        unclaimed: status === "starting" && !starts.has(stored.id) ? now : undefined,
        started: false,
        last: now,
        lastSeen: undefined,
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
