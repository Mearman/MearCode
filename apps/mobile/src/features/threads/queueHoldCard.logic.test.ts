import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mSource } from "gt-react-native";
import { describe, expect, it } from "vite-plus/test";

import { threadQueueHoldCard } from "./queueHoldCard.logic";

const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
const run = (ordinal: number, fields: object) => ({
  id: `run:${ordinal}`,
  ordinal,
  userMessageId: `message:${ordinal}`,
  providerInstanceId: "codex",
  modelSelection: { instanceId: "codex", model: "model" },
  requestedAt: now,
  startedAt: null,
  completedAt: null,
  ...fields,
});
const held = (ordinal: number, queueHoldCause = "stopped") =>
  run(ordinal, { status: "queued", queueHeld: true, queueHoldCause });
const stopped = run(1, { status: "interrupted", startedAt: now, completedAt: now });
const stoppedSetup = run(1, {
  status: "interrupted",
  workspacePreparation: { type: "worktree", baseRef: "main" },
});
const limited = run(1, {
  status: "failed",
  startedAt: now,
  completedAt: now,
  rootNodeId: "node:1",
});
const limitFailure = {
  type: "error",
  status: "failed",
  id: "limit",
  updatedAt: now,
  completedAt: now,
  runId: "run:1",
  nodeId: "node:1",
  ordinal: 1,
  failure: { class: "usage_limit", message: "limit", resetAt: null },
};

const environmentId = EnvironmentId.make("environment");
const threadId = ThreadId.make("thread");
const projection = (runs: ReadonlyArray<object>, turnItems: ReadonlyArray<object> = []) =>
  ({
    thread: {
      id: threadId,
      projectId: "project",
      providerInstanceId: "codex",
      modelSelection: { instanceId: "codex", model: "model" },
      runtimeMode: "full-access",
      interactionMode: "default",
      archivedAt: null,
      deletedAt: null,
      worktreePath: null,
      activeProviderThreadId: null,
    },
    runs,
    messages: [],
    turnItems,
    attempts: [],
    providerTurns: [],
    providerSessions: [],
    providerThreads: [],
    runtimeRequests: [],
  }) as unknown as ThreadStructure;
const serverConfig = (project: object = {}) =>
  ({
    environment: { capabilities: { queueWaitReasons: true } },
    settings: { providerInstances: {}, projectSettingsOverrides: { project } },
  }) as unknown as ServerConfig;

function shownCard(shown: ThreadStructure, config = serverConfig()) {
  const calls: Array<readonly [string, unknown]> = [];
  const record =
    (name: string) =>
    async ({ input }: { readonly input: unknown }) => {
      calls.push([name, input]);
      return AsyncResult.success(undefined);
    };
  const card = threadQueueHoldCard<never>({
    environmentId,
    projection: shown,
    serverConfig: config,
    workspaceMissing: false,
    canOperate: true,
    picks: { runtimeMode: "approval-required" },
    commands: {
      resumeQueue: record("resumeQueue"),
      retryWorkspacePreparation: record("retryWorkspacePreparation"),
      setRuntimeMode: record("setRuntimeMode"),
      setInteractionMode: record("setInteractionMode"),
      startTurn: record("startTurn"),
    },
    openProviderSettings: (settings) => calls.push(["openProviderSettings", settings]),
    newMessageId: () => MessageId.make("continuation"),
    resolve: mSource,
  });
  return { card, calls };
}

describe("the hold card of this client's queue", () => {
  it("says why an idle thread's queue is held and resumes it", async () => {
    const { card, calls } = shownCard(projection([stopped, held(2), held(3)]));
    expect(card?.title).toBe("Held after Stop · 2 messages waiting");
    expect(card?.button?.label).toBe("Resume queue");
    await card?.button?.press();
    expect(calls).toEqual([["resumeQueue", { threadId }]]);
  });

  it("offers Retry in place of a resume the server would refuse", async () => {
    const { card, calls } = shownCard(projection([stoppedSetup, held(2, "restart")]));
    expect(card).toMatchObject({
      title: "Held after a restart · 1 message waiting",
      hint: "The worktree has to be set up first",
      button: { label: "Retry worktree setup" },
    });
    await card?.button?.press();
    expect(calls).toEqual([["retryWorkspacePreparation", { threadId, runId: "run:1" }]]);
  });

  it("continues a thread at its usage limit with what the composer has picked", async () => {
    const { card, calls } = shownCard(
      projection([limited, run(2, { status: "queued" })], [limitFailure]),
    );
    expect(card?.title).toBe("Queue waiting for the usage limit · 1 message waiting");
    expect(card?.button?.label).toBe("Continue thread");
    await card?.button?.press();
    expect(calls).toMatchObject([
      ["setRuntimeMode", { threadId, runtimeMode: "approval-required" }],
      ["startTurn", { threadId, manualContinuationOfRunId: "run:1" }],
    ]);
  });

  it("opens the project's own provider settings where the project turned it off", async () => {
    const { card, calls } = shownCard(
      projection([stopped, held(2, "provider_disabled")]),
      serverConfig({ providerInstances: { codex: { enabled: false } } }),
    );
    expect(card?.button?.label).toBe("Open provider settings");
    await card?.button?.press();
    expect(calls).toEqual([
      ["openProviderSettings", { environmentId, instanceId: "codex", projectId: "project" }],
    ]);
  });
});
