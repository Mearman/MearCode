import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Semaphore from "effect/Semaphore";

import {
  afterCall,
  type BlockedListing,
  BlockedPaths,
  isAtOrBelow,
  type PlaceState,
  stateOfExit,
} from "./blockedPaths.ts";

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
  /** Whether waiting is pointless: overdue calls hold every slot `kind` could get, or `path`. */
  readonly blocked: (kind: ProbeKind, path?: string) => boolean;
}

const poolSize = Number(process.env.UV_THREADPOOL_SIZE ?? 4);
// One thread always stays free. Below three threads each kind still needs one slot.
const TOTAL_SLOTS = Math.max(2, poolSize - 1);
const SLOTS_PER_KIND = TOTAL_SLOTS - 1;

const noneOfEach = (): Record<ProbeKind, number> => ({ path: 0, spawn: 0, disk: 0, secret: 0 });
const total = (counts: Record<ProbeKind, number>) =>
  counts.path + counts.spawn + counts.disk + counts.secret;

export const makeProbeSlots = (): ProbeSlots => {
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
      if (total(held) >= TOTAL_SLOTS) return;
      if (held[request.kind] >= SLOTS_PER_KIND) continue;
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
    blocked: (kind, path) =>
      late[kind] >= SLOTS_PER_KIND ||
      total(late) >= TOTAL_SLOTS ||
      (path !== undefined && [...latePaths].some((entry) => isAtOrBelow(path, entry.path))),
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

/**
 * Runs `call` in a slot that it holds until it settles. The caller fails with `onStall` when the
 * call outlives the deadline, or when no slot has been released for that long while it waits.
 * It fails at once while overdue calls hold every slot it could get, or a path at or above `path`.
 */
const callInSlot = Effect.fn("probeSlots.callInSlot")(function* <A, E, R, E2>(call: {
  readonly kind: ProbeKind;
  readonly call: Effect.Effect<A, E, R>;
  readonly onStall: Effect.Effect<never, E2>;
  readonly path: string | undefined;
  /** Lists the place once the call outlives its deadline. */
  readonly listOverdue: () => BlockedListing | undefined;
  /** Runs when the call ends, even long after its caller stopped waiting. */
  readonly onEnd: (
    exit: Exit.Exit<A, E>,
    listed: BlockedListing | undefined,
  ) => Effect.Effect<void>;
}): Effect.fn.Return<A, E | E2, R> {
  const { kind, onStall, path } = call;
  const slots = yield* ProbeSlots;
  const deadline = yield* ProbeDeadline;
  if (slots.blocked(kind, path)) return yield* onStall;
  const noRoom: Effect.Effect<never, E2> = Effect.suspend(() => {
    const before = slots.releases(kind);
    return deadline.pipe(
      Effect.andThen(Effect.suspend(() => (slots.releases(kind) === before ? onStall : noRoom))),
    );
  });
  let settled = false;
  let clearSlot: (() => void) | undefined;
  let listed: BlockedListing | undefined;
  const fiber = yield* Effect.uninterruptibleMask((restore) =>
    restore(
      Effect.raceFirst(
        Effect.interruptible(acquireProbeSlot(slots, kind)),
        Effect.interruptible(noRoom),
      ),
    ).pipe(
      Effect.flatMap((release) =>
        call.call.pipe(
          Effect.onExit((exit) =>
            Effect.suspend(() => {
              settled = true;
              clearSlot?.();
              release();
              return call.onEnd(exit, listed);
            }),
          ),
          Effect.interruptible,
          Effect.forkDetach,
        ),
      ),
    ),
  );
  return yield* Effect.raceFirst(
    Effect.interruptible(Fiber.join(fiber)),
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
    /** Also lists a refusal, for a folder the server has to read. */
    readonly listsRefusals: true;
    /** Asked before each repeat; false ends the listing. */
    readonly inUse: Effect.Effect<boolean>;
  },
): Effect.fn.Return<A, E | E2, R> {
  const blockedPaths = yield* BlockedPaths;
  const platform = yield* HostProcess.Platform;
  const context = yield* Effect.context<R>();
  if (path === undefined) {
    return yield* callInSlot({
      kind,
      call,
      onStall,
      path,
      listOverdue: () => undefined,
      onEnd: () => Effect.void,
    });
  }
  const place = { path, operation: "read-folder" as const };
  const ask = call.pipe(
    Effect.exit,
    Effect.map((exit) => stateOfExit(exit, platform)),
    Effect.provide(context),
  );
  const recheck = recheckInSlot(kind, path, ask);
  return yield* callInSlot({
    kind,
    call,
    onStall,
    path,
    listOverdue: () => blockedPaths.report({ ...place, cause: "stalled" }),
    onEnd: (exit, listed) =>
      afterCall({
        place,
        state: stateOfExit(exit, platform),
        listed,
        listsRefusals: options !== undefined,
        recheck:
          options === undefined
            ? recheck
            : Effect.flatMap(options.inUse, (used) =>
                used ? recheck : Effect.succeed("usable" as const),
              ),
      }),
  });
});
