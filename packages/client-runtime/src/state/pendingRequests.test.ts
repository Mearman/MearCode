import {
  CommandId,
  EnvironmentId,
  NodeId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  type OrchestrationV2GetPendingRequestsInput,
  type OrchestrationV2PendingRequests,
} from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { respondToThreadUserInput } from "../operations/commands.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type * as RpcSession from "../rpc/session.ts";
import {
  approvalDecisionOptions,
  fetchPendingRequests,
  pendingRequestsFromRead,
} from "./pendingRequests.ts";
import * as ThreadSnapshotLoader from "./threadSnapshotHttp.ts";

const threadId = ThreadId.make("thread-waiting");
const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");

const request = (id: string, kind: "command" | "user_input") => ({
  id: RuntimeRequestId.make(id),
  nodeId: NodeId.make(`node-${id}`),
  providerTurnId: null,
  nativeRequestRef: null,
  kind,
  status: "pending" as const,
  responseCapability: { type: "message" as const },
  createdAt: now,
  resolvedAt: null,
});

const base = (id: string) => ({
  id: TurnItemId.make(`item-${id}`),
  threadId,
  runId: null,
  nodeId: NodeId.make(`node-${id}`),
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "waiting" as const,
  title: null,
  startedAt: now,
  completedAt: null,
  updatedAt: now,
});

const question = {
  ...base("question"),
  type: "user_input_request" as const,
  requestId: RuntimeRequestId.make("question"),
  questions: [
    {
      id: "choice",
      header: "Choice",
      question: "Which one?",
      options: [{ label: "First", description: "The first one" }],
    },
  ],
};

const approval = (prompt: string) => ({
  ...base("approval"),
  type: "approval_request" as const,
  requestId: RuntimeRequestId.make("approval"),
  requestKind: "command" as const,
  prompt,
});

const read = (prompt: string, cut: boolean): OrchestrationV2PendingRequests => ({
  snapshotSequence: 1,
  runtimeRequests: [request("question", "user_input"), request("approval", "command")],
  turnItems: [question, approval(prompt)],
  cut: cut ? [RuntimeRequestId.make("approval")] : [],
});

/** A server that offers no thread stream: whatever is answered came from the request read. */
const makeSupervisor = Effect.fn("TestPendingRequests.makeSupervisor")(function* (input: {
  readonly reads: OrchestrationV2GetPendingRequestsInput[];
  readonly commands: OrchestrationV2Command[];
  readonly capability: boolean;
}) {
  const client = {
    [ORCHESTRATION_V2_WS_METHODS.getPendingRequests]: (
      requested: OrchestrationV2GetPendingRequestsInput,
    ) =>
      Effect.sync(() => {
        input.reads.push(requested);
        return requested.requestId === undefined ? read("rm", true) : read("rm -r build", false);
      }),
    [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
      Effect.sync(() => {
        input.commands.push(command);
        return { sequence: input.commands.length };
      }),
  } as unknown as WsRpcProtocolClient;
  const session = {
    client,
    initialConfig: Effect.succeed({
      environment: {
        capabilities: input.capability ? { pendingRequestsRead: true } : {},
      },
      threadSnapshotPagination: true,
    } as never),
  } as unknown as RpcSession.RpcSession;
  const connected: SupervisorConnectionState = {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    phase: "connected",
  };
  return EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: new PrimaryConnectionTarget({
      environmentId: EnvironmentId.make("environment-1"),
      label: "Test environment",
      httpBaseUrl: "https://environment.example.test",
      wsBaseUrl: "wss://environment.example.test",
    }),
    state: yield* SubscriptionRef.make(connected),
    session: yield* SubscriptionRef.make(Option.some(session)),
    prepared: yield* SubscriptionRef.make(Option.some({} as PreparedConnection)),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  });
});

/** The newest page of a stock server, holding the same two requests. */
const pageLoader = (loads: ThreadId[]) =>
  Layer.succeed(ThreadSnapshotLoader.ThreadSnapshotLoader, {
    load: (_prepared, requested) =>
      Effect.sync(() => {
        loads.push(requested);
        const page = read("rm -r build", false);
        return {
          _tag: "present" as const,
          snapshot: {
            snapshotSequence: page.snapshotSequence,
            projection: {
              runtimeRequests: page.runtimeRequests,
              turnItems: page.turnItems,
            },
          } as never,
        };
      }),
  });

const random = Layer.succeed(
  SecureRandom.SecureRandom,
  SecureRandom.make((size) => new Uint8Array(size)),
);

describe("pending requests without their thread", () => {
  it.effect("answers a question before any thread frame arrives", () => {
    const reads: OrchestrationV2GetPendingRequestsInput[] = [];
    const commands: OrchestrationV2Command[] = [];
    const emitted: OrchestrationV2PendingRequests[] = [];
    return Effect.gen(function* () {
      const supervisor = yield* makeSupervisor({ reads, commands, capability: true });
      const provide = Effect.provideService(
        EnvironmentSupervisor.EnvironmentSupervisor,
        supervisor,
      );
      const whole = yield* fetchPendingRequests(threadId, (value) =>
        Effect.sync(() => {
          emitted.push(value);
        }),
      ).pipe(provide);
      const requests = pendingRequestsFromRead(whole);
      yield* respondToThreadUserInput({
        commandId: CommandId.make("answer"),
        threadId,
        requestId: requests.userInputs[0]!.requestId,
        answers: { choice: "First" },
      }).pipe(provide);

      expect(commands).toEqual([
        {
          type: "runtime-request.respond",
          commandId: "answer",
          threadId,
          requestId: "question",
          answers: { choice: "First" },
        },
      ]);
      // Both requests show, and the cut approval cannot be accepted until it has loaded.
      const [cut] = pendingRequestsFromRead(emitted[0]!).approvals;
      const options = [{ decision: "accept" }, { decision: "decline" }];
      expect(approvalDecisionOptions(cut!, options)).toEqual([{ decision: "decline" }]);
      expect(requests.approvals).toHaveLength(1);
      expect(requests.userInputs).toHaveLength(1);
      expect(approvalDecisionOptions(requests.approvals[0]!, options)).toEqual(options);
      expect(requests.approvals[0]?.detail).toBe("rm -r build");
      expect(reads).toEqual([{ threadId }, { threadId, requestId: "approval" }]);
    }).pipe(Effect.provide(Layer.merge(random, pageLoader([]))));
  });

  it.effect("takes the newest page from a server without the read", () => {
    const reads: OrchestrationV2GetPendingRequestsInput[] = [];
    const loads: ThreadId[] = [];
    return Effect.gen(function* () {
      const supervisor = yield* makeSupervisor({ reads, commands: [], capability: false });
      const value = yield* fetchPendingRequests(threadId, () => Effect.void).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      );
      expect(reads).toEqual([]);
      expect(loads).toEqual([threadId]);
      expect(pendingRequestsFromRead(value).userInputs).toHaveLength(1);
      expect(pendingRequestsFromRead(value).approvals).toHaveLength(1);
    }).pipe(Effect.provide(pageLoader(loads)));
  });
});
