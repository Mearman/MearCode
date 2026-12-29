import { ed25519 } from "@noble/curves/ed25519.js";

/** The primitives that a platform can replace with its own, such as a native module on mobile. */
export interface MeshPrimitives {
  /** Strict RFC 8032 Ed25519 verification: a non-canonical encoding does not verify. */
  ed25519Verify(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean;
}

export const nobleMeshPrimitives: MeshPrimitives = {
  // ZIP-215 would accept non-canonical encodings.
  ed25519Verify: (signature, message, publicKey) =>
    ed25519.verify(signature, message, publicKey, { zip215: false }),
};
