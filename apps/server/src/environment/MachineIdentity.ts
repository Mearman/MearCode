import { MESH_IDENTITY_KEY_BYTES } from "@t3tools/shared/mesh/fingerprint";
import { meshIdentityKeyPairFromPrivateKey } from "@t3tools/shared/mesh/identity";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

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

const make = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const privateKey = yield* random.randomBytes(MESH_IDENTITY_KEY_BYTES);
  const publicKey = Base64Url.encode(meshIdentityKeyPairFromPrivateKey(privateKey).publicKey);
  return MachineIdentity.of({
    publicKey: Effect.succeed(publicKey),
    firstRead: Effect.void,
  });
});

export const layer = Layer.effect(MachineIdentity, make);
