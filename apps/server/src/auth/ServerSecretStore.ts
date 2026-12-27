import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as PlatformError from "effect/PlatformError";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import { BlockedPaths, denialCause, watchDenied } from "../process/blockedPaths.ts";
import { acquireProbeSlot, ProbeSlots } from "../process/probeSlots.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { routineSpan } from "@t3tools/shared/observability";

/**
 * Completes when a read has waited too long for a slot, or has run too long once it has one. It counts real time whatever clock a caller has,
 * since the file system it bounds does not follow one. Tests replace it.
 */
export const ReadDeadline = Context.Reference<Effect.Effect<void>>(
  "t3/auth/ServerSecretStore/ReadDeadline",
  {
    defaultValue: () =>
      Effect.sleep("10 seconds").pipe(
        Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
      ),
  },
);

const secretStoreErrorContext = {
  resource: Schema.String,
  cause: Schema.Defect(),
};

export class SecretStoreSecureError extends Schema.TaggedError<SecretStoreSecureError>()(
  "SecretStoreSecureError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to secure ${this.resource}.`;
  }
}

export class SecretStoreNameError extends Schema.TaggedError<SecretStoreNameError>()(
  "SecretStoreNameError",
  {
    resource: Schema.String,
  },
) {
  override get message(): string {
    return `Refused ${this.resource}: a secret name cannot contain a path separator.`;
  }
}

export class SecretStoreReadError extends Schema.TaggedError<SecretStoreReadError>()(
  "SecretStoreReadError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to read ${this.resource}.`;
  }
}

export class SecretStoreReadTimeoutError extends Schema.TaggedError<SecretStoreReadTimeoutError>()(
  "SecretStoreReadTimeoutError",
  {
    resource: Schema.String,
  },
) {
  override get message(): string {
    return `Timed out reading ${this.resource}: the file system did not answer.`;
  }
}

export class SecretStoreTemporaryPathError extends Schema.TaggedError<SecretStoreTemporaryPathError>()(
  "SecretStoreTemporaryPathError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to create temporary path for ${this.resource}.`;
  }
}

export class SecretStorePersistError extends Schema.TaggedError<SecretStorePersistError>()(
  "SecretStorePersistError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to persist ${this.resource}.`;
  }
}

export class SecretStoreRandomGenerationError extends Schema.TaggedError<SecretStoreRandomGenerationError>()(
  "SecretStoreRandomGenerationError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to generate random bytes for ${this.resource}.`;
  }
}

export class SecretStoreConcurrentReadError extends Schema.TaggedError<SecretStoreConcurrentReadError>()(
  "SecretStoreConcurrentReadError",
  {
    resource: Schema.String,
  },
) {
  override get message(): string {
    return `Failed to read ${this.resource} after concurrent creation.`;
  }
}

export class SecretStoreRemoveError extends Schema.TaggedError<SecretStoreRemoveError>()(
  "SecretStoreRemoveError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to remove ${this.resource}.`;
  }
}

export class SecretStoreDecodeError extends Schema.TaggedError<SecretStoreDecodeError>()(
  "SecretStoreDecodeError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to decode ${this.resource}.`;
  }
}

export class SecretStoreEncodeError extends Schema.TaggedError<SecretStoreEncodeError>()(
  "SecretStoreEncodeError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to encode ${this.resource}.`;
  }
}

export const SecretStoreError = Schema.Union([
  SecretStoreSecureError,
  SecretStoreNameError,
  SecretStoreReadError,
  SecretStoreReadTimeoutError,
  SecretStoreTemporaryPathError,
  SecretStorePersistError,
  SecretStoreRandomGenerationError,
  SecretStoreConcurrentReadError,
  SecretStoreRemoveError,
  SecretStoreDecodeError,
  SecretStoreEncodeError,
]);
export type SecretStoreError = typeof SecretStoreError.Type;
export const isSecretStoreError = Schema.is(SecretStoreError);
export const isSecretStoreReadTimeoutError = Schema.is(SecretStoreReadTimeoutError);

/**
 * Repeats a read until the file system has answered, for a caller whose fallback would be wrong
 * and who has no request to fail. Repeating does not hold another thread.
 */
export const waitOutReadTimeouts = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    // oxlint-disable-next-line t3code/no-unbounded-retry -- giving up would take the wrong fallback; the reads end when the file system answers.
    Effect.retry({ while: isSecretStoreReadTimeoutError, schedule: Schedule.spaced("1 second") }),
  );

const isPlatformError = (value: unknown): value is PlatformError.PlatformError =>
  Predicate.isTagged(value, "PlatformError");

export const isSecretAlreadyExistsError = (error: SecretStoreError): boolean =>
  "cause" in error && isPlatformError(error.cause) && error.cause.reason._tag === "AlreadyExists";

export class ServerSecretStore extends Context.Service<
  ServerSecretStore,
  {
    readonly directory?: string;
    readonly get: (name: string) => Effect.Effect<Option.Option<Uint8Array>, SecretStoreError>;
    readonly set: (name: string, value: Uint8Array) => Effect.Effect<void, SecretStoreError>;
    readonly create: (name: string, value: Uint8Array) => Effect.Effect<void, SecretStoreError>;
    readonly getOrCreateRandom: (
      name: string,
      bytes: number,
    ) => Effect.Effect<Uint8Array, SecretStoreError>;
    readonly remove: (name: string) => Effect.Effect<void, SecretStoreError>;
  }
>()("t3/auth/ServerSecretStore") {}

/** @public */
export const make = Effect.gen(function* () {
  const crypto = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverConfig = yield* ServerConfig.ServerConfig;

  yield* fileSystem.makeDirectory(serverConfig.secretsDir, { recursive: true });
  yield* fileSystem.chmod(serverConfig.secretsDir, 0o700).pipe(
    Effect.mapError(
      (cause) =>
        new SecretStoreSecureError({
          resource: `secrets directory ${serverConfig.secretsDir}`,
          cause,
        }),
    ),
  );

  // Some names carry text from outside the server; one with a separator would leave the directory.
  const resolveSecretPath = (name: string): Effect.Effect<string, SecretStoreNameError> =>
    /[/\\\0]/.test(name)
      ? Effect.fail(new SecretStoreNameError({ resource: `secret ${JSON.stringify(name)}` }))
      : Effect.succeed(path.join(serverConfig.secretsDir, `${name}.bin`));
  const emptySecretRepair = yield* Semaphore.make(1);
  const isMissingOrNonEmpty = (secret: Option.Option<Uint8Array>) =>
    Option.isNone(secret) || secret.value.byteLength > 0;

  type ReadResult = Deferred.Deferred<
    Option.Option<Uint8Array>,
    SecretStoreReadError | SecretStoreReadTimeoutError
  >;
  // One entry per name from the request for a read until that read ends, which for a blocked file
  // is long after its callers have failed. `stale` marks a read that a write has overtaken.
  const reads = new Map<string, { readonly result: ReadResult; stale: boolean }>();
  // A read stuck in open() keeps its libuv thread after every caller has given up.
  const slots = yield* ProbeSlots;
  const readDeadline = yield* ReadDeadline;
  const blockedPaths = yield* BlockedPaths;
  const platform = yield* HostProcess.Platform;
  const scope = yield* Effect.scope;

  const listIfDenied = (name: string, secretPath: string, error: PlatformError.PlatformError) => {
    const cause = denialCause(error, platform);
    return cause === undefined
      ? Effect.void
      : watchDenied(
          { path: secretPath, operation: "read-secret", cause },
          sharedRead(name, secretPath).pipe(
            Effect.as(false),
            Effect.catch((failure) =>
              Effect.succeed(
                // No answer says nothing about access, so the refusal stands.
                isSecretStoreReadTimeoutError(failure) ||
                  (isPlatformError(failure.cause) &&
                    denialCause(failure.cause, platform) !== undefined),
              ),
            ),
          ),
          scope,
        ).pipe(Effect.provideService(BlockedPaths, blockedPaths));
  };

  const readFileAt = (name: string, secretPath: string) =>
    fileSystem.readFile(secretPath).pipe(
      Effect.asSome,
      Effect.catch((cause) =>
        cause.reason._tag === "NotFound"
          ? Effect.succeedNone
          : listIfDenied(name, secretPath, cause).pipe(
              Effect.andThen(
                Effect.fail(
                  new SecretStoreReadError({
                    resource: `secret ${name}`,
                    cause,
                  }),
                ),
              ),
            ),
      ),
    );

  // Detached: no caller's interruption or deadline abandons the read, and a store used after its
  // layer's scope has closed still answers.
  const startRead = (name: string, secretPath: string) =>
    Effect.suspend(() => {
      const result: ReadResult = Deferred.makeUnsafe();
      const entry = { result, stale: false };
      reads.set(name, entry);
      const release = () => {
        if (reads.get(name) === entry) reads.delete(name);
      };
      return Effect.gen(function* () {
        const armDeadline = (onExpiry: () => void) =>
          readDeadline.pipe(
            Effect.andThen(Effect.sync(onExpiry)),
            Effect.andThen(
              Deferred.fail(
                entry.result,
                new SecretStoreReadTimeoutError({ resource: `secret ${name}` }),
              ),
            ),
            Effect.interruptible,
            Effect.forkDetach,
          );
        const queueDeadline = yield* armDeadline(() => {});
        // Time spent waiting for a slot is not the file's fault, so the read gets a deadline of
        // its own.
        const read = Effect.gen(function* () {
          yield* Fiber.interrupt(queueDeadline);
          // Nobody is left waiting for a read that expired in the queue, so it never starts.
          if (Deferred.isDoneUnsafe(entry.result)) return release();
          let settled = false;
          let clearOverdue: (() => void) | undefined;
          // Other probes stop waiting for a slot while this read is unlikely to give its one back.
          const deadline = yield* armDeadline(() => {
            if (settled) return;
            const clearSlot = slots.overdue("secret");
            const clearPath = blockedPaths.report({
              path: secretPath,
              operation: "read-secret",
              cause: "stalled",
            });
            clearOverdue = () => {
              clearSlot();
              clearPath();
            };
          });
          const exit = yield* Effect.exit(readFileAt(name, secretPath));
          settled = true;
          clearOverdue?.();
          release();
          yield* Deferred.done(entry.result, exit);
          yield* Fiber.interrupt(deadline);
        });
        yield* acquireProbeSlot(slots, "secret").pipe(
          Effect.flatMap((release) => read.pipe(Effect.ensuring(Effect.sync(release)))),
          Effect.interruptible,
          Effect.forkDetach,
        );
        return entry.result;
      });
    }).pipe(Effect.uninterruptible);

  const sharedRead = (
    name: string,
    secretPath: string,
  ): Effect.Effect<Option.Option<Uint8Array>, SecretStoreReadError | SecretStoreReadTimeoutError> =>
    Effect.suspend(() => {
      const current = reads.get(name);
      if (current === undefined) {
        return Effect.flatMap(startRead(name, secretPath), Deferred.await);
      }
      if (!current.stale) return Deferred.await(current.result);
      // Wait for the overtaken read to end rather than holding a second thread for one name.
      return Deferred.await(current.result).pipe(
        Effect.catchTags({ SecretStoreReadError: () => Effect.void }),
        Effect.andThen(sharedRead(name, secretPath)),
      );
    });

  // Also after a failed write: AlreadyExists means the file is there for the next read.
  const overtakeReads = (name: string) =>
    Effect.sync(() => {
      const current = reads.get(name);
      if (current !== undefined) current.stale = true;
    });

  const get: ServerSecretStore["Service"]["get"] = (name) =>
    resolveSecretPath(name).pipe(
      Effect.flatMap((secretPath) => sharedRead(name, secretPath)),
      Effect.map(Option.map((bytes) => Uint8Array.from(bytes))),
      Effect.withSpan("ServerSecretStore.get", { attributes: routineSpan }),
    );

  const set: ServerSecretStore["Service"]["set"] = (name, value) =>
    resolveSecretPath(name).pipe(
      Effect.flatMap((secretPath) => setAt(name, secretPath, value)),
      Effect.ensuring(overtakeReads(name)),
      Effect.withSpan("ServerSecretStore.set"),
    );

  const setAt = (name: string, secretPath: string, value: Uint8Array) =>
    crypto.uuidV4().pipe(
      Effect.mapError(
        (cause) =>
          new SecretStoreTemporaryPathError({
            resource: `secret ${name}`,
            cause,
          }),
      ),
      Effect.flatMap((uuid) => {
        const tempPath = `${secretPath}.${uuid}.tmp`;
        return Effect.gen(function* () {
          yield* fileSystem.writeFile(tempPath, value);
          yield* fileSystem.chmod(tempPath, 0o600);
          yield* fileSystem.rename(tempPath, secretPath);
          yield* fileSystem.chmod(secretPath, 0o600);
        }).pipe(
          Effect.ensuring(fileSystem.remove(tempPath, { force: true }).pipe(Effect.ignore)),
          Effect.mapError(
            (cause) =>
              new SecretStorePersistError({
                resource: `secret ${name}`,
                cause,
              }),
          ),
        );
      }),
    );

  // `link` publishes the fully written temp file under the final name, or fails with
  // AlreadyExists, so a concurrent reader never observes a partially written secret.
  const create: ServerSecretStore["Service"]["create"] = (name, value) =>
    resolveSecretPath(name).pipe(
      Effect.flatMap((secretPath) => createAt(name, secretPath, value)),
      Effect.ensuring(overtakeReads(name)),
    );

  const createAt = (name: string, secretPath: string, value: Uint8Array) =>
    crypto.uuidV4().pipe(
      Effect.mapError(
        (cause) =>
          new SecretStoreTemporaryPathError({
            resource: `secret ${name}`,
            cause,
          }),
      ),
      Effect.flatMap((uuid) => {
        const tempPath = `${secretPath}.${uuid}.tmp`;
        return Effect.gen(function* () {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const file = yield* fileSystem.open(tempPath, { flag: "wx", mode: 0o600 });
              yield* file.writeAll(value);
              yield* file.sync;
            }),
          );
          yield* fileSystem.chmod(tempPath, 0o600);
          yield* fileSystem.link(tempPath, secretPath);
        }).pipe(
          Effect.ensuring(fileSystem.remove(tempPath).pipe(Effect.ignore)),
          Effect.mapError(
            (cause) =>
              new SecretStorePersistError({
                resource: `secret ${name}`,
                cause,
              }),
          ),
        );
      }),
    );

  const getOrCreateRandom: ServerSecretStore["Service"]["getOrCreateRandom"] = (name, bytes) =>
    get(name).pipe(
      // Older builds could persist a 0-byte secret, which is never a usable key. Re-read under
      // the permit, and keep it until an interrupted removal settles, so a caller that saw the
      // empty file cannot remove a key another caller created.
      Effect.filterOrElse(isMissingOrNonEmpty, () =>
        emptySecretRepair.withPermits(1)(
          get(name).pipe(
            Effect.filterOrElse(isMissingOrNonEmpty, () =>
              remove(name).pipe(Effect.as(Option.none<Uint8Array>())),
            ),
            Effect.uninterruptible,
          ),
        ),
      ),
      Effect.flatMap(
        Option.match({
          onSome: Effect.succeed,
          onNone: () =>
            crypto.randomBytes(bytes).pipe(
              Effect.mapError(
                (cause) =>
                  new SecretStoreRandomGenerationError({
                    resource: `secret ${name}`,
                    cause,
                  }),
              ),
              Effect.flatMap((generated) =>
                create(name, generated).pipe(
                  Effect.as(Uint8Array.from(generated)),
                  Effect.catchIf(isSecretStoreError, (error) =>
                    isSecretAlreadyExistsError(error)
                      ? get(name).pipe(
                          Effect.flatMap(
                            Option.match({
                              onSome: Effect.succeed,
                              onNone: () =>
                                Effect.fail(
                                  new SecretStoreConcurrentReadError({
                                    resource: `secret ${name}`,
                                  }),
                                ),
                            }),
                          ),
                        )
                      : Effect.fail(error),
                  ),
                ),
              ),
            ),
        }),
      ),
      Effect.withSpan("ServerSecretStore.getOrCreateRandom"),
    );

  const remove: ServerSecretStore["Service"]["remove"] = (name) =>
    resolveSecretPath(name).pipe(
      Effect.flatMap((secretPath) =>
        fileSystem.remove(secretPath).pipe(
          Effect.catch((cause) =>
            cause.reason._tag === "NotFound"
              ? Effect.void
              : Effect.fail(
                  new SecretStoreRemoveError({
                    resource: `secret ${name}`,
                    cause,
                  }),
                ),
          ),
        ),
      ),
      Effect.ensuring(overtakeReads(name)),
      Effect.withSpan("ServerSecretStore.remove"),
    );

  return ServerSecretStore.of({
    directory: serverConfig.secretsDir,
    get,
    set,
    create,
    getOrCreateRandom,
    remove,
  });
});

export const layer = Layer.effect(ServerSecretStore, make);
