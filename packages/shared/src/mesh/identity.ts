import { ed25519 } from "@noble/curves/ed25519.js";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { type MeshPrimitives, nobleMeshPrimitives } from "./crypto.ts";
import { MeshProtocolError } from "./errors.ts";
import { canonicalBytes, MESH_IDENTITY_KEY_BYTES } from "./fingerprint.ts";
import { signedMessage, uint64 } from "./signedMessage.ts";

const PUBLIC_KEY_BYTES = MESH_IDENTITY_KEY_BYTES;
const SIGNATURE_BYTES = 64;
const HANDSHAKE_HASH_BYTES = 32;

export interface MeshIdentityKeyPair {
  readonly publicKey: Uint8Array;
  readonly privateKey: Uint8Array;
}

/** The key pair for a stored identity private key, which must be 32 bytes. */
export function meshIdentityKeyPairFromPrivateKey(privateKey: Uint8Array): MeshIdentityKeyPair {
  checkLength(privateKey, PUBLIC_KEY_BYTES, "An Ed25519 private key");
  return { publicKey: ed25519.getPublicKey(privateKey), privateKey };
}

const base64UrlOf = (bytes: number) =>
  Schema.String.check(
    Schema.isPattern(new RegExp(`^[A-Za-z0-9_-]{${Math.ceil((bytes * 4) / 3)}}$`)),
  );

/** The identity key's statement that an X25519 key is the environment's Noise static key. */
const MeshStaticKeyCertificate = Schema.Struct({
  environmentId: EnvironmentId,
  staticKey: base64UrlOf(PUBLIC_KEY_BYTES),
  /** Unix seconds after which the certificate is no longer valid. */
  notAfter: Schema.Int.check(Schema.isGreaterThan(0)),
  signature: base64UrlOf(SIGNATURE_BYTES),
});
export type MeshStaticKeyCertificate = typeof MeshStaticKeyCertificate.Type;
const decodeCertificate = Schema.decodeUnknownResult(MeshStaticKeyCertificate);

/** A server initiator's proof, sent inside the channel, that it holds an identity key. */
const MeshInitiatorHello = Schema.Struct({
  environmentId: EnvironmentId,
  signature: base64UrlOf(SIGNATURE_BYTES),
});
export type MeshInitiatorHello = typeof MeshInitiatorHello.Type;
const decodeInitiatorHello = Schema.decodeUnknownResult(MeshInitiatorHello);

function certificateMessage(environmentId: EnvironmentId, staticKey: Uint8Array, notAfter: number) {
  return signedMessage("static-key-certificate", environmentId, staticKey, uint64(notAfter));
}

function checkLength(bytes: Uint8Array, length: number, what: string) {
  if (bytes.length !== length) {
    throw new MeshProtocolError({
      reason: "invalid_input",
      detail: `${what} must be ${length} bytes.`,
    });
  }
}

export function signMeshStaticKeyCertificate(input: {
  readonly identityPrivateKey: Uint8Array;
  readonly environmentId: EnvironmentId;
  readonly staticPublicKey: Uint8Array;
  readonly notAfter: number;
}): MeshStaticKeyCertificate {
  checkLength(input.staticPublicKey, PUBLIC_KEY_BYTES, "An X25519 public key");
  if (!Number.isSafeInteger(input.notAfter) || input.notAfter <= 0) {
    throw new MeshProtocolError({
      reason: "invalid_input",
      detail: "notAfter must be a positive whole number of Unix seconds.",
    });
  }
  const signature = ed25519.sign(
    certificateMessage(input.environmentId, input.staticPublicKey, input.notAfter),
    input.identityPrivateKey,
  );
  return {
    environmentId: input.environmentId,
    staticKey: Base64Url.encode(input.staticPublicKey),
    notAfter: input.notAfter,
    signature: Base64Url.encode(signature),
  };
}

export type MeshCertificateVerification =
  | { readonly ok: true; readonly staticPublicKey: Uint8Array; readonly notAfter: number }
  | {
      readonly ok: false;
      readonly reason:
        | "invalid_input"
        | "malformed"
        | "environment_mismatch"
        | "expired"
        | "invalid_signature";
    };

/**
 * Checks a certificate from the wire against the identity key pinned for the environment the
 * caller meant to reach. Only an `ok` result's static key may be used for NK. It never throws:
 * a bad pinned key or a clock reading that is not a safe integer is `invalid_input`.
 */
export function verifyMeshStaticKeyCertificate(
  certificate: unknown,
  expected: {
    readonly identityPublicKey: Uint8Array;
    readonly environmentId: EnvironmentId;
    readonly nowSeconds: number;
  },
  primitives: MeshPrimitives = nobleMeshPrimitives,
): MeshCertificateVerification {
  if (
    !Number.isSafeInteger(expected.nowSeconds) ||
    expected.identityPublicKey.length !== PUBLIC_KEY_BYTES
  ) {
    return { ok: false, reason: "invalid_input" };
  }
  const decoded = decodeCertificate(certificate);
  if (Result.isFailure(decoded)) return { ok: false, reason: "malformed" };
  const { environmentId, notAfter } = decoded.success;
  const staticPublicKey = canonicalBytes(decoded.success.staticKey, PUBLIC_KEY_BYTES);
  const signature = canonicalBytes(decoded.success.signature, SIGNATURE_BYTES);
  if (staticPublicKey === undefined || signature === undefined) {
    return { ok: false, reason: "malformed" };
  }
  // The signature first: until it verifies, nothing the certificate says is the identity's, so an
  // impostor's stale or foreign certificate is an invalid signature, never "expired".
  const valid = primitives.ed25519Verify(
    signature,
    certificateMessage(environmentId, staticPublicKey, notAfter),
    expected.identityPublicKey,
  );
  if (!valid) return { ok: false, reason: "invalid_signature" };
  if (environmentId !== expected.environmentId) {
    return { ok: false, reason: "environment_mismatch" };
  }
  if (notAfter <= expected.nowSeconds) return { ok: false, reason: "expired" };
  return { ok: true, staticPublicKey, notAfter };
}

/** Binds a server initiator's identity to one channel by signing its handshake hash. */
export function signMeshInitiatorHello(input: {
  readonly identityPrivateKey: Uint8Array;
  readonly environmentId: EnvironmentId;
  readonly handshakeHash: Uint8Array;
}): MeshInitiatorHello {
  checkLength(input.handshakeHash, HANDSHAKE_HASH_BYTES, "A handshake hash");
  const signature = ed25519.sign(
    signedMessage("initiator-hello", input.environmentId, input.handshakeHash),
    input.identityPrivateKey,
  );
  return { environmentId: input.environmentId, signature: Base64Url.encode(signature) };
}

export type MeshInitiatorHelloVerification =
  | { readonly ok: true; readonly environmentId: EnvironmentId }
  | {
      readonly ok: false;
      readonly reason: "invalid_input" | "malformed" | "unknown_environment" | "invalid_signature";
    };

/**
 * Checks an initiator hello received inside the channel whose handshake hash is given. The
 * hello names its environment, and only the key the responder pinned for it is tried. It never
 * throws: a bad handshake hash or pinned key is `invalid_input`.
 */
export function verifyMeshInitiatorHello(
  hello: unknown,
  channel: {
    readonly handshakeHash: Uint8Array;
    readonly pinnedIdentityKey: (environmentId: EnvironmentId) => Uint8Array | undefined;
  },
  primitives: MeshPrimitives = nobleMeshPrimitives,
): MeshInitiatorHelloVerification {
  if (channel.handshakeHash.length !== HANDSHAKE_HASH_BYTES) {
    return { ok: false, reason: "invalid_input" };
  }
  const decoded = decodeInitiatorHello(hello);
  if (Result.isFailure(decoded)) return { ok: false, reason: "malformed" };
  const { environmentId } = decoded.success;
  const signature = canonicalBytes(decoded.success.signature, SIGNATURE_BYTES);
  if (signature === undefined) return { ok: false, reason: "malformed" };
  const identityPublicKey = channel.pinnedIdentityKey(environmentId);
  if (identityPublicKey === undefined) return { ok: false, reason: "unknown_environment" };
  if (identityPublicKey.length !== PUBLIC_KEY_BYTES) return { ok: false, reason: "invalid_input" };
  const valid = primitives.ed25519Verify(
    signature,
    signedMessage("initiator-hello", environmentId, channel.handshakeHash),
    identityPublicKey,
  );
  return valid ? { ok: true, environmentId } : { ok: false, reason: "invalid_signature" };
}
