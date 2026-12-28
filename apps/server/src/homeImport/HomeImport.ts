/**
 * Copies another product's home into this one, for reading. The original may be open and in use: it
 * is only ever read, and nothing the copy holds can act on what the original owns. See
 * `detachImportedDatabase.ts` for what that takes.
 */
import { CLIENT_SETTINGS_FILE_NAME } from "@t3tools/shared/clientSettingsFile";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { UPSTREAM_PRODUCT_NAME } from "@t3tools/shared/productName";
import { fromJsonStringPretty, fromLenientJson } from "@t3tools/shared/schemaJson";
import { pathWithin } from "@t3tools/shared/upstreamHome";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { resolveAttachmentPathById } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { expandHomePath } from "../os-jank.ts";
import { snapshotDatabase } from "../persistence/initializeV2Database.ts";
import { runForkMigrations } from "../persistence/ForkMigrations.ts";
import { checkDatabaseFile, runMigrations } from "../persistence/Migrations.ts";
import { holdServerOwnershipLock } from "../serverOwnership.ts";
import { isProcessAlive, readPersistedServerRuntimeState } from "../serverRuntimeState.ts";
import { checkSettingsFile } from "../serverSettings.ts";
import { parseKeepingNumbers } from "../settingsFileJson.ts";
import { detachImportedDatabase, type DetachedDatabaseReport } from "./detachImportedDatabase.ts";
import {
  NEUTRAL_SETTINGS,
  rewriteImportedSettings,
  withoutHomeReferences,
} from "./importedSettings.ts";
import { makeSourcePaths } from "./sourcePaths.ts";

/** The import was refused, or failed and was undone. `reason` says what to do about it. */
export class HomeImportError extends Schema.TaggedError<HomeImportError>()("HomeImportError", {
  reason: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.reason;
  }
}

const isHomeImportError = Schema.is(HomeImportError);

/** Credentials for services the user signs in to by hand. Every other secret names this server. */
const CARRIED_SECRET =
  /^(?:provider-env-.+|source-control-.+|mcp-env-.+|mcp-project-.+|issue-tracker-.+-token)\.bin$/;

const SNAPSHOT_ATTEMPTS = 3;

export interface HomeImportReport extends DetachedDatabaseReport {
  readonly sourceHome: string;
  readonly destinationHome: string;
  readonly attachments: number;
  readonly missingAttachments: number;
  readonly themes: number;
  readonly secrets: number;
  readonly otherSecrets: number;
  readonly droppedSettings: ReadonlyArray<string>;
  /** Settings the server skips until they are corrected. The copy holds them as they were. */
  readonly invalidSettings: ReadonlyArray<string>;
  /** Files that could not be read, which the import leaves out. */
  readonly skippedFiles: ReadonlyArray<string>;
}

const JsonRecord = Schema.Record(Schema.String, Schema.Unknown);
const decodeJsonFile = Schema.decodeUnknownEffect(fromLenientJson(JsonRecord));
const decodeJsonRecord = Schema.decodeUnknownEffect(JsonRecord);
const encodeJsonFile = Schema.encodeEffect(fromJsonStringPretty(JsonRecord));

/**
 * Snapshots the database without leaving a trace beside it. A plain read-only connection creates
 * the `-wal` and `-shm` files when they are missing and marks the `-shm` when they are not, so an
 * idle database is opened as immutable and one in use with its shared memory read-only.
 */
const snapshotSource = Effect.fn("HomeImport.snapshotSource")(function* (input: {
  readonly databasePath: string;
  readonly snapshotPath: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const uri = yield* path.toFileUrl(input.databasePath);
  const walSize = fs.stat(`${input.databasePath}-wal`).pipe(
    Effect.map(({ size }) => size),
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(0n)),
  );
  const version = Effect.gen(function* () {
    const { mtime, size } = yield* fs.stat(input.databasePath);
    return `${size}:${Option.getOrUndefined(mtime)?.getTime()}:${(yield* walSize) > 0n}`;
  });
  for (let attempt = 1; attempt <= SNAPSHOT_ATTEMPTS; attempt += 1) {
    const inUse = (yield* walSize) > 0n;
    const before = yield* version;
    yield* snapshotDatabase({
      sourcePath: `${uri.href}?${inUse ? "mode=ro&readonly_shm=1" : "immutable=1"}`,
      snapshotPath: input.snapshotPath,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new HomeImportError({
            reason: `Could not read ${input.databasePath}. Start ${UPSTREAM_PRODUCT_NAME} and quit it once so that it finishes its last write, then try again.`,
            cause,
          }),
      ),
    );
    // An immutable read ignores writers, so it only counts when there was none.
    if (inUse || before === (yield* version)) return;
    yield* fs.remove(input.snapshotPath, { force: true });
  }
  return yield* new HomeImportError({
    reason: `${input.databasePath} kept changing while it was read. Try again once ${UPSTREAM_PRODUCT_NAME} is idle, or quit it first.`,
  });
});

/** V1 threads that only a server of the source's own version can bring over. */
const countUnimportedThreads = Effect.fn("HomeImport.countUnimportedThreads")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = new Set(
    (yield* sql<{ name: string }>`SELECT name FROM sqlite_master WHERE type = 'table'`).map(
      ({ name }) => name,
    ),
  );
  if (!tables.has("projection_threads")) return 0;
  const [row] = tables.has("orchestration_v2_projection_threads")
    ? yield* sql<{ n: number }>`
        SELECT COUNT(*) AS n FROM projection_threads AS thread
        WHERE NOT EXISTS (
          SELECT 1 FROM orchestration_events AS event
          WHERE event.application_event_version = 2 AND event.aggregate_kind = 'thread'
            AND event.stream_id = thread.thread_id AND event.event_type = 'thread.created')`
    : yield* sql<{ n: number }>`SELECT COUNT(*) AS n FROM projection_threads`;
  return Number(row?.n ?? 0);
});

/** Copies the files under `from` as new files, following no links. Returns how many. */
const copyFiles: (
  from: string,
  to: string,
  skipped: Array<string>,
  accept?: (name: string) => boolean,
) => Effect.Effect<number, never, FileSystem.FileSystem | Path.Path> = Effect.fn(
  "HomeImport.copyFiles",
)(function* (from, to, skipped, accept = () => true) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fs.exists(from).pipe(Effect.orElseSucceed(() => false)))) return 0;
  return yield* Effect.gen(function* () {
    yield* fs.makeDirectory(to, { recursive: true, mode: 0o700 });
    let copied = 0;
    for (const { name, type } of yield* fs.readDirectoryEntries(from)) {
      const source = path.join(from, name);
      if (type === "Directory") {
        copied += yield* copyFiles(source, path.join(to, name), skipped, accept);
      } else if (type === "File" && accept(name)) {
        // The original can delete a file while this runs.
        copied += yield* fs.copyFile(source, path.join(to, name)).pipe(
          Effect.as(1),
          Effect.catch(() =>
            Effect.sync(() => {
              skipped.push(source);
              return 0;
            }),
          ),
        );
      } else if (type !== "File") {
        skipped.push(source);
      }
    }
    return copied;
  }).pipe(
    Effect.catch(() =>
      Effect.sync(() => {
        skipped.push(from);
        return 0;
      }),
    ),
  );
});

const readJsonRecord = Effect.fn("HomeImport.readJsonRecord")(function* (
  file: string,
  skipped: Array<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(file).pipe(
    Effect.tap(decodeJsonFile),
    Effect.flatMap((text) => decodeJsonRecord(parseKeepingNumbers(text))),
    Effect.catch((error) =>
      Effect.sync(() => {
        if (error._tag !== "PlatformError" || error.reason._tag !== "NotFound") skipped.push(file);
        return undefined;
      }),
    ),
  );
});

const stringsIn = (value: unknown): ReadonlyArray<string> =>
  (Array.isArray(value) ? value : [value]).filter(
    (entry): entry is string => typeof entry === "string" && entry.trim().length > 0,
  );

/**
 * Imports `sourceHome` into `destinationHome`, both base folders holding a `userdata` folder.
 *
 * Refuses when either contains the other, when a server owns the destination or it holds anything
 * the import would write, and when this build cannot read the source's whole history. The database
 * goes in place last, so a failed import leaves nothing a server would open.
 */
export const importHome = Effect.fn("HomeImport.importHome")(
  function* (input: { readonly sourceHome: string; readonly destinationHome: string }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const homeDirectory = yield* HostProcess.HomeDirectory;
    const { destinationHome } = input;
    const refuse = (reason: string) => new HomeImportError({ reason });

    const source = yield* ServerConfig.deriveServerPaths(input.sourceHome, undefined);
    const destination = yield* ServerConfig.deriveServerPaths(destinationHome, undefined);
    if (!(yield* fs.exists(source.dbPath))) {
      return yield* (yield* fs.exists(path.join(source.stateDir, "state.sqlite")))
        ? refuse(
            `${input.sourceHome} was last used by a version of ${UPSTREAM_PRODUCT_NAME} from before its current database. Update ${UPSTREAM_PRODUCT_NAME} and start it once, then try again.`,
          )
        : refuse(
            `There is no ${UPSTREAM_PRODUCT_NAME} data in ${input.sourceHome}. Name its data folder with --from.`,
          );
    }
    const sourceHome = yield* fs.realPath(input.sourceHome);

    const attachments = path.basename(destination.attachmentsDir);
    const themes = path.basename(destination.environmentThemesDir);
    const secrets = path.basename(destination.secretsDir);
    const folders = [attachments, themes, secrets];
    // A folder inside the destination can be a link that leads back into the source.
    for (const target of [
      destinationHome,
      destination.stateDir,
      ...folders.map((folder) => path.join(destination.stateDir, folder)),
    ]) {
      if (
        pathWithin(target, sourceHome) !== undefined ||
        pathWithin(sourceHome, target) !== undefined
      ) {
        return yield* refuse(
          `${target} and ${sourceHome} overlap, so the copy would change the original. Choose another folder with --base-dir.`,
        );
      }
    }

    yield* fs.makeDirectory(destination.stateDir, { recursive: true, mode: 0o700 });
    yield* holdServerOwnershipLock(destination.serverRuntimeStatePath);
    const runtime = yield* readPersistedServerRuntimeState(destination.serverRuntimeStatePath).pipe(
      Effect.orElseSucceed(() => Option.none()),
    );
    // Servers from before the ownership lock only record that they run.
    if (Option.isSome(runtime) && isProcessAlive(runtime.value.pid)) {
      return yield* refuse(
        `A server (pid ${runtime.value.pid}) is using ${destinationHome}. Stop it, then try again.`,
      );
    }
    const files = {
      settings: path.basename(destination.settingsPath),
      keybindings: path.basename(destination.keybindingsConfigPath),
      clientSettings: CLIENT_SETTINGS_FILE_NAME,
    };
    const occupied: Array<string> = [];
    const isLink = (file: string) => fs.readLink(file).pipe(Effect.isSuccess);
    for (const name of [
      path.basename(destination.dbPath),
      `${path.basename(destination.dbPath)}-wal`,
      "state.sqlite",
      ...Object.values(files),
    ]) {
      const file = path.join(destination.stateDir, name);
      if ((yield* fs.exists(file)) || (yield* isLink(file))) occupied.push(name);
    }
    for (const folder of folders) {
      const entries = yield* fs
        .readDirectory(path.join(destination.stateDir, folder))
        .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed([])));
      if (entries.some((entry) => folder !== secrets || CARRIED_SECRET.test(entry))) {
        occupied.push(folder);
      }
    }
    if (occupied.length > 0) {
      return yield* refuse(
        `${destination.stateDir} already holds data (${occupied.join(", ")}), and an import never merges or replaces it. Move that folder away, or import into another one with --base-dir.`,
      );
    }

    const staging = yield* fs.makeTempDirectoryScoped({
      directory: destination.stateDir,
      prefix: ".home-import-",
    });
    const staged = (name: string) => path.join(staging, name);
    const skippedFiles: Array<string> = [];

    const snapshotPath = staged("snapshot.sqlite");
    yield* snapshotSource({ databasePath: yield* fs.realPath(source.dbPath), snapshotPath });
    // The source is never checked directly, since any other connection could write beside it.
    yield* checkDatabaseFile(snapshotPath);

    const sourceSettings = yield* readJsonRecord(source.settingsPath, skippedFiles);
    const worktreeDirectories = yield* Effect.forEach(
      [
        ...stringsIn(sourceSettings?.worktreesDirectory),
        ...stringsIn(sourceSettings?.previousWorktreesDirectories),
      ],
      expandHomePath,
    );
    const sourcePaths = makeSourcePaths({
      path,
      sourceHomes: [sourceHome, path.resolve(input.sourceHome)],
      destinationHome,
      homeDirectory,
      worktreeDirectories,
    });

    const databaseName = path.basename(destination.dbPath);
    const { report, attachmentIds } = yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      const unimported = yield* countUnimportedThreads();
      if (unimported > 0) {
        return yield* refuse(
          `${input.sourceHome} holds ${unimported} older threads that ${UPSTREAM_PRODUCT_NAME} has not converted yet. Update ${UPSTREAM_PRODUCT_NAME} and start it once, then try again.`,
        );
      }
      yield* runMigrations();
      yield* runForkMigrations();
      const report = yield* detachImportedDatabase(sourcePaths);
      const attachmentIds = yield* sql<{ id: string }>`
        SELECT DISTINCT json_extract(attachment.value, '$.id') AS id
        FROM orchestration_v2_projection_messages AS message,
          json_each(message.payload_json, '$.attachments') AS attachment
        WHERE json_valid(message.payload_json)
          AND json_extract(attachment.value, '$.id') IS NOT NULL`;
      // Rows deleted above, tokens among them, stay readable in the file's free pages.
      yield* sql`VACUUM INTO ${staged(databaseName)}`;
      return { report, attachmentIds };
    }).pipe(
      // Fresh, so that a caller's own store over another database is never reused for the copy.
      Effect.provide(
        Layer.fresh(ProjectionStore.layer).pipe(
          Layer.provideMerge(NodeSqliteClient.layer({ filename: snapshotPath })),
        ),
      ),
    );
    // VACUUM INTO loses WAL mode, which a server's reader connections need.
    yield* Effect.flatMap(SqlClient.SqlClient, (sql) => sql`PRAGMA journal_mode = WAL`).pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: staged(databaseName) })),
    );
    yield* fs.chmod(staged(databaseName), 0o600);

    // Attachments come after the snapshot, so every message in it already has its files.
    const copiedAttachments = yield* copyFiles(
      source.attachmentsDir,
      staged(attachments),
      skippedFiles,
      (name) => !name.startsWith("pending-") && !name.endsWith(".part"),
    );
    const copiedThemes = yield* copyFiles(
      source.environmentThemesDir,
      staged(themes),
      skippedFiles,
    );
    const copiedSecrets = yield* copyFiles(
      source.secretsDir,
      staged(secrets),
      skippedFiles,
      (name) => CARRIED_SECRET.test(name),
    );
    if (copiedSecrets > 0) {
      yield* fs.chmod(staged(secrets), 0o700);
      for (const name of yield* fs.readDirectory(staged(secrets))) {
        yield* fs.chmod(path.join(staged(secrets), name), 0o600);
      }
    }
    const allSecrets = yield* fs
      .readDirectory(source.secretsDir)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));

    const rewritten = rewriteImportedSettings(sourceSettings ?? {}, sourcePaths.mentionsHome);
    // The server skips single invalid entries. It refuses to save over a file it cannot read as a
    // whole, so only the neutral settings replace such a file.
    const { readable, skippedEntries } = checkSettingsFile(rewritten.settings);
    if (!readable) skippedFiles.push(source.settingsPath);
    const writeJson = Effect.fnUntraced(function* (
      name: string,
      value: Readonly<Record<string, unknown>>,
    ) {
      yield* fs.writeFileString(staged(name), `${yield* encodeJsonFile(value)}\n`, { mode: 0o600 });
    });
    yield* writeJson(files.settings, readable ? rewritten.settings : NEUTRAL_SETTINGS);

    const clientSettings = yield* readJsonRecord(
      path.join(source.stateDir, files.clientSettings),
      skippedFiles,
    );
    const droppedSettings = [...rewritten.dropped];
    if (clientSettings !== undefined) {
      const cleaned = withoutHomeReferences(clientSettings, sourcePaths.mentionsHome);
      droppedSettings.push(...cleaned.dropped);
      yield* writeJson(files.clientSettings, cleaned.settings);
    }
    if (yield* fs.exists(source.keybindingsConfigPath)) {
      yield* fs
        .copyFile(source.keybindingsConfigPath, staged(files.keybindings))
        .pipe(
          Effect.catch(() =>
            Effect.sync(() => void skippedFiles.push(source.keybindingsConfigPath)),
          ),
        );
    }

    const placed: Array<string> = [];
    yield* Effect.gen(function* () {
      const place = Effect.fnUntraced(function* (from: string, to: string) {
        yield* fs.rename(from, to);
        placed.push(to);
      });
      for (const folder of folders) {
        if (!(yield* fs.exists(staged(folder)))) continue;
        const target = path.join(destination.stateDir, folder);
        yield* fs.makeDirectory(target, { recursive: true, mode: 0o700 });
        for (const name of yield* fs.readDirectory(staged(folder))) {
          yield* place(path.join(staged(folder), name), path.join(target, name));
        }
      }
      for (const name of Object.values(files)) {
        if (yield* fs.exists(staged(name))) {
          yield* place(staged(name), path.join(destination.stateDir, name));
        }
      }
      // Unlike a rename, a link never replaces a database that appeared meanwhile.
      yield* fs.link(staged(databaseName), destination.dbPath);
    }).pipe(
      Effect.onError(() =>
        Effect.forEach(
          placed,
          (file) => fs.remove(file, { recursive: true, force: true }).pipe(Effect.ignore),
          { discard: true },
        ),
      ),
    );

    return {
      ...report,
      sourceHome,
      destinationHome,
      attachments: copiedAttachments,
      missingAttachments: attachmentIds.filter(
        ({ id }) =>
          resolveAttachmentPathById({
            attachmentsDir: destination.attachmentsDir,
            attachmentId: id,
          }) === null,
      ).length,
      themes: copiedThemes,
      secrets: copiedSecrets,
      otherSecrets: allSecrets.filter((name) => name.endsWith(".bin") && !CARRIED_SECRET.test(name))
        .length,
      droppedSettings,
      invalidSettings: skippedEntries,
      skippedFiles,
    } satisfies HomeImportReport;
  },
  Effect.scoped,
  Effect.mapError((cause) =>
    isHomeImportError(cause)
      ? cause
      : new HomeImportError({
          reason: `Nothing was imported. ${cause.message}`,
          cause,
        }),
  ),
);
