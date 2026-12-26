import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * When a saved copy was last in step with its server. Stored beside the copy rather than in it,
 * so a server that confirms "no changes" moves the time without rewriting the copy. The position
 * names the copy the time belongs to: a stamp for any other copy is ignored.
 */
export const SyncStamp = Schema.Struct({
  /** Epoch milliseconds on this device's clock. */
  confirmedAt: Schema.Number,
  snapshotSequence: Schema.Number,
  eventLogId: Schema.optionalKey(Schema.String),
});
export type SyncStamp = typeof SyncStamp.Type;

/** Where in the server's history a saved copy stands. */
export interface SyncPosition {
  readonly snapshotSequence: number;
  readonly eventLogId?: string | undefined;
}

/** The position alone, so that remembering it never holds the whole copy in memory. */
export function syncPosition(position: SyncPosition): SyncPosition {
  return { snapshotSequence: position.snapshotSequence, eventLogId: position.eventLogId };
}

export function makeSyncStamp(confirmedAt: number, position: SyncPosition): SyncStamp {
  return {
    confirmedAt,
    snapshotSequence: position.snapshotSequence,
    ...(position.eventLogId === undefined ? {} : { eventLogId: position.eventLogId }),
  };
}

export function syncStampMatches(stamp: SyncStamp, position: SyncPosition): boolean {
  return (
    stamp.snapshotSequence === position.snapshotSequence && stamp.eventLogId === position.eventLogId
  );
}

const SyncStampJson = Schema.fromJsonString(SyncStamp);
export const encodeSyncStamp = Schema.encodeSync(SyncStampJson);
const decodeStamp = Schema.decodeUnknownOption(SyncStampJson);

/** None for a missing or unreadable record: the copy is then shown without a time. */
export const decodeSyncStamp = (raw: unknown): Option.Option<SyncStamp> => decodeStamp(raw);

/** The time a stored stamp gives the copy at `position`, if it gives one. */
export const confirmedAtFor = <E>(
  load: Effect.Effect<Option.Option<SyncStamp>, E>,
  position: SyncPosition,
): Effect.Effect<number | undefined, E> =>
  Effect.map(load, (stamp) =>
    Option.isSome(stamp) && syncStampMatches(stamp.value, position)
      ? stamp.value.confirmedAt
      : undefined,
  );
