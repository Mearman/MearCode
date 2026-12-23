import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * A table that exists only in a database an import wrote. Made by the import and not by a migration,
 * because upstream numbers those.
 */
export const IMPORTED_HOME_TABLE = "home_import_marker";

/** Marks this database as a copy of another install's. */
export const markImportedHome = Effect.fn("homeImport.markImportedHome")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS home_import_marker (id INTEGER PRIMARY KEY)`;
});

/**
 * Whether this database is a copy of another install's. That install keeps running and keeps starting
 * agent sessions, and nothing here can tell which are its own, so none may be adopted or deleted.
 */
export const isImportedHome = Effect.fn("homeImport.isImportedHome")(function* (
  sql: SqlClient.SqlClient,
) {
  const marker = yield* sql`SELECT 1 FROM sqlite_master WHERE name = ${IMPORTED_HOME_TABLE}`;
  return marker.length > 0;
});
