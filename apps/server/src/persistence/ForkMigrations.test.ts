import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import {
  ForkMigrations,
  RESERVED_FORK_MIGRATIONS,
  runForkMigrations,
  type ForkMigration,
} from "./ForkMigrations.ts";
import { BUILD_MIGRATION_HEAD, runMigrations } from "./Migrations.ts";
import * as SqlitePersistence from "./Sqlite.ts";

const createProbe: ForkMigration = [
  1_000,
  "Probe",
  Effect.flatMap(SqlClient.SqlClient, (sql) => sql`CREATE TABLE fork_probe (id integer)`),
];

const rows = (table: "effect_sql_migrations" | "fork_migrations") =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<{ readonly migration_id: number; readonly name: string }>`
      SELECT migration_id, name FROM ${sql(table)} ORDER BY migration_id
    `;
  });

const open = <A, E>(dbPath: string, use: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  use.pipe(Effect.provide(SqlitePersistence.layerFromPath(dbPath)));

const databasePath = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return path.join(yield* fs.makeTempDirectoryScoped(), "statev2.sqlite");
});

describe("fork migrations", () => {
  it.effect("adds a fork table once, on a new database and on an existing one", () =>
    Effect.gen(function* () {
      const fresh = yield* databasePath;
      const existing = yield* databasePath;
      const upstreamOnly = yield* open(existing, rows("effect_sql_migrations"));

      const withProbe = Effect.provideService(ForkMigrations, [
        ...(yield* ForkMigrations),
        createProbe,
      ]);
      const names = [
        "CommandRefusals",
        "PeerSends",
        "PeerSendUploads",
        "StoredCommands",
        "MessageDevices",
        "LastUsedDevice",
        "Probe",
      ];

      for (const dbPath of [fresh, existing]) {
        const opened = Effect.gen(function* () {
          const ledger = yield* rows("fork_migrations");
          // A second run would fail on the table that is already there.
          assert.deepStrictEqual(yield* runForkMigrations(), []);
          // Upstream's ledger gains nothing, so an upstream build accepts and starts on it.
          assert.deepStrictEqual(yield* rows("effect_sql_migrations"), upstreamOnly);
          assert.deepStrictEqual(yield* runMigrations(), []);
          return ledger.map((row) => row.name);
        });
        assert.deepStrictEqual(yield* withProbe(open(dbPath, opened)), names);
        assert.deepStrictEqual(yield* withProbe(open(dbPath, opened)), names);
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses a history that would skip a fork migration", () =>
    Effect.gen(function* () {
      yield* runForkMigrations().pipe(Effect.provideService(ForkMigrations, [createProbe]));
      const skipped: ForkMigration = [1_000, "Other", Effect.void];
      const exit = yield* runForkMigrations().pipe(
        Effect.provideService(ForkMigrations, [skipped]),
        Effect.exit,
      );
      assert.isTrue(Exit.isFailure(exit));
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses such a history before upstream migrates", () =>
    Effect.gen(function* () {
      const dbPath = yield* databasePath;
      const client = NodeSqliteClient.layer({ filename: dbPath });
      yield* Effect.andThen(
        runMigrations({ toMigrationInclusive: BUILD_MIGRATION_HEAD - 1 }),
        runForkMigrations(),
      ).pipe(Effect.provideService(ForkMigrations, [createProbe]), Effect.provide(client));
      const before = yield* rows("effect_sql_migrations").pipe(Effect.provide(client));

      const failure = yield* open(dbPath, Effect.void).pipe(
        Effect.provideService(ForkMigrations, [[1_000, "Other", Effect.void]]),
        Effect.flip,
      );

      assert.include(failure.message, "1000_Other");
      assert.deepStrictEqual(
        yield* rows("effect_sql_migrations").pipe(Effect.provide(client)),
        before,
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("issues no number or name that an earlier build recorded", () =>
    Effect.gen(function* () {
      const reservedIds = new Set<number>(RESERVED_FORK_MIGRATIONS.map(([id]) => id));
      const reservedNames = new Set<string>(RESERVED_FORK_MIGRATIONS.map(([, name]) => name));
      for (const [id, name] of yield* ForkMigrations) {
        assert.isFalse(reservedIds.has(id) || reservedNames.has(name), `${id}_${name}`);
      }
    }),
  );
});
