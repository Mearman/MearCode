import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

// Upstream's migrator skips every id at or below the highest in its ledger, so a fork entry there
// would suppress the upstream migration that later takes the id. Name fork tables `fork_*`.
export const FORK_MIGRATIONS_TABLE = "fork_migrations";

export type ForkMigration = readonly [
  id: number,
  name: string,
  migration: Effect.Effect<unknown, SqlError.SqlError, SqlClient.SqlClient>,
];

/** Recorded by builds made before the fork was rebuilt on upstream, so never to be issued again. */
export const RESERVED_FORK_MIGRATIONS = [
  [1, "ClaudeSessionSyncState"],
  [2, "ClaudeSessionSyncProgress"],
  [3, "PeerLinkMeshIdentity"],
  [4, "PeerLinkMeshAddresses"],
] as const;

// The reason a command was refused, beside its receipt. The trigger forgets it with the receipt.
const commandRefusals: ForkMigration = [
  5,
  "CommandRefusals",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      CREATE TABLE fork_command_refusals (command_id TEXT PRIMARY KEY, reason TEXT NOT NULL)
    `;
    yield* sql`
      CREATE TRIGGER fork_command_refusals_forget
      AFTER DELETE ON orchestration_command_receipts
      BEGIN
        DELETE FROM fork_command_refusals WHERE command_id = OLD.command_id;
      END
    `;
  }),
];

// Keys this environment sent to a linked one, so that a repeat is sent only over the same link.
const peerSends: ForkMigration = [
  6,
  "PeerSends",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      CREATE TABLE fork_peer_sends (
        sender TEXT NOT NULL,
        operation TEXT NOT NULL,
        environment_id TEXT NOT NULL,
        request_key TEXT NOT NULL,
        sent_hash TEXT NOT NULL,
        secret_name TEXT NOT NULL,
        made_here INTEGER NOT NULL,
        PRIMARY KEY (sender, operation, environment_id, request_key)
      )
    `;
  }),
];

// The copies a send left on the linked environment, so that a repeat names those and not new ones.
const peerSendUploads: ForkMigration = [
  7,
  "PeerSendUploads",
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`ALTER TABLE fork_peer_sends ADD COLUMN uploads TEXT`,
  ),
];

// What a stored command is decided by when it arrives late or is asked about.
const storedCommands: ForkMigration = [
  8,
  "StoredCommands",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // Who last changed a thread's modes, to what, and who last stopped it. It is not cleared
    // with the row of the thread's projection, which maintenance deletes and builds again from the events.
    yield* sql`
      CREATE TABLE fork_thread_changes (
        thread_id TEXT PRIMARY KEY,
        runtime_mode_command_id TEXT,
        runtime_mode TEXT,
        interaction_mode_command_id TEXT,
        interaction_mode TEXT,
        stop_command_id TEXT
      )
    `;
    // The permission a command needed beyond the one to operate threads, forgotten with its receipt.
    yield* sql`
      CREATE TABLE fork_command_scopes (command_id TEXT PRIMARY KEY, scope TEXT NOT NULL)
    `;
    yield* sql`
      CREATE TRIGGER fork_command_scopes_forget
      AFTER DELETE ON orchestration_command_receipts
      BEGIN
        DELETE FROM fork_command_scopes WHERE command_id = OLD.command_id;
      END
    `;
    // Every withdrawal, also of an id whose receipt belongs to a command the caller may not know of.
    // `extra_scope` is empty where none was named, and `held_scopes` lists those the caller had. They
    // do not go with the receipt, which can give way to a command the withdrawal was not about.
    yield* sql`
      CREATE TABLE fork_command_withdrawals (
        command_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        command_type TEXT NOT NULL,
        extra_scope TEXT NOT NULL,
        held_scopes TEXT NOT NULL,
        PRIMARY KEY (command_id, thread_id, command_type, extra_scope, held_scopes)
      )
    `;
    yield* sql`
      CREATE INDEX fork_command_withdrawals_thread ON fork_command_withdrawals (thread_id)
    `;
    // A deleted thread takes no command any more. The scopes stay with their receipts, or anyone who
    // knows an id could learn that it signed a provider out.
    yield* sql`
      CREATE TRIGGER fork_thread_deleted_forget
      AFTER UPDATE OF deleted_at ON orchestration_v2_projection_threads
      WHEN NEW.deleted_at IS NOT NULL
      BEGIN
        DELETE FROM fork_thread_changes WHERE thread_id = NEW.thread_id;
        DELETE FROM fork_command_withdrawals WHERE thread_id = NEW.thread_id;
      END
    `;
  }),
];

// The originals of records that were rebuilt or left out because this build could not read them.
// AUTOINCREMENT, because the note of each heal takes its identity from an id here.
const healedRecords: ForkMigration = [
  9,
  "HealedRecords",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      CREATE TABLE fork_healed_records (
        healed_id INTEGER PRIMARY KEY AUTOINCREMENT,
        thread_id TEXT NOT NULL,
        unit INTEGER NOT NULL,
        record_kind TEXT NOT NULL,
        record_id TEXT NOT NULL,
        columns_json TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        replacement_json TEXT,
        reason TEXT NOT NULL,
        restorable INTEGER NOT NULL,
        discarded INTEGER NOT NULL DEFAULT 0,
        build TEXT NOT NULL,
        tried_build TEXT NOT NULL,
        healed_at TEXT NOT NULL
      )
    `;
    yield* sql`CREATE INDEX fork_healed_records_thread_idx ON fork_healed_records(thread_id, record_kind)`;
    yield* sql`
      CREATE INDEX fork_healed_records_restorable_idx ON fork_healed_records(tried_build, thread_id)
      WHERE restorable = 1
    `;
    // Clean-up asks before each batch whether a live thread names a folder or source that it cannot read.
    // The condition has to repeat `namesUnreadablePlace` word for word, or SQLite refuses the index.
    yield* sql`
      CREATE INDEX fork_threads_unreadable_place_idx ON orchestration_v2_projection_threads(thread_id)
      WHERE deleted_at IS NULL AND CASE WHEN json_valid(payload_json) THEN
        CASE json_type(payload_json, '$.worktreePath') WHEN 'null' THEN 0
          WHEN 'text' THEN trim(json_extract(payload_json, '$.worktreePath')) = '' ELSE 1 END
        OR CASE json_type(payload_json, '$.forkedFrom') WHEN 'null' THEN 0 WHEN 'object' THEN
          CASE json_extract(payload_json, '$.forkedFrom.type')
            WHEN 'run' THEN json_type(payload_json, '$.forkedFrom.threadId') IS NOT 'text'
            WHEN 'node' THEN 0 WHEN 'provider_thread' THEN 0 ELSE 1 END
        ELSE 1 END
      ELSE 1 END
    `;
  }),
];

/** The fork's own migrations, in id order. A reference so that tests can supply their own. */
export const ForkMigrations = Context.Reference<ReadonlyArray<ForkMigration>>(
  "t3/persistence/ForkMigrations",
  {
    defaultValue: () => [
      commandRefusals,
      peerSends,
      peerSendUploads,
      storedCommands,
      healedRecords,
    ],
  },
);

/**
 * Splits `entries` against a recorded history: `reason` when the migrator would skip one of them,
 * otherwise the ones still to run.
 */
export function checkForkMigrationHistory(
  history: ReadonlyArray<{ readonly id: number; readonly name: string }>,
  entries: ReadonlyArray<ForkMigration>,
) {
  const recorded = new Map(history.map(({ id, name }) => [id, name]));
  const latest = Math.max(0, ...recorded.keys());
  const skipped = entries.filter(([id, name]) => id <= latest && recorded.get(id) !== name);
  if (skipped.length > 0) {
    return {
      reason: `This database's fork migration history would skip required schema migrations: ${skipped.map(([id, name]) => `${id}_${name}`).join(", ")}. It was probably written by a different build. Start the build that wrote it.`,
    };
  }
  return { pending: entries.filter(([id]) => id > latest) };
}

/**
 * The fork migrations this build has still to run. Reads only. Fails with a `BadState`
 * MigrationError when the recorded history would make the migrator skip one of them.
 */
export const pendingForkMigrations = Effect.fn("pendingForkMigrations")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const entries = yield* ForkMigrations;
  const tables =
    yield* sql`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ${FORK_MIGRATIONS_TABLE}`;
  if (tables.length === 0) return entries;
  const history = yield* sql<{ readonly id: number; readonly name: string }>`
    SELECT migration_id AS id, name FROM ${sql(FORK_MIGRATIONS_TABLE)}
  `;
  const result = checkForkMigrationHistory(history, entries);
  if (result.reason !== undefined) {
    return yield* new Migrator.MigrationError({ kind: "BadState", message: result.reason });
  }
  return result.pending;
});

const migrate = Migrator.make({});

/** Runs what `pendingForkMigrations` reports, after upstream's migrations. Returns what it ran. */
export const runForkMigrations = Effect.fn("runForkMigrations")(function* () {
  const pending = yield* pendingForkMigrations();
  if (pending.length === 0) return [];
  return yield* migrate({
    loader: Migrator.fromRecord(
      Object.fromEntries(pending.map(([id, name, migration]) => [`${id}_${name}`, migration])),
    ),
    table: FORK_MIGRATIONS_TABLE,
  });
});
