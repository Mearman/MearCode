import {
  isLiveSubagentShell,
  isProviderNativeSubagentThread,
  type OrchestrationV2AppThread,
  type OrchestrationV2CheckpointScope,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { TaskFolder } from "@t3tools/contracts/workspaceFolders";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import type { ProjectionStoreV2, RestoreIsolationThread } from "./ProjectionStore.ts";
import type * as ProjectStore from "./ProjectStore.ts";

const UNFINISHED_RUN_STATUSES = new Set(["queued", "preparing", "starting", "running", "waiting"]);
// Failed stays out: errored sessions can keep streaming into the worktree.
const STOPPED_SUBAGENT_STATUSES = new Set(["completed", "interrupted", "cancelled"]);

export const SHARED_WORKSPACE_RESTORE_MESSAGE =
  "File restore requires an isolated worktree. This workspace may contain changes from another thread or a side chat. Rewind the conversation without restoring files instead, or delete side chats you no longer need.";

interface UnknownFolder {
  readonly owner: "thread" | "project";
  readonly title: string | null;
  readonly problem: "read" | "checked";
}

const unknownFolderRestoreMessage = ({ owner, title, problem }: UnknownFolder) =>
  `File restore needs to know that no other thread uses this folder, and the folder of ${title === null ? `another ${owner}` : `the ${owner} "${title}"`} cannot be ${problem}. Set that ${owner}'s folder again or delete the ${owner}, or rewind the conversation without restoring files instead.`;

/**
 * Why the files of a checkpoint cannot be restored, or null when no other thread uses the folder.
 * Checked at admission and at rollback: checkpoints restore whole checkouts, which may become shared.
 */
export const checkpointRestoreRefusal = Effect.fn("orchestrationV2.checkpointRestoreRefusal")(
  function* (
    thread: Pick<OrchestrationV2AppThread, "id" | "worktreePath">,
    scope: Pick<OrchestrationV2CheckpointScope, "cwd">,
    /** The task folder the thread works in: a file restore reaches its repository worktrees too. */
    taskFolder: Pick<TaskFolder, "repositories"> | null,
    dependencies: {
      readonly fileSystem: FileSystem.FileSystem;
      readonly projections: ProjectionStoreV2["Service"];
      readonly projects: ProjectStore.ProjectStoreV2["Service"];
      readonly path: Path.Path;
    },
  ) {
    const { fileSystem, projections, projects, path } = dependencies;
    const contains = (parent: string, child: string) => {
      const relative = path.relative(parent, child);
      return (
        relative === "" ||
        (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`))
      );
    };
    const worktreePath = thread.worktreePath;
    let shared = worktreePath == null;
    let unknown: UnknownFolder | undefined;
    if (!shared && worktreePath !== null) {
      // Storage cleanup may have removed the worktree; rollback recreates it.
      const resolve = Effect.fnUntraced(function* (target: string) {
        let cursor = path.resolve(target);
        const trailing: Array<string> = [];
        for (;;) {
          const resolved = yield* fileSystem.realPath(cursor).pipe(
            Effect.catchIf(
              (error) => error.reason._tag === "NotFound",
              (_error) => Effect.succeed(null),
            ),
          );
          if (resolved !== null) {
            return trailing.length === 0 ? resolved : path.join(resolved, ...trailing.toReversed());
          }
          const parent = path.dirname(cursor);
          if (parent === cursor) {
            return trailing.length === 0 ? cursor : path.join(cursor, ...trailing.toReversed());
          }
          trailing.push(path.basename(cursor));
          cursor = parent;
        }
      });
      const cwd = yield* resolve(scope.cwd);
      const worktreeCwd = yield* resolve(worktreePath);
      shared = cwd !== worktreeCwd;
      if (!shared) {
        const restored = [
          cwd,
          ...(yield* Effect.forEach(taskFolder?.repositories ?? [], (repository) =>
            resolve(repository.worktreePath),
          )),
        ];
        // Only threads in this exact worktree can be exempt below, so only they need full shells.
        const { threads, peers } = yield* projections.getRestoreIsolationThreads(
          thread.id,
          worktreePath,
        );
        const scopeCwds = yield* projections.getCheckpointScopeCwds();
        const threadsById = new Map(threads.map((candidate) => [candidate.id, candidate]));
        const peersById = new Map(peers.map((peer) => [peer.id, peer]));
        const subagentAncestors = (candidate: RestoreIsolationThread) => {
          const ancestors: OrchestrationV2AppThread["id"][] = [];
          const seen = new Set<string>();
          let current: RestoreIsolationThread | undefined = candidate;
          while (current !== undefined && !seen.has(current.id)) {
            seen.add(current.id);
            if (current.lineage.relationshipToParent !== "subagent") return undefined;
            const parentId: OrchestrationV2AppThread["id"] | null = current.lineage.parentThreadId;
            if (parentId === null) return undefined;
            ancestors.push(parentId);
            if (parentId === thread.id) return ancestors;
            current = threadsById.get(parentId);
          }
          return undefined;
        };
        const ancestorProviders = new Map<
          OrchestrationV2AppThread["id"],
          ReadonlyArray<OrchestrationV2ProviderThread>
        >();
        const isStoppedPeer = Effect.fnUntraced(function* (
          otherThread: OrchestrationV2ThreadShell,
          ancestors: ReadonlyArray<OrchestrationV2AppThread["id"]> | undefined,
        ) {
          // An idle side chat that only answered questions never touched the shared worktree.
          if (otherThread.lineage.sideChat === true && otherThread.activeRunId === null) {
            const { turnItems } = yield* projections.getThreadRecords(
              otherThread.id,
              ["turnItems"],
              {
                turnItemTypes: ["command_execution", "file_change", "dynamic_tool"],
              },
            );
            if (turnItems.length === 0) return true;
          }
          // Only a stopped subagent in this worktree needs its runs.
          const runs =
            otherThread.activeRunId === null
              ? (yield* projections.getCheckpointContext(otherThread.id)).runs
              : [];
          const nativeSubagent = isProviderNativeSubagentThread(otherThread);
          // Native children can be runless; their completion lives on the parent's task record.
          if (!(
            (STOPPED_SUBAGENT_STATUSES.has(otherThread.status) ||
              (nativeSubagent && otherThread.status === "idle" && runs.length === 0)) &&
            otherThread.activeRunId === null &&
            !isLiveSubagentShell(otherThread) &&
            ancestors !== undefined &&
            !runs.some((run) => UNFINISHED_RUN_STATUSES.has(run.status)) &&
            otherThread.lineage.parentThreadId !== null &&
            otherThread.forkedFrom?.type === "node"
          )) {
            return false;
          }
          const taskNodeId = otherThread.forkedFrom.nodeId;
          const { subagents } = yield* projections.getThreadRecords(
            otherThread.lineage.parentThreadId,
            ["subagents"],
            { subagentIds: [taskNodeId] },
          );
          const task = subagents.find(
            (candidate) =>
              candidate.id === taskNodeId && candidate.childThreadId === otherThread.id,
          );
          if (
            task === undefined ||
            !STOPPED_SUBAGENT_STATUSES.has(task.status) ||
            task.origin !== (nativeSubagent ? "provider_native" : "app_owned")
          ) {
            return false;
          }
          if (!nativeSubagent && task.status === "completed") return true;
          // Runless shells omit background work, and a stop can leave tool work unsettled;
          // inspect the raw records before restoring files.
          const { providerThreads, turnItems } = yield* projections.getThreadRecords(
            otherThread.id,
            ["providerThreads", "turnItems"],
            {
              turnItemTypes: ["command_execution", "file_change", "dynamic_tool", "subagent"],
              turnItemStatuses: ["pending", "running", "waiting"],
            },
          );
          if (
            turnItems.length > 0 ||
            providerThreads.some(
              (providerThread) =>
                providerThread.status === "active" ||
                (providerThread.pendingBackgroundTasks?.length ?? 0) > 0,
            )
          ) {
            return false;
          }
          // Claude can keep a child's unattributed background commands on an ancestor session.
          for (const ancestorId of ancestors) {
            let providers = ancestorProviders.get(ancestorId);
            if (providers === undefined) {
              const records = yield* projections.getThreadRecords(ancestorId, ["providerThreads"]);
              providers = records.providerThreads;
              ancestorProviders.set(ancestorId, providers);
            }
            if (
              providers.some(
                (provider) =>
                  provider.providerInstanceId === task.providerInstanceId &&
                  (provider.pendingBackgroundTasks?.length ?? 0) > 0,
              )
            ) {
              return false;
            }
          }
          return true;
        });
        const checkedPaths = new Set<string>();
        const threadsProjects = new Map<
          RestoreIsolationThread["projectId"],
          ProjectStore.ProjectRow | null
        >();
        const sessionCwds = yield* projections.getLiveSessionCwds();
        for (const otherThread of threads) {
          if (otherThread.id === thread.id) continue;
          const peer =
            otherThread.worktreePath === worktreePath ? peersById.get(otherThread.id) : undefined;
          if (peer !== undefined && (yield* isStoppedPeer(peer, subagentAncestors(otherThread)))) {
            continue;
          }
          // It might be this folder. A thread that surely uses it still gives the better reason.
          const ownThread = { owner: "thread", title: otherThread.title } as const;
          if (otherThread.folder === "unreadable") unknown ??= { ...ownThread, problem: "read" };
          const paths: Array<Omit<UnknownFolder, "problem"> & { readonly cwd: string }> = [
            otherThread.folder === "unreadable" ? null : otherThread.worktreePath,
            ...(scopeCwds.get(otherThread.id) ?? []).map((scope) => scope.cwd),
            // Errored sessions can still stream. Shared sessions retain another thread's opening cwd;
            // turn worktrees and project roots are already covered here.
            ...(sessionCwds.get(otherThread.id) ?? []).map((session) => session.cwd),
          ].flatMap((cwd) => (cwd === null ? [] : [{ cwd, ...ownThread }]));
          if (otherThread.worktreePath === null && otherThread.folder === "readable") {
            let project = threadsProjects.get(otherThread.projectId);
            if (project === undefined) {
              project = Option.getOrNull(
                yield* projects.get(otherThread.projectId, { includeDeleted: true }),
              );
              threadsProjects.set(otherThread.projectId, project);
            }
            if (project === null) return SHARED_WORKSPACE_RESTORE_MESSAGE;
            const isUnreadable = (field: string) => project.unreadableFields?.includes(field);
            const itsProject = {
              owner: "project",
              title: isUnreadable("title") ? null : project.title,
            } as const;
            if (isUnreadable("workspaceRoot")) unknown ??= { ...itsProject, problem: "read" };
            else paths.push({ cwd: project.workspaceRoot, ...itsProject });
          }
          for (const { cwd: candidate, owner, title } of paths) {
            if (checkedPaths.has(candidate)) continue;
            checkedPaths.add(candidate);
            const otherCwd = yield* resolve(candidate).pipe(
              // A path that the system refuses says nothing about which folder it stands for.
              Effect.catchTags({ PlatformError: () => Effect.succeed(null) }),
            );
            if (otherCwd === null) {
              // Only a thread that was read in part comes with its title.
              const titles =
                unknown === undefined && owner === "thread" && title === null
                  ? yield* projections.getThreadTitles([otherThread.id])
                  : {};
              unknown ??= {
                owner,
                title: titles[otherThread.id] ?? title,
                problem: "checked",
              };
              continue;
            }
            if (
              restored.some((folder) => contains(folder, otherCwd) || contains(otherCwd, folder))
            ) {
              shared = true;
              break;
            }
          }
          if (shared) break;
        }
      }
    }
    if (shared) return SHARED_WORKSPACE_RESTORE_MESSAGE;
    return unknown === undefined ? null : unknownFolderRestoreMessage(unknown);
  },
);
