/**
 * What this build writes to the wire, read back with another release's definitions.
 *
 * The two sides run separate copies of Effect, so nothing of one side's schemas is handed to the
 * other: only JSON crosses, as it does between two machines.
 */
import * as Schema from "effect/Schema";

/** A schema together with the `Schema` module of the Effect copy that built it. */
export interface Side {
  readonly Schema: typeof Schema;
  readonly root: Schema.Top;
}

export function encode({ Schema: module, root }: Side, value: unknown): unknown {
  const codec = module.toCodecJson(root as Schema.Codec<unknown>);
  return JSON.parse(JSON.stringify(module.encodeUnknownSync(codec)(value)));
}

export interface Read {
  /** Why the other side rejects the message. */
  readonly rejected?: string;
  /** Where the two sides read a field of the message differently. */
  readonly changed: ReadonlyArray<string>;
  /** Fields that both sides' readings have. */
  readonly kept: ReadonlySet<string>;
  /**
   * Fields this side reads and the other does not. One the other side reads elsewhere was dropped;
   * one it never reads is a field it does not know.
   */
  readonly missing: ReadonlySet<string>;
}

/** The message as `side` understands it, written out again. */
function reread({ Schema: module, root }: Side, json: unknown): unknown {
  const codec = module.toCodecJson(root as Schema.Codec<unknown>);
  const decoded = module.decodeUnknownSync(codec, { errors: "all" })(json);
  return JSON.parse(JSON.stringify(module.encodeSync(codec)(decoded)));
}

/**
 * Both sides read the message, so that what a schema normalises for everyone (such as a `null`
 * read as an empty list) is not held against the other side.
 */
export function read(ours: Side, theirs: Side, json: unknown): Read {
  const expected = reread(ours, json);
  let actual: unknown;
  try {
    actual = reread(theirs, json);
  } catch (error) {
    const rejected = error instanceof Error ? error.message : String(error);
    return { rejected, changed: [], kept: new Set(), missing: new Set() };
  }
  const fields: Fields = { kept: new Set(), missing: new Set() };
  return { changed: differences(expected, actual, "$", fields), ...fields };
}

interface Fields {
  readonly kept: Set<string>;
  readonly missing: Set<string>;
}

/** The member of a union an object is, so that a field of one is not taken for another's. */
function memberOf(value: Record<string, unknown>): string {
  const tag = value["_tag"] ?? value["type"] ?? value["kind"];
  return typeof tag === "string" ? `<${tag}>` : "";
}

/**
 * Paths at which two messages disagree. A field that only one of them has is not a disagreement:
 * it is recorded in `fields` for the caller to judge.
 */
export function differences(
  written: unknown,
  reread: unknown,
  path = "$",
  fields: Fields = { kept: new Set(), missing: new Set() },
): string[] {
  if (Array.isArray(written) && Array.isArray(reread)) {
    if (written.length !== reread.length) {
      return [`${path}: ${written.length} entries were written and ${reread.length} read`];
    }
    return written.flatMap((value, index) =>
      differences(value, reread[index], `${path}[]`, fields),
    );
  }
  if (isRecord(written) && isRecord(reread)) {
    const member = `${path}${memberOf(written)}`;
    return Object.keys(written).flatMap((key) => {
      const field = `${member}.${key}`;
      if (!Object.hasOwn(reread, key)) {
        fields.missing.add(field);
        return [];
      }
      fields.kept.add(field);
      return differences(written[key], reread[key], field, fields);
    });
  }
  return Object.is(written, reread)
    ? []
    : [`${path}: ${JSON.stringify(written)} was read as ${JSON.stringify(reread)}`];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
