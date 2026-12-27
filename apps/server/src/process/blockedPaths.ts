import type { ServerBlockedPath } from "@t3tools/contracts/server";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as PlatformError from "effect/PlatformError";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

export type BlockedPath = ServerBlockedPath & { readonly path: string };
export type BlockedPathReport = Omit<BlockedPath, "since">;

export interface BlockedPaths {
  /** Lists a place until the returned function is called. Reports of one place count as one. */
  readonly report: (blocked: BlockedPathReport) => () => void;
  readonly isReported: (blocked: BlockedPathReport) => boolean;
  /** Oldest first, and the same array until something changes. */
  readonly current: () => ReadonlyArray<BlockedPath>;
  /** Calls `listener` after each change, until the returned function is called. */
  readonly listen: (listener: () => void) => () => void;
}

// Every connected client gets the list, and one dead mount can hold any number of places.
const MAX_LISTED = 20;

export const isAtOrBelow = (path: string, parent: string) =>
  path === parent || path.startsWith(`${parent}/`) || path.startsWith(`${parent}\\`);

export const makeBlockedPaths = (): BlockedPaths => {
  const clock = Clock.Clock.defaultValue();
  const reported = new Map<string, { readonly blocked: BlockedPath; count: number }>();
  const listeners = new Set<() => void>();
  let listed: ReadonlyArray<BlockedPath> = [];
  const keyOf = ({ path, operation, cause }: BlockedPathReport) =>
    `${operation}\0${cause}\0${path}`;

  const changed = () => {
    const all = [...reported.values()].map(({ blocked }) => blocked);
    // A place inside another that is blocked for the same reason has the same fix.
    listed = all
      .filter(
        (blocked, index) =>
          !all.some(
            (other, otherIndex) =>
              other.cause === blocked.cause &&
              (other.path === blocked.path
                ? otherIndex < index
                : isAtOrBelow(blocked.path, other.path)),
          ),
      )
      .slice(0, MAX_LISTED);
    for (const listener of listeners) listener();
  };

  return {
    report: (blocked) => {
      const key = keyOf(blocked);
      const known = reported.get(key);
      if (known !== undefined) known.count += 1;
      else {
        const since = DateTime.formatIso(DateTime.makeUnsafe(clock.currentTimeMillisUnsafe()));
        reported.set(key, { blocked: { ...blocked, since }, count: 1 });
        changed();
      }
      let cleared = false;
      return () => {
        const entry = reported.get(key);
        if (cleared || entry === undefined) return;
        cleared = true;
        entry.count -= 1;
        if (entry.count > 0) return;
        reported.delete(key);
        changed();
      };
    },
    isReported: (blocked) => reported.has(keyOf(blocked)),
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

/** The list as a client sees it: only one that may maintain the environment gets the paths. */
export const visibleTo = (
  canMaintain: boolean,
  blocked: ReadonlyArray<BlockedPath>,
): ReadonlyArray<ServerBlockedPath> =>
  canMaintain ? blocked : blocked.map(({ path: _path, ...rest }) => rest);

/** Why the file system refused, or undefined when `error` is not a refusal. */
export const denialCause = (
  error: PlatformError.PlatformError,
  platform: NodeJS.Platform,
): "permission" | "privacy" | undefined => {
  const cause = error.reason.cause;
  const code = Predicate.hasProperty(cause, "code") ? cause.code : undefined;
  // macOS privacy protection answers EPERM, which Effect does not tag as a permission error.
  if (code === "EPERM") return platform === "darwin" ? "privacy" : "permission";
  return code === "EACCES" || error.reason._tag === "PermissionDenied" ? "permission" : undefined;
};

const RECHECK_INTERVAL_MS = 15_000;

/** Completes when a blocked place is due to be asked again. Counts real time; tests replace it. */
export const RecheckDelay = Context.Reference<Effect.Effect<void>>(
  "t3/process/blockedPaths/RecheckDelay",
  {
    defaultValue: () =>
      Effect.callback<void>((resume) => {
        // oxlint-disable-next-line effecttsgo/global-timers -- unref'd: a command line run that met a blocked place must still end.
        const timer = setTimeout(() => resume(Effect.void), RECHECK_INTERVAL_MS);
        timer.unref();
        return Effect.sync(() => clearTimeout(timer));
      }),
  },
);

/**
 * Lists a refused place until `stillDenied` answers false. Nothing tells the server that access was
 * granted, so it asks again. Does nothing while the same refusal is already listed.
 */
export const watchDenied = Effect.fnUntraced(function* (
  denied: BlockedPathReport,
  stillDenied: Effect.Effect<boolean>,
  scope: Scope.Scope,
) {
  const blocked = yield* BlockedPaths;
  const recheckDelay = yield* RecheckDelay;
  if (blocked.isReported(denied)) return;
  yield* Effect.acquireUseRelease(
    Effect.sync(() => blocked.report(denied)),
    () =>
      recheckDelay.pipe(Effect.andThen(stillDenied), Effect.repeat({ while: (still) => still })),
    (clear) => Effect.sync(clear),
  ).pipe(Effect.forkIn(scope, { startImmediately: true }));
});
