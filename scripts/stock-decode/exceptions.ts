/**
 * Messages that fail the check and are allowed to. A `never-sent` one is kept from the pinned
 * release's peers by what the reason names; a `known-incompatibility` does reach them, and the reason says what they lose. An
 * entry that no longer matches a failing message fails the check, so that it goes when the pin
 * moves past it.
 */
export interface Exception {
  readonly kind: "never-sent" | "known-incompatibility";
  readonly root: string;
  /** Given the value before encoding. */
  readonly matches: (value: unknown) => boolean;
  readonly reason: string;
}

const has = (key: string, expected: string) => (value: unknown) =>
  typeof value === "object" &&
  value !== null &&
  (value as Record<string, unknown>)[key] === expected;

export const EXCEPTIONS: ReadonlyArray<Exception> = [
  {
    kind: "never-sent",
    root: "config stream",
    matches: has("type", "snapshotUnchanged"),
    reason:
      "Sent only to a client that asks with `knownConfigDigest`, which clients of the pinned release do not send.",
  },
  {
    kind: "never-sent",
    root: "thread stream",
    matches: has("kind", "unknown-event"),
    reason: "What a client makes of an event it does not know; this build refuses to encode it.",
  },
  {
    kind: "known-incompatibility",
    root: "HTTP error",
    matches: has("reason", "speech_model_unmatched"),
    reason:
      "A client of the pinned release that links an unsupported speech model file gets this answer. The link fails either way, but the client shows a generic request failure instead of the reason.",
  },
];
