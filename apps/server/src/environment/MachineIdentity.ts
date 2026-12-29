import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import { MESH_IDENTITY_KEY_BYTES, meshIdentityFingerprint } from "@t3tools/shared/mesh/fingerprint";
import { meshIdentityKeyPairFromPrivateKey } from "@t3tools/shared/mesh/identity";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";

// Another name would be another key, and so another machine to everyone who confirmed this one.
// Separate from the T3 Connect key, so losing or replacing one leaves the other.
const PRIVATE_KEY_SECRET = "machine-identity-ed25519-private-key";
const RESOURCE = "machine identity key";

/** `pending` until the first look for the key has ended, so that nobody calls a slow read a fault. */
export type MachineIdentityState =
  | { readonly status: "pending" }
  | { readonly status: "unavailable" }
  | { readonly status: "known"; readonly publicKey: string };

const makeState = SubscriptionRef.make<MachineIdentityState>({ status: "pending" });

export class MachineIdentity extends Context.Service<
  MachineIdentity,
  {
    /** Reading it never waits for the key. */
    readonly state: SubscriptionRef.SubscriptionRef<MachineIdentityState>;
    /** Completes once the first look for the key has ended, whether or not there is one. */
    readonly settled: Effect.Effect<void>;
  }
>()("t3/environment/MachineIdentity") {}

/** A descriptor with what is known of the key, or as it was while that is pending. */
export const describeIdentity = (
  descriptor: ExecutionEnvironmentDescriptor,
  state: MachineIdentityState,
): ExecutionEnvironmentDescriptor =>
  state.status === "pending"
    ? descriptor
    : {
        ...descriptor,
        ...(state.status === "known" ? { identityKey: state.publicKey } : {}),
        capabilities: { ...descriptor.capabilities, machineIdentity: true },
      };

/** The public half as the descriptor spells it. Throws for bytes that are no private key. */
const publicKeyOf = (privateKey: Uint8Array) =>
  Base64Url.encode(meshIdentityKeyPairFromPrivateKey(privateKey).publicKey);

/** The stored key's public half, or none if this environment has no key yet. */
export const read = Effect.fn("MachineIdentity.read")(function* (
  secrets: ServerSecretStore.ServerSecretStore["Service"],
) {
  const stored = yield* secrets.get(PRIVATE_KEY_SECRET);
  if (Option.isNone(stored)) return Option.none<string>();
  return yield* Effect.try({
    try: () => Option.some(publicKeyOf(stored.value)),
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

const warn =
  (message: string) =>
  <A, R>(effect: Effect.Effect<A, ServerSecretStore.SecretStoreError, R>) =>
    effect.pipe(Effect.tapError((error) => Effect.logWarning(message, { error })));
const warnUnreadable = warn(
  "The machine identity key could not be read, so this environment shows none. Check the file's permissions, or restore the file from a backup; the read is repeated every minute. If there is no key to restore, delete a damaged file and restart the server, since only a start creates a key. This is then a new machine to whoever knew the old key.",
);

// Not `getOrCreateRandom`, which replaces an empty file: a damaged key is a fault to report, and
// only a file that is not there may lead to a new one.
const readOrCreate = Effect.fn("MachineIdentity.readOrCreate")(function* (
  secrets: ServerSecretStore.ServerSecretStore["Service"],
) {
  const existing = yield* read(secrets).pipe(warnUnreadable);
  if (Option.isSome(existing)) return existing.value;
  const random = yield* SecureRandom.SecureRandom;
  yield* random.randomBytes(MESH_IDENTITY_KEY_BYTES).pipe(
    Effect.mapError(
      (cause) =>
        new ServerSecretStore.SecretStoreRandomGenerationError({ resource: RESOURCE, cause }),
    ),
    Effect.tap((privateKey) => secrets.create(PRIVATE_KEY_SECRET, privateKey)),
    // Before the key is read back, which can fail and would leave its creation untold.
    Effect.flatMap((privateKey) =>
      Effect.logInfo("Created the machine identity key.", {
        fingerprint: meshIdentityFingerprint(publicKeyOf(privateKey)),
      }),
    ),
    // Another process may have created one first, and then that one is the identity.
    Effect.catchIf(ServerSecretStore.isSecretAlreadyExistsError, () => Effect.void),
    warn(
      "The machine identity key could not be created, so this environment shows none. Restart the server once this is fixed, since only a start creates one.",
    ),
  );
  return yield* readExisting(secrets).pipe(warnUnreadable);
});

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const settled = yield* Deferred.make<void>();
  const state = yield* makeState;

  // In the background, because everything that needs no key has to work without it.
  yield* readOrCreate(secrets).pipe(
    Effect.catch(() =>
      SubscriptionRef.set(state, { status: "unavailable" }).pipe(
        Effect.andThen(Deferred.succeed(settled, undefined)),
        // Only reads from here on: after a fault, a file that is not there may be a store that
        // has gone away, and a new key would be a new machine.
        Effect.andThen(
          readExisting(secrets).pipe(
            // oxlint-disable-next-line t3code/no-unbounded-retry -- one small read a minute, until the key is back or the server stops.
            Effect.retry({ schedule: Schedule.spaced("1 minute") }),
          ),
        ),
        Effect.tap((publicKey) =>
          Effect.logInfo("The machine identity key can be read now.", {
            fingerprint: meshIdentityFingerprint(publicKey),
          }),
        ),
      ),
    ),
    Effect.flatMap((publicKey) => SubscriptionRef.set(state, { status: "known", publicKey })),
    Effect.ensuring(Deferred.succeed(settled, undefined)),
    Effect.forkScoped({ startImmediately: true }),
  );

  return MachineIdentity.of({ state, settled: Deferred.await(settled) });
});

/** The server's own. It creates the key where there is none, so nothing but the server uses it. */
export const layer = Layer.effect(MachineIdentity, make);

/**
 * Knows of no key and looks for none, for a command that works beside the server or without it.
 * A key that such a command created would be taken up by a server that had lost its own.
 */
export const layerAbsent = Layer.effect(
  MachineIdentity,
  Effect.map(makeState, (state) => MachineIdentity.of({ state, settled: Effect.void })),
);
