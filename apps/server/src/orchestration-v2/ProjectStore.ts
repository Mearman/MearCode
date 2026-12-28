import type { ApplicationProjectEvent } from "@t3tools/contracts/applicationEvent";
import { IsoDateTime, NonBlankString, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ThreadEnvMode } from "@t3tools/contracts/environment";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import {
  StoredProjectIcon,
  ProjectScript,
  ProjectTrackedFolders,
} from "@t3tools/contracts/project";
import * as Context from "effect/Context";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { isWindowsAbsolutePath, normalizeProjectPathForComparison } from "@t3tools/shared/path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { UNREADABLE_PROJECT_ID, UNREADABLE_WORKTREE_PATH } from "./ThreadRow.ts";

export class ProjectStoreV2Error extends Schema.TaggedError<ProjectStoreV2Error>()(
  "ProjectStoreV2Error",
  {
    operation: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Project store operation '${this.operation}' failed.`;
  }
}

export const ProjectRow = Schema.Struct({
  projectId: ProjectId,
  title: NonBlankString,
  hasCustomTitle: Schema.Boolean,
  workspaceRoot: NonBlankString,
  defaultModelSelection: Schema.NullOr(ModelSelection),
  defaultThreadEnvMode: Schema.NullOr(ThreadEnvMode),
  autoPull: Schema.Boolean,
  faviconPath: Schema.NullOr(NonBlankString),
  projectIcon: Schema.NullOr(StoredProjectIcon),
  scripts: Schema.Array(ProjectScript),
  trackedFolders: ProjectTrackedFolders,
  pinnedAt: Schema.NullOr(IsoDateTime),
  archivedAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  deletedAt: Schema.NullOr(IsoDateTime),
});
export interface ProjectRow extends Schema.Schema.Type<typeof ProjectRow> {
  /** Fields that hold a stand-in, because their stored value did not decode. Never stored. */
  readonly unreadableFields?: ReadonlyArray<string>;
}

const ProjectDbRow = Schema.Struct({
  ...ProjectRow.fields,
  defaultModelSelection: Schema.NullOr(Schema.fromJsonString(ModelSelection)),
  hasCustomTitle: Schema.BooleanFromBit,
  autoPull: Schema.BooleanFromBit,
  projectIcon: Schema.NullOr(Schema.fromJsonString(StoredProjectIcon)),
  scripts: Schema.fromJsonString(Schema.Array(ProjectScript)),
  trackedFolders: Schema.fromJsonString(ProjectTrackedFolders),
});

type ProjectField = keyof typeof ProjectRow.fields;

const COLUMNS = {
  projectId: "project_id",
  title: "title",
  hasCustomTitle: "has_custom_title",
  workspaceRoot: "workspace_root",
  defaultModelSelection: "default_model_selection_json",
  defaultThreadEnvMode: "default_thread_env_mode",
  autoPull: "auto_pull",
  faviconPath: "favicon_path",
  projectIcon: "project_icon_json",
  scripts: "scripts_json",
  trackedFolders: "tracked_folders_json",
  pinnedAt: "pinned_at",
  archivedAt: "archived_at",
  createdAt: "created_at",
  updatedAt: "updated_at",
  deletedAt: "deleted_at",
} satisfies Record<ProjectField, string>;
const isProjectField = (name: string): name is ProjectField => name in COLUMNS;
const PROJECT_FIELDS = Object.keys(COLUMNS).filter(isProjectField);

const EPOCH = "1970-01-01T00:00:00.000Z";
/** What a row holds, as stored, in place of a column that did not decode. */
const STAND_INS: typeof ProjectDbRow.Encoded = {
  projectId: UNREADABLE_PROJECT_ID,
  title: "Unreadable title",
  hasCustomTitle: 0,
  workspaceRoot: UNREADABLE_WORKTREE_PATH,
  defaultModelSelection: null,
  defaultThreadEnvMode: null,
  autoPull: 0,
  faviconPath: null,
  projectIcon: null,
  scripts: "[]",
  trackedFolders: "[]",
  pinnedAt: null,
  archivedAt: null,
  createdAt: EPOCH,
  updatedAt: EPOCH,
  // Only a deleted project has a value here, so an unreadable one still says that it is deleted.
  deletedAt: EPOCH,
};

const decodeRow = Schema.decodeUnknownEffect(ProjectDbRow);
const decodeColumn = new Map(
  Object.entries(ProjectDbRow.fields).map(([name, field]) => [
    name,
    Schema.decodeUnknownExit(Schema.Struct({ [name]: field })),
  ]),
);

/**
 * Reads a project, column by column when its row does not decode as a whole. A project is nothing
 * without its id, so `selectRows` leaves out a row that names it as unreadable.
 */
const readProjectRow = Effect.fnUntraced(function* (row: Record<string, unknown>) {
  const whole = yield* Effect.result(decodeRow(row));
  if (whole._tag === "Success") return whole.success satisfies ProjectRow;
  const unreadableFields = PROJECT_FIELDS.filter((field) => {
    const decode = decodeColumn.get(field);
    return decode === undefined || Exit.isFailure(decode({ [field]: row[field] }));
  });
  const readable = { ...row };
  for (const field of unreadableFields) readable[field] = STAND_INS[field];
  return { ...(yield* decodeRow(readable)), unreadableFields } satisfies ProjectRow;
});

const hasLostId = (row: ProjectRow) => row.unreadableFields?.includes("projectId") === true;

const decodeId = Schema.decodeUnknownExit(ProjectId);
/** How many live projects no list shows, because their id cannot be read. */
export const countProjectsWithoutId = Effect.fn("ProjectStore.countProjectsWithoutId")(function* (
  sql: SqlClient.SqlClient,
) {
  const rows = yield* sql<{ readonly project_id: unknown }>`
    SELECT project_id FROM projection_projects WHERE deleted_at IS NULL
  `;
  return rows.filter((row) => Exit.isFailure(decodeId(row.project_id))).length;
});

function toShell(row: ProjectRow): OrchestrationProjectShell {
  return {
    id: row.projectId,
    title: row.title,
    hasCustomTitle: row.hasCustomTitle,
    workspaceRoot: row.workspaceRoot,
    repositoryIdentity: null,
    defaultModelSelection: row.defaultModelSelection,
    defaultThreadEnvMode: row.defaultThreadEnvMode,
    autoPull: row.autoPull,
    faviconPath: row.faviconPath,
    projectIcon: row.projectIcon,
    scripts: row.scripts,
    trackedFolders: row.trackedFolders,
    pinnedAt: row.pinnedAt,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(row.unreadableFields === undefined ? {} : { unreadableFields: row.unreadableFields }),
  };
}

export class ProjectStoreV2 extends Context.Service<
  ProjectStoreV2,
  {
    /** Call inside the commit transaction. */
    readonly apply: (event: ApplicationProjectEvent) => Effect.Effect<void, ProjectStoreV2Error>;
    readonly get: (
      projectId: ProjectId,
      options?: { readonly includeDeleted?: boolean },
    ) => Effect.Effect<Option.Option<ProjectRow>, ProjectStoreV2Error>;
    readonly list: (options?: {
      readonly projectIds?: ReadonlyArray<ProjectId>;
      readonly workspaceRoots?: ReadonlyArray<string>;
      readonly includeDeleted?: boolean;
    }) => Effect.Effect<ReadonlyArray<ProjectRow>, ProjectStoreV2Error>;
    /** Workspace roots match by exact string; callers normalize before asking. */
    readonly findActiveByWorkspaceRoot: (
      workspaceRoot: string,
    ) => Effect.Effect<Option.Option<ProjectRow>, ProjectStoreV2Error>;
    readonly getShell: (
      projectId: ProjectId,
    ) => Effect.Effect<Option.Option<OrchestrationProjectShell>, ProjectStoreV2Error>;
    readonly listShells: (options?: {
      readonly projectIds?: ReadonlyArray<ProjectId>;
      readonly workspaceRoots?: ReadonlyArray<string>;
    }) => Effect.Effect<ReadonlyArray<OrchestrationProjectShell>, ProjectStoreV2Error>;
    /**
     * The folders of live projects that no list shows, because their id cannot be read. A person's
     * work is still in them, so whatever deletes a folder has to look at them too.
     */
    readonly listFoldersWithoutProjectId: () => Effect.Effect<
      ReadonlyArray<Pick<ProjectRow, "title" | "workspaceRoot">>,
      ProjectStoreV2Error
    >;
  }
>()("t3/orchestration-v2/ProjectStore/ProjectStoreV2") {}

/** @public */
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const encodeRow = Schema.encodeEffect(ProjectDbRow);

  const selectAllRows = (request: {
    readonly projectId?: ProjectId;
    readonly projectIds?: ReadonlyArray<ProjectId>;
    readonly workspaceRoot?: string;
    readonly workspaceRoots?: ReadonlyArray<string>;
    readonly includeDeleted: boolean;
  }) =>
    sql<Record<string, unknown>>`
      SELECT
        project_id AS "projectId",
        title,
        has_custom_title AS "hasCustomTitle",
        workspace_root AS "workspaceRoot",
        default_model_selection_json AS "defaultModelSelection",
        default_thread_env_mode AS "defaultThreadEnvMode",
        auto_pull AS "autoPull",
        favicon_path AS "faviconPath",
        project_icon_json AS "projectIcon",
        scripts_json AS "scripts",
        tracked_folders_json AS "trackedFolders",
        pinned_at AS "pinnedAt",
        archived_at AS "archivedAt",
        created_at AS "createdAt",
        updated_at AS "updatedAt",
        deleted_at AS "deletedAt"
      FROM projection_projects
      WHERE ${sql.and([
        ...(request.includeDeleted ? [] : [sql`deleted_at IS NULL`]),
        ...(request.projectId === undefined ? [] : [sql`project_id = ${request.projectId}`]),
        ...(request.projectIds === undefined ? [] : [sql.in("project_id", request.projectIds)]),
        ...(request.workspaceRoot === undefined
          ? []
          : [sql`workspace_root = ${request.workspaceRoot}`]),
        ...(request.workspaceRoots === undefined
          ? []
          : [sql.in("workspace_root", request.workspaceRoots)]),
      ])}
      ORDER BY created_at ASC, project_id ASC
    `.pipe(
      Effect.flatMap((rows) => Effect.forEach(rows, readProjectRow)),
      Effect.map((rows): ReadonlyArray<ProjectRow> => rows),
    );
  const selectRows = (request: Parameters<typeof selectAllRows>[0]) =>
    Effect.map(selectAllRows(request), (rows) => rows.filter((row) => !hasLostId(row)));

  // An unreadable column keeps its stored value, since the row only holds a stand-in for it.
  const upsertRow = ({ unreadableFields = [], ...row }: ProjectRow) =>
    encodeRow(row).pipe(
      Effect.flatMap((encoded) => {
        const written = (field: ProjectField) =>
          sql.literal(
            `${unreadableFields.includes(field) ? "projection_projects" : "excluded"}.${COLUMNS[field]}`,
          );
        return sql`
          INSERT INTO projection_projects (
            project_id,
            title,
            has_custom_title,
            workspace_root,
            default_model_selection_json,
            default_thread_env_mode,
            auto_pull,
            favicon_path,
            project_icon_json,
            scripts_json,
            tracked_folders_json,
            pinned_at,
            archived_at,
            created_at,
            updated_at,
            deleted_at
          )
          VALUES (
            ${encoded.projectId},
            ${encoded.title},
            ${encoded.hasCustomTitle},
            ${encoded.workspaceRoot},
            ${encoded.defaultModelSelection},
            ${encoded.defaultThreadEnvMode},
            ${encoded.autoPull},
            ${encoded.faviconPath},
            ${encoded.projectIcon},
            ${encoded.scripts},
            ${encoded.trackedFolders},
            ${encoded.pinnedAt},
            ${encoded.archivedAt},
            ${encoded.createdAt},
            ${encoded.updatedAt},
            ${encoded.deletedAt}
          )
          ON CONFLICT (project_id)
          DO UPDATE SET
            title = CASE
              WHEN projection_projects.has_custom_title = 1 AND excluded.has_custom_title = 0
                THEN projection_projects.title
              ELSE ${written("title")}
            END,
            has_custom_title = MAX(projection_projects.has_custom_title, excluded.has_custom_title),
            workspace_root = ${written("workspaceRoot")},
            default_model_selection_json = ${written("defaultModelSelection")},
            default_thread_env_mode = ${written("defaultThreadEnvMode")},
            auto_pull = ${written("autoPull")},
            favicon_path = ${written("faviconPath")},
            project_icon_json = ${written("projectIcon")},
            scripts_json = ${written("scripts")},
            tracked_folders_json = ${written("trackedFolders")},
            pinned_at = ${written("pinnedAt")},
            archived_at = ${written("archivedAt")},
            created_at = ${written("createdAt")},
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at
        `;
      }),
    );

  const mapError =
    (operation: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(Effect.mapError((cause) => new ProjectStoreV2Error({ operation, cause })));

  const get: ProjectStoreV2["Service"]["get"] = (projectId, options) =>
    selectRows({ projectId, includeDeleted: options?.includeDeleted === true }).pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => Option.fromUndefinedOr(rows[0])),
      mapError("get"),
    );

  const list: ProjectStoreV2["Service"]["list"] = (options) =>
    selectRows({
      ...(options?.projectIds === undefined ? {} : { projectIds: options.projectIds }),
      ...(options?.workspaceRoots === undefined ? {} : { workspaceRoots: options.workspaceRoots }),
      includeDeleted: options?.includeDeleted === true,
    }).pipe(NodeSqliteClient.readOnly, mapError("list"));

  const findActiveByWorkspaceRoot: ProjectStoreV2["Service"]["findActiveByWorkspaceRoot"] = (
    workspaceRoot,
  ) =>
    selectRows({ workspaceRoot, includeDeleted: false }).pipe(
      Effect.flatMap(([exact]) =>
        exact !== undefined || !isWindowsAbsolutePath(workspaceRoot)
          ? Effect.succeed(exact)
          : // Windows paths are case-insensitive: another spelling of the folder is the same project.
            selectRows({ includeDeleted: false }).pipe(
              Effect.map((rows) =>
                rows.find(
                  (row) =>
                    normalizeProjectPathForComparison(row.workspaceRoot) ===
                    normalizeProjectPathForComparison(workspaceRoot),
                ),
              ),
            ),
      ),
      NodeSqliteClient.readOnly,
      Effect.map(Option.fromUndefinedOr),
      mapError("findActiveByWorkspaceRoot"),
    );

  const apply: ProjectStoreV2["Service"]["apply"] = Effect.fn("ProjectStoreV2.apply")(
    function* (event) {
      if (event.type === "project.created") {
        const payload = event.payload;
        return yield* upsertRow({
          projectId: payload.projectId,
          title: payload.title,
          hasCustomTitle: false,
          workspaceRoot: payload.workspaceRoot,
          defaultModelSelection: payload.defaultModelSelection,
          defaultThreadEnvMode: payload.defaultThreadEnvMode ?? null,
          autoPull: false,
          faviconPath: payload.faviconPath ?? null,
          projectIcon: payload.projectIcon ?? null,
          scripts: payload.scripts,
          trackedFolders: payload.trackedFolders ?? [],
          pinnedAt: null,
          archivedAt: null,
          createdAt: payload.createdAt,
          updatedAt: payload.updatedAt,
          deletedAt: null,
        }).pipe(mapError("apply"));
      }
      const existing = yield* get(event.payload.projectId, { includeDeleted: true });
      if (Option.isNone(existing)) return;
      const row = existing.value;
      if (event.type === "project.deleted") {
        return yield* upsertRow({
          ...row,
          deletedAt: event.payload.deletedAt,
          updatedAt: event.payload.deletedAt,
        }).pipe(mapError("apply"));
      }
      const payload = event.payload;
      const set: Record<string, unknown> = payload;
      yield* upsertRow({
        ...row,
        unreadableFields: (row.unreadableFields ?? []).filter((field) => set[field] === undefined),
        ...(payload.title === undefined ? {} : { title: payload.title, hasCustomTitle: true }),
        ...(payload.workspaceRoot === undefined ? {} : { workspaceRoot: payload.workspaceRoot }),
        ...(payload.defaultModelSelection === undefined
          ? {}
          : { defaultModelSelection: payload.defaultModelSelection }),
        ...(payload.defaultThreadEnvMode === undefined
          ? {}
          : { defaultThreadEnvMode: payload.defaultThreadEnvMode }),
        ...(payload.autoPull === undefined ? {} : { autoPull: payload.autoPull }),
        ...(payload.faviconPath === undefined ? {} : { faviconPath: payload.faviconPath }),
        ...(payload.projectIcon === undefined ? {} : { projectIcon: payload.projectIcon }),
        ...(payload.scripts === undefined ? {} : { scripts: payload.scripts }),
        ...(payload.trackedFolders === undefined ? {} : { trackedFolders: payload.trackedFolders }),
        ...(payload.pinnedAt === undefined ? {} : { pinnedAt: payload.pinnedAt }),
        ...(payload.archivedAt === undefined ? {} : { archivedAt: payload.archivedAt }),
        updatedAt: payload.updatedAt,
      }).pipe(mapError("apply"));
    },
  );

  return ProjectStoreV2.of({
    listFoldersWithoutProjectId: Effect.fn("ProjectStoreV2.listFoldersWithoutProjectId")(
      function () {
        return selectAllRows({ includeDeleted: false }).pipe(
          NodeSqliteClient.readOnly,
          Effect.map((rows) =>
            rows.flatMap((row) =>
              hasLostId(row) && !row.unreadableFields?.includes("workspaceRoot")
                ? [{ title: row.title, workspaceRoot: row.workspaceRoot }]
                : [],
            ),
          ),
          mapError("listFoldersWithoutProjectId"),
        );
      },
    ),
    apply,
    get,
    list,
    findActiveByWorkspaceRoot,
    getShell: Effect.fn("ProjectStoreV2.getShell")(function (projectId) {
      return get(projectId).pipe(Effect.map(Option.map(toShell)));
    }),
    listShells: Effect.fn("ProjectStoreV2.listShells")(function (options) {
      return list({
        ...(options?.projectIds === undefined ? {} : { projectIds: options.projectIds }),
        ...(options?.workspaceRoots === undefined
          ? {}
          : { workspaceRoots: options.workspaceRoots }),
      }).pipe(Effect.map((rows) => rows.map(toShell)));
    }),
  });
});

export const layer = Layer.effect(ProjectStoreV2, make);
