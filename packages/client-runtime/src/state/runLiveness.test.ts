import { EnvironmentId, MessageId, RunId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { UNREADABLE_WORKTREE_PATH } from "@t3tools/contracts/unreadableFolder";
import type { ModelListSource } from "@t3tools/shared/listedModels";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import { v2Projection, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { presentRunLiveness } from "./runLiveness.ts";
import {
  makeRunRecovery,
  runRecoveryChoices,
  type RunRecoveryResult,
  selectRunRecovery,
  stopAndMove,
  threadCanRunAgain,
} from "./runRecovery.ts";
import type { AtomCommandResult } from "./runtime.ts";
import { isThreadWorking } from "./threadInbox.ts";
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
const present = (input: ReturnType<typeof thread>) =>
  presentRunLiveness(input, { time: () => "10:00", upcoming: () => "tomorrow at 08:00" });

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

  it("names the earlier step a start waits for, and warns of no repeat it cannot know of", () => {
    const behind = (type: string) =>
      present(
        thread(
          { state: "not_started", since, phase: "earlier_step", lastSeen: { type, running: true } },
          "starting",
        ),
      )?.description;
    expect(behind("provider-turn.interrupt")).toContain("Stopping earlier work");
    expect(behind("from-a-newer-server")).toContain("An earlier step");
    const failing = thread({ state: "not_started", since, phase: "retrying" }, "starting");
    expect(present(failing)?.description).toContain("keeps trying");
    for (const phase of [undefined, "from-a-newer-server"]) {
      const unknown = thread(
        { state: "not_started", since, ...(phase === undefined ? {} : { phase }) },
        "starting",
      );
      expect(present(unknown)?.description).not.toContain("repeat work");
    }
  });

  it("shows a start held by a limit as waiting, with the reset time", () => {
    const held = thread({ state: "usage_limit", since, resetAt: since }, "starting");
    expect(resolveThreadListStatus(held)).toBe("waiting");
    expect(present(held)?.title).toBe("Usage limit reached. Resets tomorrow at 08:00");
    expect(present(thread({ state: "waiting_slot", since }, "starting"))).toMatchObject({
      kind: "waiting_slot",
    });
  });

  it("takes only a run that somebody has to look at out of the working threads", () => {
    const working = (state: string) =>
      isThreadWorking({
        ...thread({ state, since }),
        latestRun: null,
        interactionMode: "default",
        hasActionableProposedPlan: false,
      });
    expect(["quiet", "not_started", "usage_limit", "waiting_slot"].map(working)).toEqual([
      false,
      false,
      true,
      true,
    ]);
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
  const withRun = (
    status: "preparing" | "running" | "interrupted" | "completed",
  ): OrchestrationV2ThreadProjection => ({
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
        completedAt: status === "running" || status === "preparing" ? null : base.thread.createdAt,
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
  });

  /** A run whose worktree was never made, before and after its Stop. */
  const withPreparation = (
    status: "preparing" | "interrupted",
  ): OrchestrationV2ThreadProjection => {
    const projection = withRun(status);
    return {
      ...projection,
      thread: { ...base.thread, worktreePath: null },
      runs: projection.runs.map((run) => ({
        ...run,
        workspacePreparation: { type: "worktree" as const, baseRef: "main" },
      })),
      turnItems: [
        {
          id: TurnItemId.make("item-preparation"),
          threadId,
          runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: status === "preparing" ? "running" : "interrupted",
          title: null,
          startedAt: null,
          completedAt: null,
          updatedAt: base.thread.createdAt,
          type: "command_execution",
          input: "Preparing workspace",
        },
      ],
    };
  };

  const recover = (
    endsAs: "interrupted" | "completed" | null,
    before = withRun("running"),
    after = endsAs === null ? before : withRun(endsAs),
  ) => {
    const registry = AtomRegistry.make();
    const projection = Atom.make<{ readonly projection: OrchestrationV2ThreadProjection } | null>({
      projection: before,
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
        if (endsAs !== null) registry.set(projection, { projection: after });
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
    const { calls, recovery } = recover("interrupted");
    const result = await recovery.continueRun(ref, runId, {
      instanceId: ProviderInstanceId.make("claude"),
      model: "claude-model",
    });
    expect(result).toEqual({ status: "done" });
    expect(calls).toEqual(["stop", "continue:other", "queue"]);
  });

  it("starts nothing while the provider has not ended the turn", async () => {
    const { calls, recovery } = recover(null);
    expect(await recovery.continueRun(ref, runId, null)).toEqual({ status: "not_stopped" });
    expect(calls).toEqual(["stop"]);
  });

  it("continues nothing when the turn finished before the Stop reached it", async () => {
    const { calls, recovery } = recover("completed");
    expect(await recovery.continueRun(ref, runId, null)).toEqual({ status: "done" });
    expect(calls).toEqual(["stop"]);
  });

  it("prepares the workspace again when the run stopped while preparing it", async () => {
    const { calls, recovery } = recover(
      "interrupted",
      withPreparation("preparing"),
      withPreparation("interrupted"),
    );
    expect(await recovery.continueRun(ref, runId, null)).toEqual({ status: "done" });
    expect(calls).toEqual(["stop", "prepare"]);
  });

  const provider = (instance: string): ServerProvider => ({
    instanceId: ProviderInstanceId.make(instance),
    driver: ProviderDriverKind.make(instance),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: since,
    slashCommands: [],
    skills: [],
    models: [{ slug: `${instance}-model`, name: instance, isCustom: false, capabilities: null }],
  });
  const other = "claudeAgent";
  const config: ModelListSource = {
    settings: DEFAULT_SERVER_SETTINGS,
    providers: [
      { ...provider("codex"), instanceId: base.thread.providerInstanceId },
      provider(other),
    ],
  };
  const choices = (
    projection: OrchestrationV2ThreadProjection,
    options: Partial<
      Pick<Parameters<typeof runRecoveryChoices>[0], "kind" | "canOperate" | "projectFolder">
    > = {},
  ) =>
    runRecoveryChoices({
      kind: "not_started",
      thread: {
        projectId: base.thread.projectId,
        providerInstanceId: base.thread.providerInstanceId,
        worktreePath: projection.thread.worktreePath,
        runtime: thread(undefined).runtime,
        archivedAt: null,
        handoff: null,
        pendingBackgroundTasks: [],
        source: v2ThreadShell,
      },
      recovery: selectRunRecovery(projection),
      projectFolder: "/work/shop",
      config,
      canOperate: true,
      canMoveThreads: true,
      ...options,
    });
  const offered = (result: ReturnType<typeof choices>) => ({
    ...result,
    providers: result.providers.map(({ modelSelection }) => modelSelection.model),
  });

  it("offers a retry, the other providers and a move, and none of them to a read-only client", () => {
    const running = withRun("running");
    expect(offered(choices(running))).toEqual({
      canRetry: true,
      providers: [`${other}-model`],
      canMove: true,
    });
    expect(choices(running, { canOperate: false })).toEqual({
      canRetry: false,
      providers: [],
      canMove: false,
    });
  });

  it("offers nothing that stops the run while the thread's settings cannot be read", () => {
    const running = withRun("running");
    const unreadable = { ...running, thread: { ...running.thread, unreadableFields: ["branch"] } };
    expect(choices(unreadable)).toEqual({ canRetry: false, providers: [], canMove: false });
  });

  it("offers nothing that stops a run in the project's folder while that cannot be read", () => {
    const running = withRun("running");
    const inFolder = (worktreePath: string | null) => ({
      ...running,
      thread: { ...running.thread, worktreePath },
    });
    const unreadable = { projectFolder: UNREADABLE_WORKTREE_PATH };
    expect(choices(inFolder(null), unreadable)).toEqual({
      canRetry: false,
      providers: [],
      canMove: false,
    });
    // A worktree of its own does not need the project's folder.
    expect(choices(inFolder("/work/tree"), unreadable)).toMatchObject({ canRetry: true });
  });

  it.each([
    ["the project's folder", { worktreePath: null }, "/work/shop", true],
    ["a project folder not known here", { worktreePath: null }, null, true],
    ["an unreadable project folder", { worktreePath: null }, UNREADABLE_WORKTREE_PATH, false],
    ["its own folder", { worktreePath: "/work/tree" }, UNREADABLE_WORKTREE_PATH, true],
    [
      "an unreadable setting",
      { worktreePath: null, unreadableFields: ["branch"] },
      "/work/shop",
      false,
    ],
  ] as const)("tells whether a thread can run again with %s", (_, thread, folder, expected) => {
    expect(threadCanRunAgain(thread, folder)).toBe(expected);
  });

  it("offers no retry where a person's own turn would skip what holds the task back", () => {
    for (const kind of ["usage_limit", "waiting_slot"] as const) {
      expect(offered(choices(withRun("running"), { kind }))).toEqual({
        canRetry: false,
        providers: [`${other}-model`],
        canMove: true,
      });
    }
  });

  it("offers only a retry of the setup while the worktree is missing", () => {
    expect(choices(withPreparation("preparing"))).toMatchObject({ canRetry: true, providers: [] });
  });

  it("offers no move while messages are queued, since a Stop holds them", () => {
    const running = withRun("running");
    const queued = running.runs.map((run) => ({
      ...run,
      id: RunId.make("run-2"),
      ordinal: 2,
      status: "queued" as const,
    }));
    expect(choices({ ...running, runs: [...running.runs, ...queued] })).toMatchObject({
      canRetry: true,
      canMove: false,
    });
  });

  describe("a move that has to stop the run first", () => {
    const failure = AsyncResult.failure(Cause.fail(new Error("The machine is offline.")));
    const move = async (
      ends: {
        readonly stopped?: RunRecoveryResult;
        readonly moved?: AtomCommandResult<unknown, unknown>;
      },
      dismissed: boolean,
    ) => {
      let open = true;
      const seen: Array<string> = [];
      await stopAndMove({
        stop: async () => {
          seen.push("stop");
          if (dismissed) open = false;
          return ends.stopped ?? { status: "done" };
        },
        start: async () => {
          seen.push("start");
          return ends.moved ?? AsyncResult.success(undefined);
        },
        isOpen: () => open,
        close: () => seen.push("close"),
        showInScreen: (reason) => seen.push(`screen: ${reason}`),
        showInApp: (reason) => seen.push(`app: ${reason}`),
        resolve: mSource,
      });
      return seen;
    };
    const notStopped = "The provider has not ended the turn yet. Try again once it has stopped.";

    it("shows its failure where the person is, in the screen or once that is gone", async () => {
      const stuck = { stopped: { status: "not_stopped" } } as const;
      expect(await move(stuck, false)).toEqual(["stop", `screen: ${notStopped}`]);
      expect(await move(stuck, true)).toEqual(["stop", `app: ${notStopped}`]);
      const offline = "The machine is offline.";
      expect(await move({ moved: failure }, false)).toEqual([
        "stop",
        "start",
        `screen: ${offline}`,
      ]);
      expect(await move({ moved: failure }, true)).toEqual(["stop", "start", `app: ${offline}`]);
    });

    it("closes only a screen that is still open", async () => {
      expect(await move({}, false)).toEqual(["stop", "start", "close"]);
      expect(await move({}, true)).toEqual(["stop", "start"]);
    });
  });
});
