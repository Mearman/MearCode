// oxlint-disable-next-line effecttsgo/node-builtin-import -- Codex's state is SQLite and Effect has no read-only client for it.
import * as NodeSqlite from "node:sqlite";

/** The rows of a read-only query of another program's database. Synchronous. */
export const queryRows = (databasePath: string, query: string, limit: number) => {
  const database = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  try {
    database.exec("PRAGMA busy_timeout = 100");
    return database.prepare(query).all(limit);
  } finally {
    database.close();
  }
};
