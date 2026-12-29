import * as Schema from "effect/Schema";

/** A local call that the identity code refused, such as a key of the wrong length. */
export class MeshProtocolError extends Schema.TaggedError<MeshProtocolError>()(
  "MeshProtocolError",
  {
    reason: Schema.Literals(["invalid_input"]),
    /** Never holds key bytes: it reaches logs. */
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `${this.detail} (${this.reason})`;
  }
}
