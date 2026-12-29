import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import { HostCallError, hostFiles, type HostFiles, isHostCallError } from "./hostFiles.ts";
import { type Lookup, LOOKUPS, type Lookups } from "./isolatedFiles.ts";
import { probeWithDeadline } from "./probeSlots.ts";

/**
 * A lookup the file system did not answer, for a caller whose fallbacks read any error as a
 * missing or empty folder. Thrown as a defect, which passes those by; the service turns it into its
 * own error.
 */
export class LookupStalled extends Schema.TaggedError<LookupStalled>()("LookupStalled", {
  path: Schema.String,
}) {
  override get message(): string {
    return `Timed out reading ${this.path}: the file system did not answer.`;
  }
}
const isLookupStalled = Schema.is(LookupStalled);

export const dieStalled = (path: string) => Effect.die(new LookupStalled({ path }));

/** Fails with `toError` of a stalled lookup that was thrown as a defect. */
export const catchStalled =
  <E2>(toError: (stalled: LookupStalled) => E2) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E | E2, R> =>
    effect.pipe(
      Effect.catchDefect((defect) =>
        isLookupStalled(defect) ? Effect.fail(toError(defect)) : Effect.die(defect),
      ),
    );

export const isStalledLookup = (error: unknown): boolean =>
  error instanceof PlatformError.PlatformError && error.reason._tag === "TimedOut";

export const failStalled = (path: string, method: string) =>
  Effect.fail(
    PlatformError.systemError({
      _tag: "TimedOut",
      module: "FileSystem",
      method,
      pathOrDescriptor: path,
      description: "The file system did not answer.",
    }),
  );

type AnyLookup = (
  path: string,
  ...rest: ReadonlyArray<unknown>
) => Effect.Effect<unknown, PlatformError.PlatformError>;

/**
 * `fileSystem` with every call that only looks bounded: one that gets no answer ends in `onStall`,
 * a `TimedOut` failure by default. Calls that change something are left alone, since one that timed
 * out would still go on after its caller had undone the rest.
 */
export const boundLookups = (
  fileSystem: FileSystem.FileSystem,
  onStall: (
    path: string,
    method: string,
  ) => Effect.Effect<never, PlatformError.PlatformError> = failStalled,
): FileSystem.FileSystem => {
  const bounded = { ...fileSystem };
  const lookup = (files: Lookups, method: Lookup) => files[method] as AnyLookup;
  for (const method of LOOKUPS) {
    const bound: AnyLookup = (path, ...rest) =>
      probeWithDeadline(
        "path",
        lookup(fileSystem, method)(path, ...rest),
        onStall(path, method),
        path,
        {
          isolated: ({ files }) => lookup(files, method)(path, ...rest),
        },
      );
    Reflect.set(bounded, method, bound);
  }
  return bounded;
};

/** Whether a `boundHostFiles` call got no answer. */
export const isStalledHostCall = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ETIMEDOUT";

/**
 * `hostFiles` with every call bounded: one that gets no answer rejects with `ETIMEDOUT`.
 * `overrides` replaces what runs in this process. Build it per operation, as it keeps the caller's
 * context.
 */
export const boundHostFiles = Effect.fnUntraced(function* (
  overrides?: Partial<Pick<HostFiles, "realpath">>,
) {
  const run = Effect.runPromiseWith(yield* Effect.context<never>());
  const bound =
    <Args extends ReadonlyArray<unknown>, A>(
      inServer: (path: string, ...args: Args) => Promise<A>,
      isolated: (host: HostFiles) => (path: string, ...args: Args) => Promise<A>,
      // A call about many entries hangs on one of them, which says nothing about the folder.
      namesPath = true,
    ) =>
    (path: string, ...args: Args): Promise<A> => {
      const attempt = (call: () => Promise<A>) =>
        Effect.tryPromise({ try: call, catch: (cause) => new HostCallError({ path, cause }) });
      return run(
        probeWithDeadline(
          "path",
          attempt(() => inServer(path, ...args)),
          Effect.failSync(
            () =>
              new HostCallError({
                path,
                cause: Object.assign(new Error(`Timed out reading ${path}.`), {
                  code: "ETIMEDOUT",
                  path,
                }),
              }),
          ),
          namesPath ? path : undefined,
          { isolated: ({ host }) => attempt(() => isolated(host)(path, ...args)) },
        ),
      ).catch((error: unknown) => {
        // Callers read Node's own error, as from the call itself.
        throw isHostCallError(error) ? error.cause : error;
      });
    };
  return {
    access: bound(hostFiles.access, (host) => host.access),
    lstat: bound(hostFiles.lstat, (host) => host.lstat),
    readdir: bound(hostFiles.readdir, (host) => host.readdir),
    readLineWindows: bound(hostFiles.readLineWindows, (host) => host.readLineWindows),
    readStart: bound(hostFiles.readStart, (host) => host.readStart),
    realpath: bound(overrides?.realpath ?? hostFiles.realpath, (host) => host.realpath),
    stat: bound(hostFiles.stat, (host) => host.stat),
    statEntries: bound(hostFiles.statEntries, (host) => host.statEntries, false),
  } satisfies HostFiles;
});
