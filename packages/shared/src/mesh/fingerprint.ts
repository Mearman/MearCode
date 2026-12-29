import { sha256 } from "@noble/hashes/sha2.js";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Result from "effect/Result";

// Apart from identity.ts so that a client that only shows a fingerprint does not load the curves.

/** The length of an Ed25519 key, private or public. */
export const MESH_IDENTITY_KEY_BYTES = 32;
const FINGERPRINT_BYTES = 20;
const FINGERPRINT_GROUP = 4;
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** Decodes only the canonical base64url spelling, so one key or signature has one spelling. */
export function canonicalBytes(text: string, length: number): Uint8Array | undefined {
  const decoded = Base64Url.decode(text);
  if (Result.isFailure(decoded)) return undefined;
  const bytes = decoded.success;
  return bytes.length === length && Base64Url.encode(bytes) === text ? bytes : undefined;
}

function base32(bytes: Uint8Array) {
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32_ALPHABET.charAt((buffer >> bits) & 31);
    }
    buffer &= (1 << bits) - 1;
  }
  return out;
}

/**
 * The fingerprint of an identity key as a descriptor spells it, or undefined if that is no key.
 * It is the first 160 bits of SHA-256 over the raw key, as RFC 4648 base32 in groups of four
 * joined by hyphens, so it reads aloud and survives a URL unescaped.
 */
export function meshIdentityFingerprint(identityKey: string): string | undefined {
  const publicKey = canonicalBytes(identityKey, MESH_IDENTITY_KEY_BYTES);
  if (publicKey === undefined) return undefined;
  const digits = base32(sha256(publicKey).slice(0, FINGERPRINT_BYTES));
  return Array.from({ length: digits.length / FINGERPRINT_GROUP }, (_, group) =>
    digits.slice(group * FINGERPRINT_GROUP, (group + 1) * FINGERPRINT_GROUP),
  ).join("-");
}
