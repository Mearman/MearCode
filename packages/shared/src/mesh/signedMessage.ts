import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

const utf8 = new TextEncoder();

// Part of every signature, so changing one invalidates what was signed. The NUL ends each, so no
// context is the start of another.
const CONTEXTS = {
  "static-key-certificate": "mearcode-identity/v1 static-key-certificate\u0000",
  "initiator-hello": "mearcode-identity/v1 initiator-hello\u0000",
} as const;

/** What an identity key signs for. A signature for one purpose never verifies for another. */
export type SigningPurpose = keyof typeof CONTEXTS;

/**
 * The bytes a signed statement covers: its purpose, its environment, then its parts. Only the
 * last part may vary in length, since parts are joined without their lengths.
 */
export function signedMessage(
  purpose: SigningPurpose,
  environmentId: EnvironmentId,
  ...parts: ReadonlyArray<Uint8Array>
) {
  const head = utf8.encode(CONTEXTS[purpose]);
  const id = utf8.encode(environmentId);
  const out = new Uint8Array(
    head.length + 4 + id.length + parts.reduce((total, part) => total + part.length, 0),
  );
  out.set(head);
  new DataView(out.buffer).setUint32(head.length, id.length);
  let offset = head.length + 4;
  for (const part of [id, ...parts]) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function uint64(value: number) {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(value));
  return out;
}
