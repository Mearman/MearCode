import { MESH_IDENTITY_KEY_BYTES } from "@t3tools/shared/mesh/fingerprint";
import { meshIdentityKeyPairFromPrivateKey } from "@t3tools/shared/mesh/identity";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";

// Another name would be another key, and so another machine to everyone who confirmed this one.
// Separate from the T3 Connect key, so losing or replacing one leaves the other.
const PRIVATE_KEY_SECRET = "machine-identity-ed25519-private-key";
const RESOURCE = "machine identity key";

export class MachineIdentity extends Context.Service<
  MachineIdentity,
  {
    /** The public key as the descriptor spells it, or undefined while it is not read. Never waits. */
    readonly publicKey: Effect.Effect<string | undefined>;
    /** Completes once the first read has ended, whether or not it found the key. */
    readonly firstRead: Effect.Effect<void>;
  }
>()("t3/environment/MachineIdentity") {}

/** The stored key's public half, or none if this environment has no key yet. */
export const read = Effect.fn("MachineIdentity.read")(function* (
  secrets: ServerSecretStore.ServerSecretStore["Service"],
) {
  const stored = yield* secrets.get(PRIVATE_KEY_SECRET);
  if (Option.isNone(stored)) return Option.none<string>();
  return yield* Effect.try({
    try: () =>
      Option.some(Base64Url.encode(meshIdentityKeyPairFromPrivateKey(stored.value).publicKey)),
    catch: (cause) => new ServerSecretStore.SecretStoreDecodeError({ resource: RESOURCE, cause }),
  });
});

const readExisting = Effect.fn("MachineIdentity.readExisting")(function* (
  secrets: ServerSecretStore.ServerSecretStore["Service"],
) {
  const key = yield* read(secrets);
  if (Option.isSome(key)) return key.value;
  return yield* new ServerSecretStore.SecretStoreConcurrentReadError({ resource: RESOURCE });
});

// Not `getOrCreateRandom`, which replaces an empty file: a damaged key is a fault to report, and
// only a file that is not there may lead to a new one.
const readOrCreate = Effect.fn("MachineIdentity.readOrCreate")(function* (
  secrets: ServerSecretStore.ServerSecretStore["Service"],
) {
  const existing = yield* read(secrets);
  if (Option.isSome(existing)) return existing.value;
  const random = yield* SecureRandom.SecureRandom;
  const created = yield* random
    .randomBytes(MESH_IDENTITY_KEY_BYTES)
    .pipe(
      Effect.mapError(
        (cause) =>
          new ServerSecretStore.SecretStoreRandomGenerationError({ resource: RESOURCE, cause }),
      ),
    );
  // Another process may have created one first, and then that one is the identity.
  yield* secrets
    .create(PRIVATE_KEY_SECRET, created)
    .pipe(Effect.catchIf(ServerSecretStore.isSecretAlreadyExistsError, () => Effect.void));
  return yield* readExisting(secrets);
});

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const firstRead = yield* Deferred.make<void>();
  let publicKey: string | undefined;

  // In the background, because everything that needs no key has to work without it.
  yield* readOrCreate(secrets).pipe(
    Effect.catch((error) =>
      Effect.logWarning(
        "The machine identity key could not be read, so this environment shows none. Restore the file or its permissions; the read is repeated.",
        { error },
      ).pipe(
        Effect.andThen(Deferred.succeed(firstRead, undefined)),
        // Only reads from here on: after a fault, a file that is not there may be a store that
        // has gone away, and a new key would be a new machine.
        Effect.andThen(
          readExisting(secrets).pipe(
            // oxlint-disable-next-line t3code/no-unbounded-retry -- one small read a minute, until the key is back or the server stops.
            Effect.retry({ schedule: Schedule.spaced("1 minute") }),
          ),
        ),
        Effect.tap(() => Effect.logInfo("The machine identity key was read again.")),
      ),
    ),
    Effect.tap((key) =>
      Effect.sync(() => {
        publicKey = key;
      }),
    ),
    Effect.ensuring(Deferred.succeed(firstRead, undefined)),
    Effect.forkScoped({ startImmediately: true }),
  );

  return MachineIdentity.of({
    publicKey: Effect.sync(() => publicKey),
    firstRead: Deferred.await(firstRead),
  });
});

export const layer = Layer.effect(MachineIdentity, make);
