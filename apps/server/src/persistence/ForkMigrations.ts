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

/** The fork's own migrations, in id order. A reference so that tests can supply their own. */
export const ForkMigrations = Context.Reference<ReadonlyArray<ForkMigration>>(
  "t3/persistence/ForkMigrations",
  { defaultValue: () => [] },
);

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
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM ${sql(FORK_MIGRATIONS_TABLE)}
  `;
  const recorded = new Map(rows.map((row) => [row.migration_id, row.name]));
  const latest = Math.max(0, ...recorded.keys());
  const skipped = entries.filter(([id, name]) => id <= latest && recorded.get(id) !== name);
  if (skipped.length > 0) {
    return yield* new Migrator.MigrationError({
      kind: "BadState",
      message: `This database's fork migration history would skip required schema migrations: ${skipped.map(([id, name]) => `${id}_${name}`).join(", ")}. It was probably written by a different build. Start the build that wrote it.`,
    });
  }
  return entries.filter(([id]) => id > latest);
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
