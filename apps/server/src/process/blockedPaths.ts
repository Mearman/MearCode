import type { ServerBlockedPath } from "@t3tools/contracts/server";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

type Defined<K extends keyof ServerBlockedPath> = NonNullable<ServerBlockedPath[K]>;
export type BlockedCause = Defined<"cause">;
export interface BlockedPlace {
  readonly path: string;
  readonly operation: Defined<"operation">;
}
export interface BlockedPath extends BlockedPlace, ServerStart {
  readonly cause: BlockedCause;
  readonly since: string;
}
/** How this server was started, which decides what macOS has to allow. */
export type ServerStart = Pick<ServerBlockedPath, "startedBy" | "program">;

/** One reason for a place to be listed. The place goes when every reason is cleared. */
export interface BlockedListing {
  readonly update: (cause: BlockedCause) => void;
  readonly clear: () => void;
  /** False once cleared, or once the place was forgotten. */
  readonly active: () => boolean;
  /**
   * Takes on the rechecks of the place, each made by `ask`, until cleared. False while another
   * listing has them.
   */
  readonly claimRechecks: (kind: string, ask: Effect.Effect<unknown>) => boolean;
}

export interface BlockedPaths {
  readonly report: (blocked: BlockedPlace & { readonly cause: BlockedCause }) => BlockedListing;
  /** Drops what was read or started in the folders that `matches` accepts, once unused. */
  readonly forgetFolders: (matches: (path: string) => boolean) => void;
  readonly setServerStart: (start: ServerStart) => void;
  /**
   * Asks every listed place again now, and is false when not all of them had answered by `deadline`.
   * A place without an answer stays listed.
   */
  readonly askAgain: (deadline: Effect.Effect<void>) => Effect.Effect<boolean>;
  /** Oldest first, and the same array until something changes. */
  readonly current: () => ReadonlyArray<BlockedPath>;
  /** Calls `listener` after each change, until the returned function is called. */
  readonly listen: (listener: () => void) => () => void;
}

export const isAtOrBelow = (path: string, parent: string) =>
  path === parent || path.startsWith(`${parent}/`) || path.startsWith(`${parent}\\`);

export const makeBlockedPaths = (): BlockedPaths => {
  const clock = Clock.Clock.defaultValue();
  const places = new Map<
    string,
    {
      readonly place: BlockedPlace;
      readonly since: string;
      readonly causes: Map<symbol, BlockedCause>;
      /** Who asks again, by what they ask. */
      readonly rechecks: Map<
        string,
        { readonly owner: symbol; readonly ask: Effect.Effect<unknown> }
      >;
    }
  >();
  const listeners = new Set<() => void>();
  let serverStart: ServerStart = {};
  let listed: ReadonlyArray<BlockedPath> = [];

  const changed = () => {
    const all = [...places.values()].map(({ place, since, causes }): BlockedPath => {
      // A refusal is an answer, so it says more than a call that is still waiting.
      const cause = [...causes.values()].find((entry) => entry !== "stalled") ?? "stalled";
      return { ...place, cause, since, ...(cause === "privacy" ? serverStart : {}) };
    });
    // A place inside another that is blocked for the same reason has the same fix.
    listed = all.filter(
      (blocked, index) =>
        !all.some(
          (other, otherIndex) =>
            other.cause === blocked.cause &&
            (other.path === blocked.path
              ? otherIndex < index
              : isAtOrBelow(blocked.path, other.path)),
        ),
    );
    for (const listener of listeners) listener();
  };

  return {
    report: ({ path, operation, cause }) => {
      const key = `${operation}\0${path}`;
      const id = Symbol();
      let entry = places.get(key);
      if (entry === undefined) {
        const since = DateTime.formatIso(DateTime.makeUnsafe(clock.currentTimeMillisUnsafe()));
        entry = { place: { path, operation }, since, causes: new Map(), rechecks: new Map() };
        places.set(key, entry);
      }
      const { causes, rechecks } = entry;
      causes.set(id, cause);
      changed();
      return {
        update: (next) => {
          if (!causes.has(id) || causes.get(id) === next) return;
          causes.set(id, next);
          changed();
        },
        clear: () => {
          if (!causes.delete(id)) return;
          for (const [kind, { owner }] of rechecks) if (owner === id) rechecks.delete(kind);
          if (causes.size === 0) places.delete(key);
          changed();
        },
        active: () => causes.has(id),
        claimRechecks: (kind, ask) => {
          if (rechecks.has(kind)) return false;
          rechecks.set(kind, { owner: id, ask });
          return true;
        },
      };
    },
    forgetFolders: (matches) => {
      let forgot = false;
      for (const [key, { place, causes }] of places) {
        const inFolder = place.operation === "read-folder" || place.operation === "start-process";
        if (!inFolder || !matches(place.path)) continue;
        causes.clear();
        places.delete(key);
        forgot = true;
      }
      if (forgot) changed();
    },
    setServerStart: (start) => {
      serverStart = start;
      if (places.size > 0) changed();
    },
    askAgain: Effect.fnUntraced(function* (deadline) {
      // Detached: a waiter that leaves must not end a call that hangs, which keeps its slot and is
      // counted as overdue only by its own deadline.
      const asks = yield* Effect.forkDetach(
        Effect.suspend(() =>
          Effect.forEach(
            [...places.values()].flatMap(({ rechecks }) => [...rechecks.values()]),
            ({ ask }) => ask,
            { discard: true, concurrency: "unbounded" },
          ),
        ),
      );
      return yield* Effect.raceFirst(
        Effect.as(Effect.interruptible(Fiber.join(asks)), true),
        Effect.as(Effect.interruptible(deadline), false),
      );
    }),
    current: () => listed,
    listen: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
};

/** The process's list. Tests provide their own. */
export const BlockedPaths = Context.Reference<BlockedPaths>(
  "t3/process/blockedPaths/BlockedPaths",
  { defaultValue: makeBlockedPaths },
);

/** The list now, then after each change. */
export const changes = (blocked: BlockedPaths) =>
  Stream.callback<ReadonlyArray<BlockedPath>>(
    (queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const offer = () => void Queue.offerUnsafe(queue, blocked.current());
          const stop = blocked.listen(offer);
          offer();
          return stop;
        }),
        (stop) => Effect.sync(stop),
      ),
    // Each item is the whole list, so a slow reader needs only the latest.
    { bufferSize: 1, strategy: "sliding" },
  );

// Every connected client gets the list, and one dead mount can hold any number of places.
const MAX_LISTED = 20;

/**
 * The list as a client sees it. Only one that may maintain the environment gets more than that
 * something is blocked, and since when.
 */
export const visibleTo = (
  canMaintain: boolean,
  blocked: ReadonlyArray<BlockedPath>,
): ReadonlyArray<ServerBlockedPath> => {
  const [oldest] = blocked;
  if (oldest === undefined) return [];
  if (!canMaintain) return [{ since: oldest.since }];
  const omitted = blocked.slice(MAX_LISTED);
  return omitted[0] === undefined
    ? blocked
    : [...blocked.slice(0, MAX_LISTED), { since: omitted[0].since, more: omitted.length }];
};

/**
 * What an answer from the file system says about a place: the cause it is blocked for, `usable`,
 * which includes a place that does not exist, or `unknown` for an error that is not about the
 * place, such as too many open files.
 */
export type PlaceState = BlockedCause | "usable" | "unknown";

// How a mount whose device or server is gone answers, where it answers at all.
const DEVICE_GONE = new Set([
  "ECONNABORTED",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTDOWN",
  "EHOSTUNREACH",
  "EIO",
  "ENETDOWN",
  "ENETUNREACH",
  "ENODEV",
  "ENOTCONN",
  "ENXIO",
  "ESTALE",
  "ETIMEDOUT",
]);
const NOT_THERE = new Set(["ELOOP", "ENOENT", "ENOTDIR"]);

export const stateOfCode = (code: unknown, platform: NodeJS.Platform): PlaceState => {
  if (typeof code !== "string") return "unknown";
  if (NOT_THERE.has(code)) return "usable";
  if (DEVICE_GONE.has(code)) return "stalled";
  // macOS privacy protection answers EPERM, which Effect does not tag as a permission error.
  if (code === "EPERM") return platform === "darwin" ? "privacy" : "permission";
  return code === "EACCES" ? "permission" : "unknown";
};

const isPlatformError = (error: unknown): error is PlatformError.PlatformError =>
  error instanceof PlatformError.PlatformError;

/** The state that the end of a file system call shows. `error` finds the platform error in it. */
export const stateOfExit = <A, E>(exit: Exit.Exit<A, E>, platform: NodeJS.Platform): PlaceState => {
  if (Exit.isSuccess(exit)) return "usable";
  const failure = Cause.findErrorOption(exit.cause);
  if (Option.isNone(failure)) return Cause.hasInterruptsOnly(exit.cause) ? "usable" : "unknown";
  // Any other error is the caller's own check of what the file system answered.
  if (!isPlatformError(failure.value)) return "usable";
  const { reason } = failure.value;
  if (reason._tag === "NotFound") return "usable";
  const cause = reason.cause;
  const state = stateOfCode(
    Predicate.hasProperty(cause, "code") ? cause.code : undefined,
    platform,
  );
  return state === "unknown" && reason._tag === "PermissionDenied" ? "permission" : state;
};

const RECHECK_INTERVAL_MS = 15_000;

/** Completes when a blocked place is due to be asked again. Counts real time; tests replace it. */
export const RecheckDelay = Context.Reference<Effect.Effect<void>>(
  "t3/process/blockedPaths/RecheckDelay",
  {
    defaultValue: () =>
      Effect.callback<void>((resume) => {
        // oxlint-disable-next-line effecttsgo/global-timers-in-effect -- unref'd: a command line run that met a blocked place must still end.
        const timer = setTimeout(() => resume(Effect.void), RECHECK_INTERVAL_MS);
        timer.unref();
        return Effect.sync(() => clearTimeout(timer));
      }),
  },
);

/**
 * Lists a place after a call to it ended in `state`, and asks again with `recheck` until it is
 * usable or gone. Nothing else tells the server that a mount is back or that access was granted.
 *
 * `listed` is the listing the call already had, when it outlived its deadline. A refusal of a call
 * that had none is listed only with `listsRefusals`: a folder may be unreadable on purpose.
 */
export const afterCall = Effect.fnUntraced(function* (call: {
  readonly place: BlockedPlace;
  readonly state: PlaceState;
  readonly listed: BlockedListing | undefined;
  readonly listsRefusals: boolean;
  readonly recheck: Effect.Effect<PlaceState>;
}) {
  const { place, state, listed, listsRefusals, recheck } = call;
  if (state === "usable") return listed?.clear();
  const lists = state === "stalled" || (listsRefusals && state !== "unknown");
  if (listed === undefined && !lists) return;
  const blocked = yield* BlockedPaths;
  const listing =
    listed ?? blocked.report({ ...place, cause: state === "unknown" ? "stalled" : state });
  const ask = Effect.gen(function* () {
    if (!listing.active()) return false;
    const next = yield* recheck;
    if (next === "usable") {
      listing.clear();
      return false;
    }
    if (next !== "unknown") listing.update(next);
    return true;
  });
  // Whoever rechecks the place already keeps it listed.
  if (!listing.claimRechecks(listsRefusals ? "access" : "device", ask)) return listing.clear();
  if (state !== "unknown") listing.update(state);
  const delay = yield* RecheckDelay;
  yield* delay.pipe(
    Effect.andThen(ask),
    Effect.repeat({ while: (blockedStill) => blockedStill }),
    Effect.ensuring(Effect.sync(listing.clear)),
    Effect.interruptible,
    Effect.forkDetach({ startImmediately: true }),
  );
});
