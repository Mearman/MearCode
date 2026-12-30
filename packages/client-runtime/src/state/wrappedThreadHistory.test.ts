import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { PrimaryConnectionTarget, type PreparedConnection } from "../connection/model.ts";
import { AVAILABLE_CONNECTION_STATE } from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type * as RpcSession from "../rpc/session.ts";
import { readWrappedThreadHistory } from "./wrappedThreadHistory.ts";

const at = (iso: string) => DateTime.makeUnsafe(iso);
const RUN_FROM = "2026-12-20T10:00:00.000Z";

const shell = (id: string, createdAt: string) => ({
  id,
  createdAt: at(createdAt),
  settledAt: null,
  latestUserAuthoredMessageAt: at(createdAt),
});

const message = (id: string, createdAt: string, over: Record<string, unknown> = {}) => ({
  id,
  role: "user",
  createdBy: "user",
  creationSource: "server",
  runId: null,
  text: "hello",
  createdAt: at(createdAt),
  ...over,
});

const records: Record<string, { runs: unknown[]; messages: unknown[] }> = {
  // Older than every stored run, as threads carried over from before runs are.
  old: {
    runs: [],
    messages: [
      message("a", "2026-10-15T10:00:00.000Z"),
      message("b", "2026-10-16T10:00:00.000Z", { createdBy: "agent" }),
      message("c", "2026-10-17T10:00:00.000Z", { scheduledTaskId: "task" }),
    ],
  },
  // Carried on after runs were stored.
  continued: {
    runs: [
      {
        id: "run",
        userMessageId: "00000000-0000-4000-8000-000000000000",
        requestedAt: at(RUN_FROM),
        startedAt: null,
        completedAt: null,
        providerInstanceId: "codex",
        modelSelection: { model: "model" },
      },
    ],
    messages: [
      message("d", "2026-11-01T10:00:00.000Z"),
      message("00000000-0000-4000-8000-000000000000", RUN_FROM, { runId: "run" }),
    ],
  },
  "import:elsewhere": {
    runs: [],
    messages: [
      message("e", "2026-09-01T10:00:00.000Z"),
      // The same session brought in twice, a block the agent added, and a prompt T3 Code stored.
      message("f", "2026-09-01T10:00:01.000Z"),
      message("g", "2026-09-02T10:00:00.000Z", { text: "<system-reminder>" }),
      message("h", "2026-10-15T10:00:05.000Z"),
    ],
  },
  "thread:import:copy": { runs: [], messages: [message("i", "2026-08-01T10:00:00.000Z")] },
};

const client = {
  [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: () =>
    Stream.make({
      kind: "snapshot",
      snapshot: {
        threads: [
          shell("old", "2026-10-15T09:00:00.000Z"),
          shell("continued", "2026-11-01T09:00:00.000Z"),
          shell("import:elsewhere", "2026-09-01T09:00:00.000Z"),
          shell("thread:import:copy", "2026-08-01T09:00:00.000Z"),
        ],
      },
    }),
  [ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot]: () => Effect.succeed({ threads: [] }),
  [ORCHESTRATION_V2_WS_METHODS.getThreadProjection]: (input: {
    readonly threadId: string;
    readonly fields: ReadonlyArray<string>;
  }) =>
    Effect.succeed({
      thread: { providerInstanceId: "codex", modelSelection: { model: "model" } },
      runs: input.fields.includes("runs") ? records[input.threadId]!.runs : [],
      messages: input.fields.includes("messages") ? records[input.threadId]!.messages : [],
      subagents: [],
      turnItems: [],
      visibleTurnItems: [],
    }),
} as unknown as WsRpcProtocolClient;

it.effect("counts prompts from before a machine stored runs", () =>
  Effect.gen(function* () {
    const session = {
      client,
      initialConfig: Effect.succeed({ providers: [], environment: { capabilities: {} } } as never),
    } as unknown as RpcSession.RpcSession;
    const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
      target: new PrimaryConnectionTarget({
        environmentId: EnvironmentId.make("environment-1"),
        label: "Test",
        httpBaseUrl: "https://environment.example.test",
        wsBaseUrl: "wss://environment.example.test",
      }),
      state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
      session: yield* SubscriptionRef.make(Option.some(session)),
      prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
      connect: Effect.void,
      disconnect: Effect.void,
      retryNow: Effect.void,
    });
    const history = yield* readWrappedThreadHistory().pipe(
      Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    );
    expect(history?.prompts.map(({ at }) => DateTime.formatIso(DateTime.makeUnsafe(at)))).toEqual([
      "2026-09-01T10:00:00.000Z",
      "2026-10-15T10:00:00.000Z",
      "2026-11-01T10:00:00.000Z",
      RUN_FROM,
    ]);
  }),
);
