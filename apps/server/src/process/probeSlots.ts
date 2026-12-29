import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { routineSpan } from "@t3tools/shared/observability";
import * as Semaphore from "effect/Semaphore";

import {
  afterCall,
  type BlockedListing,
  BlockedPaths,
  isAtOrBelow,
  type PlaceState,
  stateOfExit,
} from "./blockedPaths.ts";
import type { HelperCalls, IsolatedFiles } from "./isolatedFiles.ts";

/**
 * A native call that can block for good keeps its libuv thread, which WebSocket compression also
 * needs, so each takes a slot first. Kinds are limited apart: one kind's stall spares the others.
 */
export type ProbeKind = "path" | "spawn" | "disk" | "secret";

export interface ProbeSlots {
  /**
   * Calls `granted` once a slot is free. The caller releases it when its native call has settled,
   * however long ago it stopped waiting. Returns a cancel that is true if the request was still
   * waiting.
   */
  readonly acquire: (kind: ProbeKind, granted: (release: () => void) => void) => () => boolean;
  /** How many slots of `kind` have been released, to tell a slow queue from a stuck one. */
  readonly releases: (kind: ProbeKind) => number;
  /** Marks a call that holds a slot past its deadline, until the returned function is called. */
  readonly overdue: (kind: ProbeKind, path?: string) => () => void;
  /** Whether a call, of `kind` when given, holds a slot past its deadline. */
  readonly anyOverdue: (kind?: ProbeKind) => boolean;
  /** Held by the one recheck of a blocked place that may run at a time. */
  readonly recheck: Semaphore.Semaphore;
  /** Whether waiting is pointless: overdue calls hold every slot `kind` could get. */
  readonly blocked: (kind: ProbeKind) => boolean;
  /** Whether an overdue call holds `path` or a folder above it. */
  readonly stalledAt: (path: string) => boolean;
  /** The process that takes calls once hanging ones hold these slots, where the server has one. */
  readonly isolated: () => IsolatedFiles | undefined;
  readonly useIsolated: (isolated: IsolatedFiles | undefined) => void;
}

const poolSize = Number(process.env.UV_THREADPOOL_SIZE ?? 4);
// One thread always stays free. Below three threads each kind still needs one slot.
const TOTAL_SLOTS = Math.max(2, poolSize - 1);
const SLOTS_PER_KIND = TOTAL_SLOTS - 1;

const noneOfEach = (): Record<ProbeKind, number> => ({ path: 0, spawn: 0, disk: 0, secret: 0 });
const total = (counts: Record<ProbeKind, number>) =>
  counts.path + counts.spawn + counts.disk + counts.secret;

export const makeProbeSlots = (
  limits: { readonly total: number; readonly perKind: number } = {
    total: TOTAL_SLOTS,
    perKind: SLOTS_PER_KIND,
  },
): ProbeSlots => {
  let isolatedFiles: IsolatedFiles | undefined;
  const held = noneOfEach();
  const waiting = new Set<{
    readonly kind: ProbeKind;
    readonly granted: (release: () => void) => void;
  }>();
  const releases = noneOfEach();
  const late = noneOfEach();
  const latePaths = new Set<{ readonly path: string }>();

  const admit = () => {
    for (const request of waiting) {
      if (total(held) >= limits.total) return;
      if (held[request.kind] >= limits.perKind) continue;
      waiting.delete(request);
      held[request.kind] += 1;
      let released = false;
      request.granted(() => {
        if (released) return;
        released = true;
        held[request.kind] -= 1;
        releases[request.kind] += 1;
        admit();
      });
    }
  };

  return {
    acquire: (kind, granted) => {
      const request = { kind, granted };
      waiting.add(request);
      admit();
      return () => waiting.delete(request);
    },
    releases: (kind) => releases[kind],
    overdue: (kind, path) => {
      const entry = path === undefined ? undefined : { path };
      late[kind] += 1;
      if (entry !== undefined) latePaths.add(entry);
      return () => {
        late[kind] -= 1;
        if (entry !== undefined) latePaths.delete(entry);
      };
    },
    anyOverdue: (kind) => (kind === undefined ? total(late) : late[kind]) > 0,
    recheck: Semaphore.makeUnsafe(1),
    blocked: (kind) => late[kind] >= limits.perKind || total(late) >= limits.total,
    stalledAt: (path) => [...latePaths].some((entry) => isAtOrBelow(path, entry.path)),
    isolated: () => isolatedFiles,
    useIsolated: (isolated) => {
      isolatedFiles = isolated;
    },
  };
};

/** The process's slots. Tests provide their own, so a probe they never settle stays theirs. */
export const ProbeSlots = Context.Reference<ProbeSlots>("t3/process/probeSlots/ProbeSlots", {
  defaultValue: makeProbeSlots,
});

/** Completes when a path probe has waited too long. Counts real time; tests replace it. */
export const ProbeDeadline = Context.Reference<Effect.Effect<void>>(
  "t3/process/probeSlots/ProbeDeadline",
  {
    defaultValue: () =>
      Effect.sleep("10 seconds").pipe(
        Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
      ),
  },
);

/**
 * How long a call waits for a slot, with none released, before it goes to the helper process
 * instead. Counts real time; tests replace it.
 */
const SlotPatience = Context.Reference<Effect.Effect<void>>("t3/process/probeSlots/SlotPatience", {
  defaultValue: () =>
    Effect.sleep("1 second").pipe(Effect.provideService(Clock.Clock, Clock.Clock.defaultValue())),
});

/** Waits for a slot, giving its release. Interruption leaves the queue. */
export const acquireProbeSlot = (slots: ProbeSlots, kind: ProbeKind) =>
  Effect.callback<() => void>((resume) => {
    let held: (() => void) | undefined;
    const cancel = slots.acquire(kind, (release) => {
      held = release;
      resume(Effect.succeed(release));
    });
    return Effect.sync(() => {
      if (!cancel()) held?.();
    });
  });

// Runs `call` in a slot that it holds until it settles, failing with `onStall` past the deadline or
// when no slot can come free. With `isolated` it goes to the helper process instead of waiting,
// once a call of its kind hangs here or no slot has come free for `SlotPatience`.
const callInSlot = Effect.fn("probeSlots.callInSlot", { attributes: routineSpan })(function* <
  A,
  E,
  R,
  E2,
>(call: {
  readonly kind: ProbeKind;
  readonly call: Effect.Effect<A, E, R>;
  readonly isolated?: ((helper: HelperCalls) => Effect.Effect<A, E, R>) | undefined;
  readonly onStall: Effect.Effect<never, E2>;
  readonly path: string | undefined;
  /** Lists the place once the call outlives its deadline. */
  readonly listOverdue: () => BlockedListing | undefined;
  /**
   * Runs when the call ends, even long after its caller stopped waiting. Without an exit it ended
   * with the helper process, and nothing is known about the place.
   */
  readonly onEnd: (
    exit: Exit.Exit<unknown, E> | undefined,
    listed: BlockedListing | undefined,
  ) => Effect.Effect<void>;
}): Effect.fn.Return<A, E | E2, R> {
  const { kind, onStall, path } = call;
  const here = yield* ProbeSlots;
  const deadline = yield* ProbeDeadline;
  const patience = yield* SlotPatience;
  const helper = call.isolated === undefined ? undefined : here.isolated();
  const stalledAlready = () =>
    path !== undefined && (here.stalledAt(path) || helper?.slots.stalledAt(path) === true);
  if (stalledAlready()) return yield* onStall;

  let settled = false;
  let clearSlot: (() => void) | undefined;
  let listed: BlockedListing | undefined;
  /** Undefined when no slot was released for as long as `wait`. */
  const startIn = (
    slots: ProbeSlots,
    started: Effect.Effect<Option.Option<A>, E, R>,
    wait: Effect.Effect<void>,
  ) => {
    const noRoom: Effect.Effect<undefined> = Effect.suspend(() => {
      const before = slots.releases(kind);
      return wait.pipe(
        Effect.andThen(
          Effect.suspend(() => (slots.releases(kind) === before ? Effect.undefined : noRoom)),
        ),
      );
    });
    return Effect.uninterruptibleMask((restore) =>
      restore(
        Effect.raceFirst(
          Effect.interruptible(acquireProbeSlot(slots, kind)),
          Effect.interruptible(noRoom),
        ),
      ).pipe(
        Effect.flatMap((release) =>
          release === undefined
            ? Effect.undefined
            : started.pipe(
                Effect.onExit((exit) =>
                  Effect.suspend(() => {
                    settled = true;
                    clearSlot?.();
                    release();
                    return call.onEnd(
                      Exit.isSuccess(exit) && Option.isNone(exit.value) ? undefined : exit,
                      listed,
                    );
                  }),
                ),
                Effect.interruptible,
                Effect.forkDetach,
                Effect.map((fiber) => ({ fiber, slots })),
              ),
        ),
      ),
    );
  };

  const startHere = (wait: Effect.Effect<void>) => startIn(here, Effect.asSome(call.call), wait);

  let running: Effect.Success<ReturnType<typeof startIn>>;
  if (helper === undefined || call.isolated === undefined) {
    if (!here.blocked(kind)) running = yield* startHere(deadline);
  } else {
    if (!here.blocked(kind) && !here.anyOverdue(kind)) running = yield* startHere(patience);
    if (running === undefined) {
      if (stalledAlready()) return yield* onStall;
      // Loading the helper takes far longer than a lookup, so a slot left here goes first.
      const ready = yield* Effect.raceFirst(
        helper.ready,
        Effect.as(here.blocked(kind) ? deadline : patience, false),
      );
      const inHelper = helper.run(call.isolated);
      // Twice, as hanging calls may fill the helper while this one waits for a slot in it.
      for (let attempt = 0; ready && running === undefined && attempt < 2; attempt++) {
        if (helper.slots.blocked(kind) && !helper.replace()) break;
        running = yield* startIn(helper.slots, inHelper, deadline);
      }
      if (running === undefined && !here.blocked(kind)) running = yield* startHere(deadline);
    }
  }
  if (running === undefined) return yield* onStall;
  const { fiber, slots } = running;
  return yield* Effect.raceFirst(
    Effect.interruptible(Fiber.join(fiber)).pipe(
      // The helper went, which must not pass for an answer: callers read some errors as "missing".
      Effect.flatMap(Option.match({ onNone: () => onStall, onSome: Effect.succeed })),
    ),
    Effect.interruptible(deadline).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          if (!settled && clearSlot === undefined) {
            clearSlot = slots.overdue(kind, path);
            listed = call.listOverdue();
          }
          return onStall;
        }),
      ),
    ),
  );
});

/**
 * Runs one recheck at a time, and none while any call hangs: nobody waits for a recheck, and each
 * one that hangs keeps a slot that a healthy folder or secret needs.
 */
export const recheckAlone = (recheck: Effect.Effect<PlaceState>): Effect.Effect<PlaceState> =>
  Effect.flatMap(ProbeSlots, (slots) =>
    slots.recheck.withPermit(
      Effect.suspend(() => (slots.anyOverdue() ? Effect.succeed("unknown" as const) : recheck)),
    ),
  );

/** Asks about a blocked place again in a slot; an answer that does not come leaves it as it was. */
export const recheckInSlot = (
  kind: ProbeKind,
  path: string,
  recheck: Effect.Effect<PlaceState>,
): Effect.Effect<PlaceState> =>
  recheckAlone(
    callInSlot({
      kind,
      call: recheck,
      onStall: Effect.fail("unanswered" as const),
      path,
      listOverdue: () => undefined,
      onEnd: () => Effect.void,
    }).pipe(Effect.orElseSucceed(() => "unknown" as const)),
  );

/**
 * Runs `call` in a slot, as `callInSlot` says. With `path`, a call that outlives the deadline or
 * finds the device gone lists the folder as blocked, until a repeat of the call gets an answer.
 */
export const probeWithDeadline = Effect.fnUntraced(function* <A, E, R, E2>(
  kind: ProbeKind,
  call: Effect.Effect<A, E, R>,
  onStall: Effect.Effect<never, E2>,
  path?: string,
  options?: {
    /** The same call in the helper process, for when hanging calls hold the slots here. */
    readonly isolated?: (helper: HelperCalls) => Effect.Effect<A, E, R>;
    /**
     * Also lists a refusal, for a folder the server has to read. Asked before each repeat; false
     * ends the listing.
     */
    readonly inUse?: Effect.Effect<boolean>;
  },
): Effect.fn.Return<A, E | E2, R> {
  const blockedPaths = yield* BlockedPaths;
  const platform = yield* HostProcess.Platform;
  const context = yield* Effect.context<R>();
  const isolated = options?.isolated;
  const inUse = options?.inUse;
  if (path === undefined) {
    return yield* callInSlot({
      kind,
      call,
      isolated,
      onStall,
      path,
      listOverdue: () => undefined,
      onEnd: () => Effect.void,
    });
  }
  const place = {
    path,
    operation: kind === "spawn" ? ("start-process" as const) : ("read-folder" as const),
  };
  const ask = call.pipe(
    Effect.exit,
    Effect.map((exit) => stateOfExit(exit, platform)),
    Effect.provide(context),
  );
  const recheck = recheckInSlot(kind, path, ask);
  return yield* callInSlot({
    kind,
    call,
    isolated,
    onStall,
    path,
    listOverdue: () => blockedPaths.report({ ...place, cause: "stalled" }),
    onEnd: (exit, listed) =>
      afterCall({
        place,
        state: exit === undefined ? "unknown" : stateOfExit(exit, platform),
        listed,
        listsRefusals: inUse !== undefined,
        recheck:
          inUse === undefined
            ? recheck
            : Effect.flatMap(inUse, (used) => (used ? recheck : Effect.succeed("usable" as const))),
      }),
  });
});
