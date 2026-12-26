import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

/** One key a caller here sent to a linked environment, for one kind of call. */
export interface PeerSendKey {
  readonly sender: string;
  readonly operation: string;
  readonly environmentId: EnvironmentId;
  readonly clientRequestId: string;
}

export interface PeerSend extends PeerSendKey {
  /** Digest of what the caller asked for. */
  readonly sentHash: string;
  /** The link it was sent over, which is the only one that recognises the key. */
  readonly secretName: string;
  readonly madeHere: boolean;
  /** The pending uploads it copied there: their ids here, and the ids of the copies. */
  readonly uploads?: SentUploads | undefined;
}

export type SentUploads = Readonly<Record<string, string>>;

const SentUploadsJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));
const encodeUploads = Schema.encodeSync(SentUploadsJson);
const decodeUploads = Schema.decodeSync(SentUploadsJson);

/** The table of keys sent to linked environments. */
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const matching = (key: PeerSendKey) => sql`
    sender = ${key.sender} AND operation = ${key.operation}
    AND environment_id = ${key.environmentId} AND request_key = ${key.clientRequestId}
  `;

  const find = (key: PeerSendKey) =>
    sql<{ sent_hash: string; secret_name: string; made_here: number; uploads: string | null }>`
      SELECT sent_hash, secret_name, made_here, uploads FROM fork_peer_sends WHERE ${matching(key)}
    `.pipe(
      Effect.map((rows) =>
        Option.map(Option.fromNullishOr(rows[0]), (row) => ({
          sentHash: row.sent_hash,
          secretName: row.secret_name,
          madeHere: row.made_here === 1,
          uploads: row.uploads === null ? undefined : decodeUploads(row.uploads),
        })),
      ),
      Effect.orDie,
    );

  /** Stores `send` unless its key is already kept. `kept` is what the key now holds. */
  const claim = Effect.fn("PeerSends.claim")(function* (send: PeerSend) {
    const inserted = yield* sql`
        INSERT INTO fork_peer_sends (
          sender, operation, environment_id, request_key, sent_hash, secret_name, made_here, uploads
        ) VALUES (
          ${send.sender}, ${send.operation}, ${send.environmentId}, ${send.clientRequestId},
          ${send.sentHash}, ${send.secretName}, ${send.madeHere ? 1 : 0},
          ${send.uploads === undefined ? null : encodeUploads(send.uploads)}
        )
        ON CONFLICT DO NOTHING
        RETURNING 1 AS inserted
      `.pipe(Effect.orDie);
    return { fresh: inserted.length > 0, kept: yield* find(send) };
  });

  const remove = (key: PeerSendKey) =>
    sql`DELETE FROM fork_peer_sends WHERE ${matching(key)}`.pipe(Effect.asVoid, Effect.orDie);

  const keepUploads = (key: PeerSendKey, uploads: SentUploads) =>
    sql`
      UPDATE fork_peer_sends SET uploads = ${encodeUploads(uploads)} WHERE ${matching(key)}
    `.pipe(Effect.asVoid, Effect.orDie);

  return { find, claim, keepUploads, remove };
});
