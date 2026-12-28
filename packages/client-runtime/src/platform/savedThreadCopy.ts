import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** Enough to tell the newest run the list names, also when a newer one is not listed. */
const NOTED_RUNS = 8;

/**
 * What a store knows of a thread's saved copy without reading it. Kept beside the copy, because
 * comparing every listed thread with its copy would otherwise decode every copy.
 */
export const SavedThreadCopy = Schema.Struct({
  threadId: ThreadId,
  /** What the copy takes in the store. */
  bytes: Schema.Number,
  /** Epoch milliseconds on this device's clock. */
  savedAt: Schema.Number,
  /** The newest runs the copy holds. */
  runs: Schema.Array(Schema.Struct({ id: Schema.String, finished: Schema.Boolean })),
  /** The requests and cards in the copy that wait for the person. */
  asks: Schema.Array(Schema.String),
});
export type SavedThreadCopy = typeof SavedThreadCopy.Type;

/** The parts of a projection that a note is made from, the same decoded and as stored. */
const NotedProjection = Schema.Struct({
  runs: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      ordinal: Schema.Number,
      completedAt: Schema.Unknown,
    }),
  ),
  runtimeRequests: Schema.Array(Schema.Struct({ id: Schema.String, status: Schema.String })),
  turnItems: Schema.Array(
    Schema.Struct({ id: Schema.String, type: Schema.String, status: Schema.String }),
  ),
});
type NotedProjection = typeof NotedProjection.Type;

const decodeStoredText = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      threadId: ThreadId,
      snapshot: Schema.Struct({ projection: NotedProjection }),
    }),
  ),
);

export function describeThreadCopy(
  threadId: ThreadId,
  projection: NotedProjection,
  bytes: number,
  savedAt: number,
): SavedThreadCopy {
  return {
    threadId,
    bytes,
    savedAt,
    runs: [...projection.runs]
      .sort((left, right) => right.ordinal - left.ordinal)
      .slice(0, NOTED_RUNS)
      .map((run) => ({ id: run.id, finished: run.completedAt !== null })),
    asks: [
      ...projection.runtimeRequests.filter((request) => request.status === "pending"),
      ...projection.turnItems.filter(
        (item) =>
          (item.type === "secret_request" || item.type === "link_request") &&
          item.status === "waiting",
      ),
    ].map(({ id }) => id),
  };
}

/** Describes a copy that a version without notes saved, from its stored text. */
export function describeStoredThreadCopy(
  text: string,
  bytes: number,
  savedAt: number,
): SavedThreadCopy | undefined {
  return Option.getOrUndefined(
    Option.map(decodeStoredText(text), ({ threadId, snapshot }) =>
      describeThreadCopy(threadId, snapshot.projection, bytes, savedAt),
    ),
  );
}

export const decodeSavedThreadCopy = Schema.decodeUnknownOption(
  Schema.fromJsonString(SavedThreadCopy),
);
export const encodeSavedThreadCopy = Schema.encodeSync(Schema.fromJsonString(SavedThreadCopy));
