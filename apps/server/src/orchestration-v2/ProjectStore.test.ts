import { assert, it } from "@effect/vitest";
import { EventId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectStore from "./ProjectStore.ts";
import { readUnreadableRecords } from "./RecordHealing.ts";

it.layer(ProjectStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)))(
  "ProjectStoreV2",
  (it) => {
    it.effect("keeps pin and archive times and tracked folders across later updates", () =>
      Effect.gen(function* () {
        const projects = yield* ProjectStore.ProjectStoreV2;
        const projectId = ProjectId.make("project-organized");
        const at = "2026-03-24T00:00:00.000Z";
        const event = { aggregateKind: "project", aggregateId: projectId, occurredAt: at } as const;
        const meta = { commandId: null, causationEventId: null, correlationId: null, metadata: {} };
        const trackedFolders = [{ path: "/tmp/project-shared", name: "Shared" }];
        yield* projects.apply({
          ...event,
          ...meta,
          sequence: 1,
          eventId: EventId.make("event-organized-created"),
          type: "project.created",
          payload: {
            projectId,
            title: "Organized",
            workspaceRoot: "/tmp/project-organized",
            defaultModelSelection: null,
            scripts: [],
            createdAt: at,
            updatedAt: at,
          },
        });
        yield* projects.apply({
          ...event,
          ...meta,
          sequence: 2,
          eventId: EventId.make("event-organized-pinned"),
          type: "project.meta-updated",
          payload: { projectId, pinnedAt: at, archivedAt: at, trackedFolders, updatedAt: at },
        });
        yield* projects.apply({
          ...event,
          ...meta,
          sequence: 3,
          eventId: EventId.make("event-organized-renamed"),
          type: "project.meta-updated",
          payload: { projectId, title: "Renamed", updatedAt: at },
        });
        const project = Option.getOrNull(yield* projects.get(projectId));
        assert.strictEqual(project?.pinnedAt, at);
        assert.strictEqual(project?.archivedAt, at);
        assert.deepStrictEqual(project?.trackedFolders, trackedFolders);
      }),
    );

    it.effect(
      "lists a project without the settings that do not decode, and keeps them stored",
      () =>
        Effect.gen(function* () {
          const projects = yield* ProjectStore.ProjectStoreV2;
          const sql = yield* SqlClient.SqlClient;
          const at = "2026-03-24T00:00:00.000Z";
          const project = (projectId: ProjectId, name: string) => ({
            sequence: 1,
            eventId: EventId.make(`event:${projectId}:${name}`),
            aggregateKind: "project" as const,
            aggregateId: projectId,
            occurredAt: at,
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
          });
          const created = (projectId: ProjectId) =>
            projects.apply({
              ...project(projectId, "created"),
              type: "project.created",
              payload: {
                projectId,
                title: "Whole",
                workspaceRoot: `/tmp/${projectId}`,
                defaultModelSelection: null,
                scripts: [],
                createdAt: at,
                updatedAt: at,
              },
            });
          const columns = {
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
          };
          assert.deepEqual(
            [...Object.keys(columns), "projectId", "deletedAt"].sort(),
            Object.keys(ProjectStore.ProjectRow.fields).sort(),
          );
          const encodeShell = Schema.encodeEffect(OrchestrationProjectShell);
          for (const [field, column] of Object.entries(columns)) {
            const projectId = ProjectId.make(`project-unreadable-${field}`);
            yield* created(projectId);
            // No column of a project accepts a blob.
            yield* sql`UPDATE projection_projects SET ${sql(column)} = x'00'
            WHERE project_id = ${projectId}`;
            const shells = yield* projects.listShells();
            const shell = shells.find((candidate) => candidate.id === projectId);
            assert.isDefined(shell, field);
            if (shell === undefined) continue;
            assert.deepEqual(shell.unreadableFields, [field]);
            yield* encodeShell(shell);

            yield* projects.apply({
              ...project(projectId, "pinned"),
              type: "project.meta-updated",
              payload: {
                projectId,
                ...(field === "pinnedAt" ? {} : { pinnedAt: at }),
                updatedAt: at,
              },
            });
            const [stored] = yield* sql<{ readonly kept: number }>`
            SELECT typeof(${sql(column)}) = 'blob' AS kept FROM projection_projects
            WHERE project_id = ${projectId}`;
            assert.equal(stored?.kept, field === "updatedAt" ? 0 : 1, field);
          }
          const projectId = ProjectId.make("project-unreadable-scripts");
          const scripts = [
            { id: "test", name: "Test", command: "test", icon: "play", runOnWorktreeCreate: false },
          ] as const;
          yield* projects.apply({
            ...project(projectId, "scripts"),
            type: "project.meta-updated",
            payload: { projectId, scripts, updatedAt: at },
          });
          const repaired = Option.getOrNull(yield* projects.get(projectId));
          assert.deepEqual(repaired?.scripts, scripts);
          assert.isUndefined(repaired?.unreadableFields);
        }),
    );

    it.effect("lists the other projects while one has no id to read, and counts that one", () =>
      Effect.gen(function* () {
        const projects = yield* ProjectStore.ProjectStoreV2;
        const sql = yield* SqlClient.SqlClient;
        const before = yield* projects.listShells();
        const insert = (id: string | Uint8Array, root: string) =>
          sql`INSERT INTO projection_projects ${sql.insert({
            project_id: id,
            title: `At ${root}`,
            workspace_root: root,
            scripts_json: "[]",
            created_at: "2026-03-24T00:00:00.000Z",
            updated_at: "2026-03-24T00:00:00.000Z",
          })}`;
        yield* insert("project-beside-lost-ids", "/tmp/beside");
        yield* insert("", "/tmp/blank-id");
        yield* insert(new Uint8Array([7]), "/tmp/byte-id");
        // Without an id and a folder, nothing is left that could be in use.
        yield* insert("  ", "");
        const shells = yield* projects.listShells();
        assert.sameMembers(
          shells.map((shell) => shell.id),
          [...before.map((shell) => shell.id), ProjectId.make("project-beside-lost-ids")],
        );
        assert.lengthOf(yield* projects.list({ includeDeleted: true }), shells.length);
        assert.isTrue(Option.isNone(yield* projects.findActiveByWorkspaceRoot("/tmp/blank-id")));
        assert.sameDeepMembers(
          [...(yield* projects.listFoldersWithoutProjectId())],
          ["/tmp/blank-id", "/tmp/byte-id"].map((workspaceRoot) => ({
            title: `At ${workspaceRoot}`,
            workspaceRoot,
          })),
        );
        const unreadable = yield* readUnreadableRecords(sql);
        assert.deepEqual(unreadable?.records, [{ kind: "projects", count: 3 }]);
        assert.include(unreadable?.message, "3 projects");
        yield* sql`DELETE FROM projection_projects WHERE trim(project_id) = ''
          OR typeof(project_id) = 'blob'`;
        assert.isUndefined(yield* readUnreadableRecords(sql));
      }),
    );

    it.effect(
      "finds a Windows workspace root in any letter case, preferring the exact spelling",
      () =>
        Effect.gen(function* () {
          const projects = yield* ProjectStore.ProjectStoreV2;
          const at = "2026-03-24T00:00:00.000Z";
          const create = (id: string, workspaceRoot: string, sequence: number) =>
            projects.apply({
              sequence,
              eventId: EventId.make(`event-case-${id}`),
              aggregateKind: "project",
              aggregateId: ProjectId.make(id),
              occurredAt: at,
              commandId: null,
              causationEventId: null,
              correlationId: null,
              metadata: {},
              type: "project.created",
              payload: {
                projectId: ProjectId.make(id),
                title: id,
                workspaceRoot,
                defaultModelSelection: null,
                scripts: [],
                createdAt: at,
                updatedAt: at,
              },
            });
          const owner = (workspaceRoot: string) =>
            projects
              .findActiveByWorkspaceRoot(workspaceRoot)
              .pipe(Effect.map((row) => Option.getOrNull(row)?.projectId ?? null));

          assert.strictEqual(yield* owner("C:\\Work\\Repo"), null);
          yield* create("case-drive", "C:\\Work\\Repo", 1);
          yield* create("case-unc", "\\\\server\\Share\\Repo", 2);
          yield* create("case-posix", "/tmp/Case-Repo", 3);
          assert.strictEqual(yield* owner("C:\\Work\\Repo"), "case-drive");
          assert.strictEqual(yield* owner("c:\\work\\repo"), "case-drive");
          assert.strictEqual(yield* owner("\\\\SERVER\\share\\repo"), "case-unc");
          assert.strictEqual(yield* owner("C:\\Work\\Other"), null);
          assert.strictEqual(yield* owner("/tmp/case-repo"), null);
          // Rows already stored in two spellings each keep their own exact match.
          yield* create("case-drive-lower", "c:\\work\\repo", 4);
          assert.strictEqual(yield* owner("c:\\work\\repo"), "case-drive-lower");
          assert.strictEqual(yield* owner("C:\\Work\\Repo"), "case-drive");
        }),
    );
  },
);
