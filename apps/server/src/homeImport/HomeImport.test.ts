// oxlint-disable effecttsgo/node-builtin-import -- hashes whole files to prove they did not change.
import * as NodeSqlite from "node:sqlite";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";

import * as EffectCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import { decodeSparseServerSettings } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import {
  makeMessage,
  makeNode,
  makeProviderSession,
  makeProviderThread,
  makeRun,
  makeThread,
  makeTurnItem,
  messageUpdatedEvent,
  nodeUpdatedEvent,
  providerThreadUpdatedEvent,
  runEvent,
  TEST_PROVIDER_DRIVER,
  TEST_PROVIDER_INSTANCE_ID,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { recoverableThreadIds } from "../persistence/databaseLiveState.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import { holdServerOwnershipLock } from "../serverOwnership.ts";
import { ForkMigrations, type ForkMigration } from "../persistence/ForkMigrations.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CARRIED_TABLES, listDataTables } from "./detachImportedDatabase.ts";
import { importHome } from "./HomeImport.ts";
import { rewriteImportedSettings } from "./importedSettings.ts";

const layerFiles = Layer.merge(NodeServices.layer, EffectCrypto.layerDigest);

const onDatabase =
  (databasePath: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provide(
        ProjectionStore.layer.pipe(
          Layer.provideMerge(NodeSqliteClient.layer({ filename: databasePath })),
        ),
      ),
    );

const native = (nativeId: string) => ({
  driver: TEST_PROVIDER_DRIVER,
  nativeId,
  strength: "strong" as const,
});

const parent = ThreadId.make("thread:working");
const child = ThreadId.make("thread:child");
const deletedSource = ThreadId.make("thread:deleted-source");
const fork = ThreadId.make("thread:fork");
const deleted = ThreadId.make("thread:deleted");
const scratch = ThreadId.make("thread:scratch");
const attachmentId = "thread-working-11111111-1111-4111-8111-111111111111-png";
const lostAttachmentId = "thread-working-22222222-2222-4222-8222-222222222222-png";

/** A home with every kind of live state, on threads that hold real history. */
const seedSource = Effect.fn("test.seedSource")(function* (home: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const state = path.join(home, "userdata");
  const worktree = path.join(home, "worktrees", "repo", "feature");
  yield* fs.makeDirectory(path.join(state, "secrets"), { recursive: true });
  yield* fs.makeDirectory(path.join(state, "attachments"));
  yield* fs.makeDirectory(path.join(state, "themes"));
  yield* fs.makeDirectory(worktree, { recursive: true });
  yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    yield* sql`PRAGMA journal_mode = WAL`;
    yield* runMigrations();
    const at = DateTime.makeUnsafe("2026-08-01T00:00:00.000Z");
    const iso = DateTime.formatIso(at);
    const project = ProjectId.make("project:repo");

    const scripts = JSON.stringify([
      {
        id: "stop",
        name: "Stop",
        command: "./stop",
        icon: "configure",
        runOnWorktreeCreate: false,
        runOnSettle: true,
      },
      {
        id: "home",
        name: "Home",
        command: `ls ${home}/userdata`,
        icon: "play",
        runOnWorktreeCreate: false,
      },
    ]);
    yield* sql`INSERT INTO projection_projects
      (project_id, title, workspace_root, scripts_json, tracked_folders_json, auto_pull, created_at, updated_at)
      VALUES
      (${project}, 'Repo', '/work/repo', ${scripts},
        ${JSON.stringify([
          { path: "/work/other", name: "other" },
          { path: worktree, name: "feature" },
        ])},
        1, ${iso}, ${iso}),
      ('project:scratch', 'No project', ${path.join(home, "scratch")}, '[]', '[]', 0, ${iso}, ${iso})`;

    const runId = RunId.make("run:working");
    const attemptId = RunAttemptId.make("attempt:working");
    const nodeId = NodeId.make("node:working");
    const sessionId = ProviderSessionId.make("session:working");
    const providerThreadId = ProviderThreadId.make("provider-thread:working");
    const queuedRunId = RunId.make("run:queued");
    yield* store.apply(
      threadCreatedEvent(
        "event:working",
        makeThread(parent, at, {
          projectId: project,
          title: "Working",
          branch: "feature",
          worktreePath: worktree,
          activeProviderThreadId: providerThreadId,
          limitRecovery: { runId, resetAt: iso, autoResume: true },
          handoff: {
            state: "pending",
            handoffId: "move",
            environmentId: "environment:box" as never,
            label: "Box",
          },
          pullRequests: [
            {
              host: "github.com",
              repository: "owner/repo",
              number: 7,
              url: "https://github.com/owner/repo/pull/7",
              source: "agent",
              linkedAt: iso,
              snapshot: null,
              stack: null,
              watch: {
                startedAt: iso,
                headSha: null,
                failedChecks: [],
                passed: false,
                passedChecks: [],
                remarksThrough: iso,
                remarkIds: [],
                conflicting: false,
                wakes: 0,
              },
            },
          ],
        }),
      ),
    );
    yield* store.apply(
      threadCreatedEvent(
        "event:child",
        makeThread(child, at, {
          projectId: project,
          lineage: {
            parentThreadId: parent,
            relationshipToParent: "subagent",
            rootThreadId: parent,
          },
          forkedFrom: { type: "node", nodeId: NodeId.make("node:task") },
        }),
      ),
    );
    yield* store.apply(
      threadCreatedEvent(
        "event:source",
        makeThread(deletedSource, at, { projectId: project, deletedAt: at }),
      ),
    );
    yield* store.apply(
      threadCreatedEvent(
        "event:fork",
        makeThread(fork, at, {
          projectId: project,
          lineage: {
            parentThreadId: deletedSource,
            relationshipToParent: "fork",
            rootThreadId: deletedSource,
          },
          forkedFrom: { type: "run", threadId: deletedSource, runId: RunId.make("run:source") },
        }),
      ),
    );
    yield* store.apply(
      threadCreatedEvent(
        "event:deleted",
        makeThread(deleted, at, { projectId: project, deletedAt: at }),
      ),
    );
    yield* store.apply(
      threadCreatedEvent(
        "event:scratch",
        makeThread(scratch, at, { projectId: ProjectId.make("project:scratch") }),
      ),
    );
    yield* store.apply(
      runEvent(
        "event:run:source",
        "run.created",
        makeRun(deletedSource, RunId.make("run:source"), at),
      ),
    );
    yield* store.apply(
      runEvent(
        "event:run:working",
        "run.created",
        makeRun(parent, runId, at, {
          status: "running",
          providerThreadId,
          rootNodeId: nodeId,
          activeAttemptId: attemptId,
          delegatedCompletion: {
            disposition: "open",
            nextGeneration: 2,
            delivery: {
              generation: 1,
              messageId: MessageId.make("message:wake"),
              taskIds: [NodeId.make("node:task")],
            },
          },
        }),
      ),
    );
    yield* store.apply(
      runEvent(
        "event:run:queued",
        "run.created",
        makeRun(parent, queuedRunId, at, { ordinal: 2, status: "queued", queuePosition: 1 }),
      ),
    );
    yield* store.apply(
      runEvent(
        "event:run:child",
        "run.created",
        makeRun(child, RunId.make("run:child"), at, { status: "running" }),
      ),
    );
    yield* store.apply(
      nodeUpdatedEvent(
        "event:node",
        makeNode(parent, nodeId, at, { runId, kind: "root_turn", status: "running" }),
      ),
    );
    yield* store.apply({
      id: EventId.make("event:attempt"),
      type: "run-attempt.updated",
      threadId: parent,
      runId,
      occurredAt: at,
      payload: {
        id: attemptId,
        nativeThreadId: "native-session",
        runId,
        attemptOrdinal: 1,
        rootNodeId: nodeId,
        providerInstanceId: TEST_PROVIDER_INSTANCE_ID,
        providerThreadId,
        providerTurnId: ProviderTurnId.make("turn:working"),
        reason: "initial",
        status: "running",
        startedAt: at,
        completedAt: null,
      },
    });
    yield* store.apply({
      id: EventId.make("event:session"),
      type: "provider-session.attached",
      threadId: parent,
      driver: TEST_PROVIDER_DRIVER,
      providerInstanceId: TEST_PROVIDER_INSTANCE_ID,
      occurredAt: at,
      payload: makeProviderSession(sessionId, at, {
        status: "running",
        cwd: worktree,
        extensionStatuses: [{ key: "goal", text: "Working" }],
      }),
    });
    yield* store.apply(
      providerThreadUpdatedEvent(
        "event:provider-thread",
        makeProviderThread(parent, providerThreadId, at, {
          providerSessionId: sessionId,
          status: "active",
          nativeThreadRef: native("native-session"),
          nativeConversationHeadRef: native("native-head"),
          pendingBackgroundTasks: [{ kind: "command", taskId: "server" }],
          goal: { objective: "Ship", status: "active", resumeOnWake: true },
        }),
      ),
    );
    yield* store.apply({
      id: EventId.make("event:turn"),
      type: "provider-turn.updated",
      threadId: parent,
      runId,
      occurredAt: at,
      payload: {
        id: ProviderTurnId.make("turn:working"),
        providerThreadId,
        nodeId,
        runAttemptId: attemptId,
        nativeTurnRef: native("native-turn"),
        nativeThreadRef: native("native-session"),
        ordinal: 1,
        status: "running",
        startedAt: at,
        completedAt: null,
      },
    });
    yield* store.apply({
      id: EventId.make("event:request"),
      type: "runtime-request.updated",
      threadId: parent,
      nodeId,
      occurredAt: at,
      payload: {
        id: RuntimeRequestId.make("request:working"),
        nodeId,
        providerTurnId: ProviderTurnId.make("turn:working"),
        nativeRequestRef: null,
        kind: "command",
        status: "pending",
        responseCapability: { type: "live", providerSessionId: sessionId },
        createdAt: at,
        resolvedAt: null,
      },
    });
    const task: OrchestrationV2Subagent = {
      id: NodeId.make("node:task"),
      threadId: parent,
      runId,
      parentNodeId: nodeId,
      origin: "app_owned",
      createdBy: "agent",
      driver: TEST_PROVIDER_DRIVER,
      providerInstanceId: TEST_PROVIDER_INSTANCE_ID,
      providerThreadId: null,
      childThreadId: child,
      nativeTaskRef: native("native-task"),
      prompt: "Look into it",
      title: "Task",
      model: null,
      completionDelivery: { state: "claimed", observedByRunId: null },
      status: "running",
      result: null,
      startedAt: at,
      completedAt: null,
      updatedAt: at,
    };
    for (const subagent of [
      task,
      {
        ...task,
        id: NodeId.make("node:remote-task"),
        childThreadId: null,
        remoteChild: {
          environmentId: "environment:box" as never,
          threadId: ThreadId.make("thread:elsewhere"),
          label: "Box",
          stoppedThere: false,
        },
      },
    ]) {
      yield* store.apply({
        id: EventId.make(`event:${subagent.id}`),
        type: "subagent.updated",
        threadId: parent,
        runId,
        occurredAt: at,
        payload: subagent,
      });
    }
    yield* store.apply(
      messageUpdatedEvent(
        "event:prompt",
        makeMessage(parent, MessageId.make("message:prompt"), at, {
          runId,
          role: "user",
          text: "Explain the marmalade",
          attachments: [attachmentId, lostAttachmentId].map((id) => ({
            type: "image" as const,
            id: id as never,
            name: "shot.png",
            mimeType: "image/png",
            sizeBytes: 3,
          })),
        }),
      ),
    );
    yield* store.apply(
      messageUpdatedEvent(
        "event:answer",
        makeMessage(parent, MessageId.make("message:answer"), at, { runId, streaming: true }),
      ),
    );
    yield* store.apply(
      messageUpdatedEvent(
        "event:deleted-message",
        makeMessage(deleted, MessageId.make("message:deleted"), at),
      ),
    );
    yield* store.apply(
      turnItemUpdatedEvent(
        "event:item:command",
        makeTurnItem(parent, TurnItemId.make("item:command"), at, {
          type: "command_execution",
          runId,
          input: "sleep 100",
          status: "running",
        }),
      ),
    );
    yield* store.apply(
      turnItemUpdatedEvent(
        "event:item:steer",
        makeTurnItem(parent, TurnItemId.make("item:steer"), at, {
          type: "user_message",
          ordinal: 2,
          runId: RunId.make("run:source"),
          status: "pending",
          createdBy: "user",
          creationSource: "web",
          messageId: MessageId.make("message:steer"),
          inputIntent: "steer",
          text: "Also this",
          attachments: [],
        }),
      ),
    );
    yield* store.apply(
      turnItemUpdatedEvent(
        "event:item:link",
        makeTurnItem(parent, TurnItemId.make("item:link"), at, {
          type: "link_request",
          ordinal: 3,
          reason: "Needs the box",
          linkStatus: "pending",
        }),
      ),
    );
    yield* store.apply({
      id: EventId.make("event:scope"),
      type: "checkpoint-scope.created",
      threadId: parent,
      occurredAt: at,
      payload: {
        id: CheckpointScopeId.make("scope:working"),
        threadId: parent,
        runId,
        nodeId,
        parentScopeId: null,
        providerThreadId: null,
        kind: "root_run",
        ordinalWithinParent: 0,
        advancesAppRunCount: true,
        cwd: worktree,
        createdAt: at,
      },
    });

    yield* sql`INSERT INTO orchestration_v2_effect_outbox
      (effect_id, command_id, thread_id, effect_type, payload_json, status, available_at, created_at, updated_at)
      VALUES ('effect', 'command', ${parent}, 'provider-turn.start', '{}', 'pending', ${iso}, ${iso}, ${iso})`;
    yield* sql`INSERT INTO scheduled_tasks
      (task_id, title, prompt, enabled, schedule_json, project_id, workspace_strategy_json, model_selection_json,
        runtime_mode, interaction_mode, created_by, creation_source, created_at, updated_at, last_run_status,
        run_count, webhook_token, webhook_secret)
      VALUES ('task', 'Nightly', 'Go', 1, '{}', ${project}, '{}', '{}', 'full-access', 'default', 'user', 'web',
        ${iso}, ${iso}, 'never', 0, 'webhook-token-value', 'webhook-secret-value')`;
    yield* sql`INSERT INTO scheduled_task_webhook_pending
      (delivery_id, task_id, coalesce_key, due_at, task_json, request_json, delivery_ids_json)
      VALUES ('delivery', 'task', 'key', 0, '{}', '{}', '[]')`;
    yield* sql`INSERT INTO workflow_runs
      (run_id, workflow, version, engine_tag, idempotency_key, title, status, started_at, updated_at)
      VALUES ('run', 'release', 1, 'tag', 'key', 'Release', 'running', ${iso}, ${iso})`;
    yield* sql`CREATE TABLE cluster_messages (id TEXT PRIMARY KEY)`;
    yield* sql`INSERT INTO cluster_messages VALUES ('message')`;
    yield* sql`INSERT INTO pending_settle_scripts VALUES (${parent}, ${iso})`;
    yield* sql`INSERT INTO auth_sessions (session_id, subject, scopes, method, issued_at, expires_at)
      VALUES ('session', 'me', '[]', 'pairing', ${iso}, ${iso})`;
    yield* sql`INSERT INTO auth_connect_devices VALUES ('thumbprint', NULL, ${iso})`;
    yield* sql`INSERT INTO peer_environment_links
      (environment_id, secret_name, label, urls_json, access, linked_at, expires_at)
      VALUES ('environment:box', 'peer-link-box', 'Box', '[]', 'auto', ${iso}, ${iso})`;
    yield* sql`INSERT INTO task_folders
      (root, real_root, project_id, project_root, anchor, project_path, project_is_worktree, created_at)
      VALUES (${worktree}, ${worktree}, ${project}, '/work/repo', 'a', 'repo', 1, ${iso})`;
    yield* sql`INSERT INTO provider_session_runtime
      (thread_id, provider_name, adapter_key, status, last_seen_at, resume_cursor_json)
      VALUES (${parent}, 'codex', 'codex', 'running', ${iso}, '{"threadId":"native-session"}')`;
    assert.isAbove((yield* recoverableThreadIds()).length, 0);
  }).pipe(onDatabase(path.join(state, "statev2.sqlite")));

  yield* fs.writeFileString(
    path.join(state, "settings.json"),
    JSON.stringify({
      workflowsEnabled: true,
      guestSharingEnabled: true,
      defaultAutoPull: true,
      worktreesDirectory: path.join(home, "worktrees"),
      addProjectBaseDirectory: "/work",
    }),
  );
  yield* fs.writeFileString(path.join(state, "keybindings.json"), "[]");
  yield* fs.writeFileString(path.join(state, "themes", "dusk.json"), "{}");
  yield* fs.writeFileString(path.join(state, "attachments", `${attachmentId}.png`), "png");
  yield* fs.writeFileString(path.join(state, "environment-id"), "environment:source");
  yield* fs.writeFileString(path.join(state, "anonymous-id"), "anonymous");
  for (const name of [
    "provider-env-codex-key",
    "source-control-github-token",
    "mcp-env-server-env-key",
    "mcp-project-repo-server-env-key",
    "issue-tracker-linear-token",
    "server-signing-key",
    "machine-identity-ed25519-private-key",
    "mcp-oauth-signing-key",
    "cloud-link-ed25519-key-pair",
    "provider-auth-hash",
    "mcp-client-oauth-server",
    "peer-link-box",
  ]) {
    yield* fs.writeFileString(path.join(state, "secrets", `${name}.bin`), name);
  }
  return { state, worktree };
});

/** Every file under `root`, with its bytes and time of change. */
const fingerprint: (
  root: string,
) => Effect.Effect<ReadonlyArray<string>, never, FileSystem.FileSystem | Path.Path> = Effect.fn(
  "test.fingerprint",
)(function* (root) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files: Array<string> = [];
  for (const name of (yield* fs.readDirectory(root, { recursive: true })).toSorted()) {
    const file = path.join(root, name);
    const info = yield* fs.stat(file);
    files.push(
      info.type === "File"
        ? `${name} ${info.mode} ${String(info.mtime)} ${NodeCrypto.createHash("sha256")
            .update(yield* fs.readFile(file))
            .digest("hex")}`
        : `${name}/`,
    );
  }
  return files;
}, Effect.orDie);

/** Commits a change, leaves it in the WAL and holds the database open until it is killed. */
const WRITER = `
  const { DatabaseSync } = require("node:sqlite");
  const database = new DatabaseSync(process.argv[1]);
  database.exec("UPDATE projection_projects SET title = 'Renamed while open' WHERE title = 'Repo'");
  console.log("ready");
  process.stdin.resume();
`;

const withHomes = Effect.fn("test.withHomes")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const user = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "home-import-" }));
  const sourceHome = path.join(user, ".original");
  const destinationHome = path.join(user, ".fork");
  return {
    ...(yield* seedSource(sourceHome)),
    fs,
    path,
    sourceHome,
    destinationHome,
    destinationState: path.join(destinationHome, "userdata"),
    run: importHome({ sourceHome, destinationHome }).pipe(
      Effect.provideService(HostProcess.HomeDirectory, user),
    ),
  };
});

describe("importHome", () => {
  it.live("keeps the fork history, so the first start does not rerun a fork migration", () =>
    Effect.gen(function* () {
      const { path, destinationState, run } = yield* withHomes();
      // A second run would fail on the table that is already there.
      const probe: ForkMigration = [
        5,
        "Probe",
        Effect.flatMap(SqlClient.SqlClient, (sql) => sql`CREATE TABLE fork_probe (id integer)`),
      ];
      yield* Effect.gen(function* () {
        yield* run;
        const ledger = yield* Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql`SELECT name FROM fork_migrations`,
        ).pipe(
          Effect.provide(
            SqlitePersistence.layerFromPath(path.join(destinationState, "statev2.sqlite")),
          ),
        );
        expect(ledger).toEqual([{ name: "Probe" }]);
      }).pipe(Effect.provideService(ForkMigrations, [probe]));
    }).pipe(Effect.scoped, Effect.provide(layerFiles)),
  );

  it.live("carries the history, closes everything live and leaves the source untouched", () =>
    Effect.gen(function* () {
      const { fs, path, sourceHome, destinationHome, destinationState, worktree, run } =
        yield* withHomes();
      const before = yield* fingerprint(sourceHome);

      const report = yield* run;

      expect(yield* fingerprint(sourceHome)).toEqual(before);
      expect(report).toMatchObject({
        projects: 2,
        threads: 5,
        messages: 2,
        deletedThreads: 1,
        closedRuns: 2,
        queuedMessages: 1,
        worktrees: 1,
        pullRequestWatches: 1,
        scheduledTasks: 1,
        workflowRuns: 1,
        linkedEnvironments: 1,
        attachments: 1,
        missingAttachments: 1,
        secrets: 5,
        otherSecrets: 7,
        detachedProjects: [{ title: "No project", from: path.join(sourceHome, "scratch") }],
      });

      const databasePath = path.join(destinationState, "statev2.sqlite");
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const store = yield* ProjectionStore.ProjectionStoreV2;
        expect(yield* recoverableThreadIds()).toEqual([]);
        expect(yield* store.getUnreadableThreadIds()).toEqual([]);
        for (const table of yield* listDataTables()) {
          if (CARRIED_TABLES.has(table)) continue;
          expect(yield* sql`SELECT * FROM ${sql(table)}`, table).toEqual([]);
        }

        const copy = yield* store.getThreadProjection(parent);
        expect(copy.thread).toMatchObject({
          title: "Working",
          importedCopy: true,
          worktreePath: null,
          branch: null,
          limitRecovery: null,
        });
        expect(copy.thread.handoff).toBeUndefined();
        expect(copy.thread.pullRequests).toHaveLength(1);
        expect(copy.thread.pullRequests?.[0]?.watch).toBeUndefined();
        expect(copy.messages.map(({ text, streaming }) => ({ text, streaming }))).toContainEqual({
          text: "Explain the marmalade",
          streaming: false,
        });
        expect(copy.runs.map(({ status }) => status)).toEqual(["cancelled", "cancelled"]);
        expect(copy.attempts.map(({ status, nativeThreadId }) => [status, nativeThreadId])).toEqual(
          [["cancelled", undefined]],
        );
        expect(copy.nodes.every(({ status }) => status === "cancelled")).toBe(true);
        expect(copy.providerTurns).toMatchObject([{ status: "cancelled", nativeTurnRef: null }]);
        expect(copy.providerSessions).toMatchObject([
          { status: "stopped", cwd: worktree.replace(sourceHome, destinationHome) },
        ]);
        expect(copy.providerThreads).toMatchObject([
          { status: "idle", nativeThreadRef: null, pendingBackgroundTasks: [], goal: null },
        ]);
        // The copy is marked, so no agent session can be adopted or deleted from it.
        const database = new NodeSqlite.DatabaseSync(
          NodePath.join(destinationHome, "userdata", "statev2.sqlite"),
          { readOnly: true },
        );
        const marker = database
          .prepare("SELECT 1 FROM sqlite_master WHERE name = 'home_import_marker'")
          .all();
        database.close();
        expect(marker).toHaveLength(1);
        expect(copy.runtimeRequests).toMatchObject([
          { status: "cancelled", responseCapability: { type: "not_resumable" } },
        ]);
        expect(copy.subagents).toHaveLength(2);
        for (const task of copy.subagents) {
          expect(task).toMatchObject({
            status: "cancelled",
            nativeTaskRef: null,
            completionDelivery: { state: "disposed" },
          });
          expect(task.remoteChild).toBeUndefined();
        }
        expect(
          copy.turnItems.every(({ status }) => !["pending", "running", "waiting"].includes(status)),
        ).toBe(true);
        expect(copy.turnItems.find(({ type }) => type === "link_request")).toMatchObject({
          linkStatus: "cancelled",
        });
        expect(copy.checkpointScopes).toMatchObject([{ cwd: "/work/repo" }]);

        // A live fork still reads its deleted source; the other deleted thread is gone.
        expect((yield* store.getThread(deletedSource)).importedCopy).toBe(true);
        expect(yield* store.findThread(deleted)).toBeNull();
        expect(
          yield* sql`SELECT message.message_id FROM orchestration_v2_message_search AS search
            JOIN orchestration_v2_projection_messages AS message ON message.rowid = search.rowid
            WHERE orchestration_v2_message_search MATCH 'marmalade'`,
        ).toEqual([{ message_id: "message:prompt" }]);

        expect(
          yield* sql`SELECT workspace_root, auto_pull, scripts_json, tracked_folders_json
            FROM projection_projects ORDER BY project_id`,
        ).toEqual([
          {
            workspace_root: "/work/repo",
            auto_pull: 0,
            scripts_json: JSON.stringify([
              {
                id: "stop",
                name: "Stop",
                command: "./stop",
                icon: "configure",
                runOnWorktreeCreate: false,
              },
            ]),
            tracked_folders_json: JSON.stringify([{ path: "/work/other", name: "other" }]),
          },
          {
            workspace_root: path.join(destinationHome, "scratch"),
            auto_pull: 0,
            scripts_json: "[]",
            tracked_folders_json: "[]",
          },
        ]);
      }).pipe(onDatabase(databasePath));
      // Deleted rows must not linger in free pages.
      const bytes = Buffer.from(yield* fs.readFile(databasePath)).toString("latin1");
      expect(bytes).not.toContain("webhook-secret-value");

      expect((yield* fs.readDirectory(path.join(destinationState, "secrets"))).toSorted()).toEqual([
        "issue-tracker-linear-token.bin",
        "mcp-env-server-env-key.bin",
        "mcp-project-repo-server-env-key.bin",
        "provider-env-codex-key.bin",
        "source-control-github-token.bin",
      ]);
      expect((yield* fs.readDirectory(destinationState)).toSorted()).toEqual(
        expect.arrayContaining(["attachments", "keybindings.json", "settings.json", "themes"]),
      );
      for (const name of ["environment-id", "anonymous-id"]) {
        expect(yield* fs.exists(path.join(destinationState, name))).toBe(false);
      }
      const settings = decodeSparseServerSettings(
        JSON.parse(yield* fs.readFileString(path.join(destinationState, "settings.json"))),
      );
      expect(settings).toMatchObject({
        continueThreadsAfterServerUpdate: false,
        sidebarAutoSettleOnMerge: false,
        sidebarAutoSettleAfterDays: null,
        worktreeCleanup: { mode: "off" },
        worktreesDirectory: "",
        workflowsEnabled: false,
        guestSharingEnabled: false,
        defaultAutoPull: false,
        addProjectBaseDirectory: "/work",
      });

      const again = yield* run.pipe(Effect.flip);
      expect(again.message).toContain("already holds data");
    }).pipe(Effect.scoped, Effect.provide(layerFiles)),
  );

  it.live.each([
    { payload: '{"cwd":7}', carried: [{ status: "stopped" }], unreadableRows: 0 },
    // One that will not parse stays with the original, and the report counts it.
    { payload: "{broken", carried: [], unreadableRows: 1 },
  ])(
    "imports a home with an agent session stored as $payload",
    ({ payload, carried, unreadableRows }) =>
      Effect.gen(function* () {
        const { path, sourceHome, destinationState, run } = yield* withHomes();
        yield* SqlClient.SqlClient.use(
          (sql) => sql`UPDATE orchestration_v2_projection_provider_sessions
            SET payload_json = ${payload}`,
        ).pipe(onDatabase(path.join(sourceHome, "userdata", "statev2.sqlite")));

        expect(yield* run).toMatchObject({ threads: 5, unreadableRows });

        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const sessions = yield* sql`
            SELECT status FROM orchestration_v2_projection_provider_sessions`;
          expect(sessions).toEqual(carried);
        }).pipe(onDatabase(path.join(destinationState, "statev2.sqlite")));
      }).pipe(Effect.scoped, Effect.provide(layerFiles)),
  );

  it.live("copies settings with an invalid entry, and names it", () =>
    Effect.gen(function* () {
      const { fs, path, state, destinationState, run } = yield* withHomes();
      const valid = {
        addProjectBaseDirectory: "/work",
        mcpServers: { docs: { command: "npx", args: ["server"] } },
      };
      const invalid = {
        providerInstances: {
          work: { driver: "codex", displayName: 7 },
          " work ": { driver: "codex", displayName: "Other" },
        },
      };
      yield* fs.writeFileString(
        path.join(state, "settings.json"),
        JSON.stringify({
          ...valid,
          ...invalid,
          cloudSpeechCredentials: { openai: 5 },
          defaultAutoPull: true,
          projectSettingsOverrides: { project: 7 },
          projectSettingsWaiting: {
            project: {
              defaultAutoPull: true,
              defaultProjectScripts: [{ id: "tidy", runOnSettle: true }],
            },
          },
        }).replace('"openai":5', '"openai":98765432109876543210'),
      );

      const report = yield* run;

      expect(report.invalidSettings.toSorted()).toEqual([
        "cloudSpeechCredentials.openai",
        "projectSettingsOverrides.project",
        'providerInstances." work "',
        "providerInstances.work",
      ]);
      expect(report.skippedFiles).toEqual([]);
      const text = yield* fs.readFileString(path.join(destinationState, "settings.json"));
      expect(text).toContain("98765432109876543210");
      const copied = JSON.parse(text);
      expect(copied).toMatchObject({ ...valid, ...invalid, defaultAutoPull: false });
      // Used once the project's entry is corrected, so nothing in it may act by itself either.
      expect(copied.projectSettingsWaiting).toEqual({
        project: { defaultProjectScripts: [{ id: "tidy" }] },
      });
    }).pipe(Effect.scoped, Effect.provide(layerFiles)),
  );

  it.live("reads a database another process is writing without touching its files", () =>
    Effect.gen(function* () {
      const { fs, path, sourceHome, state, destinationState, run } = yield* withHomes();
      const database = path.join(state, "statev2.sqlite");
      // Another process, as SQLite shares one view of the WAL between connections within a process.
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const writer = yield* spawner.spawn(
        ChildProcess.make(yield* HostProcess.ExecutablePath, ["-e", WRITER, database], {
          stdin: "pipe",
        }),
      );
      yield* writer.stdout.pipe(Stream.take(1), Stream.runDrain);
      assert.isAbove(Number((yield* fs.stat(`${database}-wal`)).size), 0);

      const before = yield* fingerprint(sourceHome);
      yield* run;

      expect(yield* fingerprint(sourceHome)).toEqual(before);
      const titles = yield* Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql<{ title: string }>`SELECT title FROM projection_projects`,
      ).pipe(onDatabase(path.join(destinationState, "statev2.sqlite")));
      expect(titles.map(({ title }) => title)).toContain("Renamed while open");
    }).pipe(Effect.scoped, Effect.provide(layerFiles)),
  );

  it.live("refuses, leaving no database, when it cannot know the copy is complete and safe", () =>
    Effect.gen(function* () {
      const { fs, path, state, sourceHome, destinationHome, destinationState, run } =
        yield* withHomes();
      const database = path.join(state, "statev2.sqlite");
      const statement = (query: string) =>
        Effect.flatMap(SqlClient.SqlClient, (sql) => sql.unsafe(query).unprepared).pipe(
          onDatabase(database),
        );
      const refused = Effect.fn(function* (expected: string) {
        const error = yield* run.pipe(Effect.flip);
        expect(error.message).toContain(expected);
        expect(yield* fs.exists(path.join(destinationState, "statev2.sqlite"))).toBe(false);
        expect(
          (yield* fs.readDirectory(destinationState)).filter(
            (name) => !name.startsWith("server-owner.sqlite"),
          ),
        ).toEqual([]);
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* holdServerOwnershipLock(path.join(destinationState, "server-runtime.json"));
          yield* refused("already owns");
        }),
      );

      yield* statement(
        "INSERT INTO effect_sql_migrations (migration_id, name) VALUES (999999, 'FromTheFuture')",
      );
      yield* refused("999999_FromTheFuture");
      yield* statement("DELETE FROM effect_sql_migrations WHERE migration_id = 999999");

      yield* statement(`INSERT INTO projection_threads (thread_id, project_id, title, created_at, updated_at)
        VALUES ('v1', 'project:repo', 'Old', '2026-01-01', '2026-01-01')`);
      yield* refused("has not converted yet");

      for (const [from, to] of [
        [sourceHome, sourceHome],
        [sourceHome, path.join(sourceHome, "nested")],
        [path.join(destinationHome, "nested"), destinationHome],
      ] as const) {
        if (from !== sourceHome) {
          yield* fs.makeDirectory(path.join(from, "userdata"), { recursive: true });
          yield* fs.writeFileString(path.join(from, "userdata", "statev2.sqlite"), "");
        }
        const error = yield* importHome({ sourceHome: from, destinationHome: to }).pipe(
          Effect.flip,
        );
        expect(error.message).toContain("overlap");
      }
    }).pipe(Effect.scoped, Effect.provide(layerFiles)),
  );
});

it.effect("a migration's new table is left behind until it is listed as safe to carry", () =>
  Effect.gen(function* () {
    yield* runMigrations();
    // Left behind: work, access and pending deliveries that belong to the original's server.
    const left = (yield* listDataTables()).filter((name) => !CARRIED_TABLES.has(name)).toSorted();
    expect(left).toEqual([
      "auth_connect_devices",
      "auth_pairing_links",
      "auth_sessions",
      "layout_command_approvals",
      "orchestration_command_receipts",
      "orchestration_v2_command_receipts",
      "orchestration_v2_effect_outbox",
      "orchestration_v2_thread_launch_workflows",
      "peer_environment_links",
      "pending_settle_scripts",
      "projection_thread_sessions",
      "provider_auto_update_releases",
      "provider_session_runtime",
      "scheduled_task_webhook_deliveries",
      "scheduled_task_webhook_pending",
      "scheduled_task_webhook_relay_deliveries",
      "scheduled_task_webhook_replay_keys",
      "scheduled_tasks",
      "task_folders",
      "workflow_hooks",
      "workflow_mail",
      "workflow_marks",
      "workflow_opened_run_receipts",
      "workflow_pool_places",
      "workflow_run_references",
      "workflow_run_result_previews",
      "workflow_runs",
      "workflow_signals",
      "workflow_steps",
      "workflow_store",
      "workflow_triggers",
      "workflow_waits",
    ]);
  }).pipe(
    Effect.provide(Layer.merge(NodeSqliteClient.layer({ filename: ":memory:" }), layerFiles)),
  ),
);

it("names what it leaves out so that the spaces in a key show", () => {
  const folder = "/home/me/.original/folder";
  const { dropped } = rewriteImportedSettings(
    {
      providerInstances: { " codex ": { driver: "codex", config: { homePath: folder } } },
      projectSettingsOverrides: {
        " whole ": folder,
        " list ": { defaultProjectScripts: [folder] },
        " member ": { mcpServers: { "docs\u200b": folder } },
        " value ": { branchNameInstructions: folder },
      },
    },
    (text) => text.includes("/.original"),
  );
  expect(dropped).toEqual([
    'providerInstances." codex "',
    'projectSettingsOverrides." whole "',
    'projectSettingsOverrides." list ".defaultProjectScripts',
    'projectSettingsOverrides." member ".mcpServers."docs\\u200b"',
    'projectSettingsOverrides." value ".branchNameInstructions',
  ]);
});

it("rewrites settings so that nothing acts by itself or uses the source home", () => {
  const script = { id: "stop", name: "Stop", command: "./stop", runOnSettle: true };
  const { settings, dropped } = rewriteImportedSettings(
    {
      projectSettingsOverrides: {
        repo: {
          sidebarAutoSettleOnMerge: true,
          defaultAutoPull: true,
          worktreeCleanup: null,
          continueThreadsAfterServerUpdate: true,
          branchNamePrefix: "mine",
          defaultProjectScripts: [script],
        },
        invalid: ["kept"],
        dropped: ["/home/me/.original/folder"],
      },
      projectScriptOverrides: { repo: [script] },
      projectAutoPullOverrides: { repo: true },
      defaultProjectScripts: [script],
      previousWorktreesDirectories: ["/old"],
      addProjectBaseDirectory: "/home/me/.original/clones",
      providerInstances: {
        codex: { driver: "codex" },
        work: { driver: "codex", config: { homePath: "/home/me/.original/codex-work" } },
      },
    },
    (text) => text.includes("/.original"),
  );
  const { runOnSettle: _runOnSettle, ...quiet } = script;
  expect(settings).toMatchObject({
    projectSettingsOverrides: {
      repo: { branchNamePrefix: "mine", defaultProjectScripts: [quiet] },
    },
    projectScriptOverrides: { repo: [quiet] },
    defaultProjectScripts: [quiet],
    providerInstances: { codex: { driver: "codex" } },
  });
  expect(settings.projectSettingsOverrides).toEqual({
    repo: { branchNamePrefix: "mine", defaultProjectScripts: [quiet] },
    invalid: ["kept"],
  });
  expect(settings).not.toHaveProperty("providerInstances.work");
  expect(settings).not.toHaveProperty("projectAutoPullOverrides");
  expect(settings).not.toHaveProperty("previousWorktreesDirectories");
  expect(dropped).toEqual([
    "projectSettingsOverrides.dropped",
    "addProjectBaseDirectory",
    "providerInstances.work",
  ]);
});
