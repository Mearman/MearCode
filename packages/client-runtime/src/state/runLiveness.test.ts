import { EnvironmentId, MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import { v2Projection, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { presentRunLiveness } from "./runLiveness.ts";
import { makeRunRecovery, runRecoveryChoices, selectRunRecovery } from "./runRecovery.ts";
import { resolveThreadListStatus } from "./threadStatus.ts";

const environmentId = EnvironmentId.make("environment-1");
const runId = RunId.make("run-1");
const since = "2026-03-09T10:00:00.000Z";
const thread = (
  runLiveness: Parameters<typeof presentRunLiveness>[0]["runLiveness"],
  status: "starting" | "running" | "failed" = "running",
) => ({
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  runtime: {
    status,
    activeRunId: status === "failed" ? null : runId,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: since,
  },
  ...(runLiveness === undefined ? {} : { runLiveness }),
});
const present = (input: ReturnType<typeof thread>) => presentRunLiveness(input, () => "10:00");

describe("run liveness", () => {
  it("shows a silent run as quiet with what was last seen", () => {
    const quiet = thread({ state: "quiet", since, lastSeen: { type: "reasoning" } });
    expect(resolveThreadListStatus(quiet)).toBe("quiet");
    expect(present(quiet)).toMatchObject({
      title: "The agent has been quiet since 10:00",
      description: "Last seen: thinking.",
    });
  });

  it("keeps a long command at work and names it", () => {
    const building = thread({
      state: "quiet",
      since,
      lastSeen: { type: "command_execution", label: "make all", running: true },
    });
    expect(resolveThreadListStatus(building)).toBe("working");
    expect(present(building)).toMatchObject({
      kind: "running_work",
      title: "Still running: make all",
    });
  });

  it("warns that a retry can repeat work only once the message was sent", () => {
    const hung = (phase: string) => thread({ state: "not_started", since, phase }, "starting");
    expect(resolveThreadListStatus(hung("session"))).toBe("not_started");
    expect(present(hung("session"))?.description).not.toContain("repeat work");
    expect(present(hung("prompt"))?.description).toContain("repeat work");
  });

  it("says nothing for a server that reports none, an unknown state, or an ended run", () => {
    expect(present(thread(undefined))).toBeNull();
    expect(present(thread({ state: "from-a-newer-server", since }))).toBeNull();
    const failed = thread({ state: "quiet", since }, "failed");
    expect(present(failed)).toBeNull();
    expect(resolveThreadListStatus(failed)).toBe("failed");
  });
});

describe("run recovery", () => {
  const threadId = v2Projection.thread.id;
  const ref = { environmentId, threadId };
  const base = v2Projection;
  const withRun = (status: "running" | "interrupted"): OrchestrationV2ThreadProjection => ({
    ...base,
    runs: [
      {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId: base.thread.providerInstanceId,
        modelSelection: base.thread.modelSelection,
        providerThreadId: null,
        userMessageId: MessageId.make("message-1"),
        rootNodeId: null,
        activeAttemptId: null,
        status,
        requestedAt: base.thread.createdAt,
        startedAt: null,
        completedAt: status === "running" ? null : base.thread.createdAt,
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
  });

  const recover = (endsOnStop: boolean) => {
    const registry = AtomRegistry.make();
    const projection = Atom.make<{ readonly projection: OrchestrationV2ThreadProjection } | null>({
      projection: withRun("running"),
    }).pipe(Atom.keepAlive);
    const calls: Array<string> = [];
    const accept = (name: string) => async (request: { readonly input: object }) => {
      calls.push(
        "modelSelection" in request.input && request.input.modelSelection !== undefined
          ? `${name}:other`
          : name,
      );
      return AsyncResult.success(undefined);
    };
    const recovery = makeRunRecovery({
      registry,
      projectionAtom: () => projection,
      queueAtom: () => Atom.make({ isHeld: true }),
      interruptTurn: async (request) => {
        const result = await accept("stop")(request);
        if (endsOnStop) registry.set(projection, { projection: withRun("interrupted") });
        return result;
      },
      setRuntimeMode: accept("runtime-mode"),
      setInteractionMode: accept("interaction-mode"),
      startTurn: accept("continue"),
      resumeQueue: accept("queue"),
      retryWorkspacePreparation: accept("prepare"),
      newMessageId: () => MessageId.make("message-2"),
      creationSource: "web",
      stopWait: "1 millis",
    });
    return { calls, recovery };
  };

  it("stops the run, continues it on the chosen provider, then lets the queue go on", async () => {
    const { calls, recovery } = recover(true);
    const result = await recovery.continueRun(ref, runId, {
      instanceId: ProviderInstanceId.make("claude"),
      model: "claude-model",
    });
    expect(result).toEqual({ status: "done" });
    expect(calls).toEqual(["stop", "continue:other", "queue"]);
  });

  it("starts nothing while the provider has not ended the turn", async () => {
    const { calls, recovery } = recover(false);
    expect(await recovery.continueRun(ref, runId, null)).toEqual({ status: "not_stopped" });
    expect(calls).toEqual(["stop"]);
  });

  it("offers only what the client may do, and no provider switch while the worktree is missing", () => {
    const row = {
      projectId: base.thread.projectId,
      providerInstanceId: base.thread.providerInstanceId,
      runtime: null,
      archivedAt: null,
      handoff: null,
      pendingBackgroundTasks: [],
      source: v2ThreadShell,
    };
    const choices = (projection: OrchestrationV2ThreadProjection, canOperate = true) =>
      runRecoveryChoices({
        thread: row,
        recovery: selectRunRecovery(projection),
        config: null,
        canOperate,
        canMoveThreads: true,
      });
    const running = withRun("running");
    expect(choices(running)).toMatchObject({ canRetry: true, canMove: true });
    expect(choices(running, false)).toEqual({ canRetry: false, providers: [], canMove: false });

    const preparing: OrchestrationV2ThreadProjection = {
      ...running,
      thread: { ...base.thread, worktreePath: null },
      runs: running.runs.map((run) => ({
        ...run,
        status: "preparing" as const,
        workspacePreparation: { type: "worktree" as const, baseRef: "main" },
      })),
    };
    expect(selectRunRecovery(preparing)).toMatchObject({ canContinue: true, needsWorktree: true });
  });
});
