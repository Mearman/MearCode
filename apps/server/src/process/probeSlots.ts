import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

/**
 * A native call that can block for good (a stalled mount, a privacy prompt) keeps its libuv thread
 * until it returns, and that pool also compresses every WebSocket frame. Every such call that stays
 * in this process takes a slot here first. A "secret" read and every other "path" check are limited
 * separately, so neither can take all the slots.
 */
export type ProbeKind = "path" | "secret";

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
  /** Whether waiting is pointless: overdue calls hold every slot `kind` could get, or `path`. */
  readonly blocked: (kind: ProbeKind, path?: string) => boolean;
}

const poolSize = Number(process.env.UV_THREADPOOL_SIZE ?? 4);
// One thread always stays free. Below three threads each kind still needs one slot.
const TOTAL_SLOTS = Math.max(2, poolSize - 1);
const SLOTS_PER_KIND = TOTAL_SLOTS - 1;

const isAtOrBelow = (path: string, parent: string) =>
  path === parent || path.startsWith(`${parent}/`) || path.startsWith(`${parent}\\`);

export const makeProbeSlots = (): ProbeSlots => {
  const held: Record<ProbeKind, number> = { path: 0, secret: 0 };
  const waiting = new Set<{
    readonly kind: ProbeKind;
    readonly granted: (release: () => void) => void;
  }>();
  const releases: Record<ProbeKind, number> = { path: 0, secret: 0 };
  const late: Record<ProbeKind, number> = { path: 0, secret: 0 };
  const latePaths = new Set<{ readonly path: string }>();

  const admit = () => {
    for (const request of waiting) {
      if (held.path + held.secret >= TOTAL_SLOTS) return;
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
    blocked: (kind, path) =>
      late[kind] >= SLOTS_PER_KIND ||
      late.path + late.secret >= TOTAL_SLOTS ||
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
export const probeWithDeadline = Effect.fn("probeSlots.probeWithDeadline")(function* <A, E, R, E2>(
  kind: ProbeKind,
  call: Effect.Effect<A, E, R>,
  onStall: Effect.Effect<never, E2>,
  path?: string,
): Effect.fn.Return<A, E | E2, R> {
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
  let clearOverdue: (() => void) | undefined;
  const fiber = yield* Effect.uninterruptibleMask((restore) =>
    restore(
      Effect.raceFirst(
        Effect.interruptible(acquireProbeSlot(slots, kind)),
        Effect.interruptible(noRoom),
      ),
    ).pipe(
      Effect.flatMap((release) =>
        call.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              settled = true;
              clearOverdue?.();
              release();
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
          if (!settled) clearOverdue ??= slots.overdue(kind, path);
          return onStall;
        }),
      ),
    ),
  );
});
