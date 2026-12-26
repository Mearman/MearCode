import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  OrchestratorMcpThreadMoved,
} from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import { idleThreadProjection, liveThreadShell } from "./McpToolAccess.testkit.ts";
import { assertTargetWithinLimits, readThread } from "./threadAccess.ts";

const bareId = ThreadId.make("5d0b4a3e-8c1f-4a52-9d37-2f6c7e1b9a04");
const claudeCode: McpInvocationContext.McpClientCaller = {
  sessionId: "thread-access",
  label: "Claude Code",
  access: "full-access",
};
const client: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment:thread-access"),
  requestNamespace: "client:thread-access",
  thread: undefined,
  client: claudeCode,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const linksHint =
  "Thread ids belong to one environment: for a thread on a linked one, find it with `t3_environment_links` and pass its `environmentId` to a tool that takes one.";

const makeThreadsLayer = () => {
  const layerDatabase = SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer));
  const layerOrchestrator = Layer.mergeAll(
    layerDatabase,
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer), Layer.provide(layerDatabase)),
    ProviderReplayHarness.layerWithRegistry(
      { name: "thread-access" },
      ProviderAdapterRegistry.layerFromAdapters([]),
      { databaseLayer: layerDatabase, runEffectWorker: false },
    ),
  );
  return ThreadManagement.layer.pipe(
    Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
    Layer.provideMerge(Layer.merge(layerOrchestrator, ServerSettings.layerTest())),
  );
};

const readBare = (
  existing: ReadonlyArray<ThreadId>,
  scope: McpInvocationContext.McpInvocationScope = client,
  threadId: ThreadId = bareId,
) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    for (const [index, id] of existing.entries()) {
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`create:${index}:${id}`),
        threadId: id,
        projectId: ProjectId.make("project:thread-access"),
        title: id,
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
    }
    return yield* readThread(threadId).pipe(Effect.flip);
  }).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provide(makeThreadsLayer()),
  );

it.effect("points a bare uuid at the mcp: thread it belongs to", () =>
  Effect.gen(function* () {
    const error = yield* readBare([ThreadId.make(`mcp:${bareId}`)]);

    expect(error.code).toBe("thread_not_found");
    expect(error.message).toBe(
      `The thread was not found. Did you mean \`mcp:${bareId}\`? ${linksHint}`,
    );
  }),
);

it.effect("points an attached thread's thread_ context id at the thread it names", () =>
  Effect.gen(function* () {
    const error = yield* readBare([bareId], client, ThreadId.make(`thread_${bareId}`));

    expect(error.code).toBe("thread_not_found");
    expect(error.message).toBe(
      `The thread was not found. Did you mean \`${bareId}\`? ${linksHint}`,
    );
  }),
);

it.effect("identifies the target and effective caller ceiling when a thread write is refused", () =>
  Effect.gen(function* () {
    for (const [runtimeMode, interactionMode, code] of [
      ["approval-required", "default", "runtime_mode_escalation_denied"],
      ["full-access", "plan", "interaction_mode_escalation_denied"],
      ["approval-required", "plan", "runtime_mode_escalation_denied"],
    ] as const) {
      const target = liveThreadShell(bareId, { runtimeMode: "full-access" });
      const error = yield* assertTargetWithinLimits({ runtimeMode, interactionMode }, target).pipe(
        Effect.flip,
      );

      expect(error.code).toBe(code);
      expect(error.message).toContain(bareId);
      expect(error.message).toContain("full-access/default");
      expect(error.message).toContain(`${runtimeMode}/${interactionMode}`);
      expect(error.message).not.toMatch(/child|parent mode/i);
    }
  }),
);

it.effect("tells callers when an environmentId was passed as threadId", () =>
  Effect.gen(function* () {
    const error = yield* readBare([], client, ThreadId.make(client.environmentId));

    expect(error.code).toBe("thread_not_found");
    expect(error.message).toContain("this environment's id, not a thread id");
    expect(error.message).toContain("t3-thread://v2/<environmentId>/<threadId>");
    expect(error.message).not.toContain("t3_environment_links");
  }),
);

const here = EnvironmentId.make("environment-here");
const box = EnvironmentId.make("environment-box");
const attic = EnvironmentId.make("environment-attic");
const supervisedId = ThreadId.make("thread:supervised");
const openId = ThreadId.make("thread:open");
const fullAccessId = ThreadId.make("thread:full-access");
const encodedId = ThreadId.make("thread:with space");
const departedId = ThreadId.make("thread:departed");
const departedFullAccessId = ThreadId.make("thread:departed-full-access");
const lostId = ThreadId.make("thread:departed-to-an-unreachable-machine");
const there = ThreadId.make("thread:there");
const chainedThere = ThreadId.make("thread:chained-there");
const furtherId = ThreadId.make("thread:further");

const link = (environmentId: EnvironmentId, threadId: string) =>
  `t3-thread://v2/${environmentId}/${threadId}`;

const Ran = Schema.Struct({ ran: Schema.String, moved: OrchestratorMcpThreadMoved });
const probeFields = {
  success: Ran,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagement.ThreadManagementService,
  ],
};
const targeted = {
  ...probeFields,
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    targetThreadId: Schema.optional(ThreadId),
    clientRequestId: Schema.optional(Schema.String),
  }),
};
const local = {
  ...probeFields,
  parameters: Schema.Struct({ threadId: Schema.optional(ThreadId) }),
};
const LinkProbeToolkit = Toolkit.make(
  Tool.make("reads", targeted),
  Tool.make("reads_latest", targeted),
  Tool.make("writes", targeted),
  Tool.make("writes_owner_work", targeted),
  Tool.make("writes_with_capability", targeted),
  Tool.make("writes_threads", targeted),
  Tool.make("starts_threads", targeted),
  Tool.make("writes_environment", targeted),
  Tool.make("either_write", targeted),
  Tool.make("after_forwarding", targeted),
  Tool.make("acts_as_caller", local).annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
  Tool.make("local_only", local),
);

const ranWith = (input: {
  threadId?: ThreadId | undefined;
  targetThreadId?: ThreadId | undefined;
}) =>
  Effect.succeed({
    ran: `here ${input.threadId}${input.targetThreadId === undefined ? "" : ` ${input.targetThreadId}`}`,
  });

const layerThreads = () => {
  const base = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "t3-mcp-thread-links-",
    name: "mcp-thread-links",
    environmentDescriptor: descriptorOf(here, "Here"),
  });
  const epoch = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
  const seed = Layer.effectDiscard(
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const departed = (threadId: ThreadId, environmentId: EnvironmentId, label: string) => ({
        handoff: {
          state: "departed" as const,
          handoffId: `handoff:${threadId}`,
          environmentId,
          label,
          threadId: there,
        },
      });
      for (const [threadId, runtimeMode, extra] of [
        [supervisedId, "approval-required", {}],
        [openId, "approval-required", {}],
        [fullAccessId, "full-access", {}],
        [encodedId, "approval-required", {}],
        [departedId, "approval-required", departed(departedId, box, "Box")],
        [departedFullAccessId, "full-access", departed(departedFullAccessId, box, "Box")],
        [lostId, "approval-required", departed(lostId, attic, "Attic")],
      ] as const) {
        const shell = liveThreadShell(threadId, { runtimeMode });
        yield* projections.apply({
          id: EventId.make(`thread:${threadId}`),
          type: "thread.created",
          threadId,
          occurredAt: epoch,
          payload: { ...idleThreadProjection(shell).thread, ...extra },
        });
      }
      yield* projections.apply({
        id: EventId.make("run:supervised"),
        type: "run.updated",
        threadId: supervisedId,
        runId: RunId.make("run:supervised"),
        occurredAt: epoch,
        payload: {
          id: RunId.make("run:supervised"),
          threadId: supervisedId,
          ordinal: 1,
          providerInstanceId: ProviderInstanceId.make("codex"),
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
          providerThreadId: null,
          userMessageId: MessageId.make("msg:supervised"),
          rootNodeId: null,
          activeAttemptId: null,
          status: "running",
          requestedAt: epoch,
          startedAt: epoch,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
    }),
  );
  return seed.pipe(Layer.provideMerge(base));
};

// Stands in for the linked environments: `attic` is unreachable, and `there` on `box` can say it
// moved again, to `attic` or back to where it started.
const makeLinkServer = (movedAgain?: Record<string, unknown>) => {
  const threads = layerThreads();
  const layerPeerClient = Layer.succeed(
    PeerMcpClient.PeerMcpClient,
    PeerMcpClient.PeerMcpClient.of({
      upload: () => Effect.die("unused"),
      call: (input) =>
        input.environmentId === attic
          ? Effect.fail(
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: "Attic did not answer.",
              }),
            )
          : // oxlint-disable-next-line t3code/no-inline-schema-compile -- each tool call carries its own response schema
            Schema.decodeEffect(input.success)({
              ran: `${input.environmentId} ${(input.arguments as { threadId?: string }).threadId}`,
              ...((input.arguments as { threadId?: string }).threadId === there ? movedAgain : {}),
            }).pipe(Effect.orDie),
    }),
  );
  return McpHttpServer.toolkitRegistration(
    LinkProbeToolkit,
    McpToolAccess.toLayer(LinkProbeToolkit, {
      reads: McpToolAccess.reads(ranWith),
      reads_latest: McpToolAccess.readsLatest(ranWith),
      writes: McpToolAccess.writes(ranWith),
      writes_owner_work: McpToolAccess.writesOwnerWork("run probes", ranWith),
      writes_with_capability: McpToolAccess.writesWithCapability(ranWith),
      writes_threads: McpToolAccess.writesThreads(
        (input) => [input.threadId, input.targetThreadId],
        ranWith,
      ),
      starts_threads: McpToolAccess.startsThreads(() => ({}), ranWith, "stamped"),
      writes_environment: McpToolAccess.writesEnvironment(ranWith),
      either_write: McpToolAccess.either(
        () => false,
        McpToolAccess.reads(ranWith),
        McpToolAccess.writes(ranWith),
      ),
      after_forwarding: McpToolAccess.afterForwarding(
        McpToolAccess.writes(ranWith),
        (_input, _environmentId, result) => Effect.succeed(result),
      ),
      acts_as_caller: McpToolAccess.actsAsCaller(ranWith),
      local_only: McpToolAccess.writesThreads((input) => [input.threadId], ranWith),
    }),
  ).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(
      PeerForwarding.layer.pipe(Layer.provide(layerPeerClient), Layer.provide(threads)),
    ),
    Layer.provideMerge(threads),
  );
};

const agent: McpInvocationContext.McpInvocationScope = {
  environmentId: here,
  requestNamespace: "provider:supervised",
  thread: {
    threadId: supervisedId,
    providerSessionId: "provider:supervised",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
};
const peer: McpInvocationContext.McpInvocationScope = {
  ...client,
  environmentId: here,
  client: { ...claudeCode, linked: true, access: "approval-required" },
};

const outsideClient: McpInvocationContext.McpInvocationScope = { ...client, environmentId: here };

/** The probe of each declaration that changes something, and a caller that may use it. */
const writeProbes = {
  writes: ["writes", outsideClient],
  writesOwnerWork: ["writes_owner_work", outsideClient],
  writesWithCapability: ["writes_with_capability", outsideClient],
  writesThreads: ["writes_threads", outsideClient],
  startsThreads: ["starts_threads", outsideClient],
  writesEnvironment: ["writes_environment", outsideClient],
  either: ["either_write", outsideClient],
  afterForwarding: ["after_forwarding", outsideClient],
  actsAsCaller: ["acts_as_caller", agent],
} as const;

const decodeReply = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      ran: Schema.optional(Schema.String),
      code: Schema.optional(Schema.String),
      message: Schema.optional(Schema.String),
      moved: OrchestratorMcpThreadMoved,
    }),
  ),
);

const call = (
  tool: string,
  args: Record<string, unknown>,
  scope: McpInvocationContext.McpInvocationScope = agent,
) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name: tool, arguments: args })),
    Effect.flatMap(({ content }) =>
      decodeReply(content.map((part) => (part.type === "text" ? part.text : "")).join("")),
    ),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(
      McpSchema.McpServerClient,
      McpSchema.McpServerClient.of({
        clientId: 1,
        protocolVersion: "2025-06-18",
        clientCapabilities: {},
        clientInfo: { name: "mcp-test", version: "1" },
        initializePayload: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "mcp-test", version: "1" },
        },
        getClient: Effect.die("unused"),
      }),
    ),
  );

it.layer(makeLinkServer())("thread links", (it) => {
  it.effect("refuses a link to a thread the caller may not change, exactly as its id", () =>
    Effect.gen(function* () {
      for (const tool of ["writes_threads", "local_only"]) {
        const byId = yield* call(tool, { threadId: fullAccessId });
        const byLink = yield* call(tool, { threadId: link(here, fullAccessId) });
        expect(byId.code).toBe("runtime_mode_escalation_denied");
        expect(byLink).toEqual(byId);
      }
      const byTarget = yield* call("writes_threads", {
        targetThreadId: link(here, fullAccessId),
      });
      expect(byTarget.code).toBe("runtime_mode_escalation_denied");
    }),
  );

  it.effect.each([
    link(here, openId),
    `[Open thread](${link(here, openId)})`,
    `<${link(here, openId)}>`,
    `t3-thread://v1/${openId}`,
    `https://app.t3.codes/threads/${here}/thread%3Aopen`,
  ])("takes %s as the id it names", (threadId) =>
    Effect.gen(function* () {
      expect((yield* call("local_only", { threadId })).ran).toBe(`here ${openId}`);
    }),
  );

  it.effect("takes a percent-encoded link as the decoded id it is stored under", () =>
    Effect.gen(function* () {
      const reply = yield* call("reads", { threadId: link(here, "thread:with%20space") });
      expect(reply.ran).toBe(`here ${encodedId}`);
    }),
  );

  it.effect("routes a link to another machine there, checked like its environmentId", () =>
    Effect.gen(function* () {
      for (const tool of ["reads", "writes_threads"]) {
        expect((yield* call(tool, { threadId: link(box, openId) })).ran).toBe(`${box} ${openId}`);
        const byId = yield* call(tool, { environmentId: box, threadId: openId }, peer);
        const byLink = yield* call(tool, { threadId: link(box, openId) }, peer);
        expect(byId.code).toBe("capability_denied");
        expect(byLink).toEqual(byId);
      }
    }),
  );

  it.effect.each([
    ["writes_threads", { environmentId: here, threadId: link(box, openId) }],
    ["writes_threads", { threadId: link(box, openId), targetThreadId: link(here, openId) }],
    ["local_only", { threadId: link(box, openId) }],
  ] as const)("does nothing when %s is given %o", ([tool, args]) =>
    Effect.gen(function* () {
      expect((yield* call(tool, args)).code).toBe("invalid_request");
    }),
  );

  it.effect.each([departedId, link(here, departedId)])(
    "reads a moved thread named %s where it went, and says so",
    (threadId) =>
      Effect.gen(function* () {
        const reply = yield* call("reads", { threadId });
        expect(reply.ran).toBe(`${box} ${there}`);
        expect(reply.moved).toMatchObject({ environmentId: box, threadId: there, followed: true });
      }),
  );

  it.effect("answers from the copy left behind when the destination cannot be read", () =>
    Effect.gen(function* () {
      const reply = yield* call("reads", { threadId: lostId });
      expect(reply.ran).toBe(`here ${lostId}`);
      expect(reply.moved).toMatchObject({ environmentId: attic, threadId: there, followed: false });
      expect(reply.moved?.note).toContain("Attic did not answer.");
    }),
  );

  it.effect("does not use this environment's links to follow for a linked caller", () =>
    Effect.gen(function* () {
      const reply = yield* call("reads", { threadId: departedId }, peer);
      expect(reply.ran).toBe(`here ${departedId}`);
      expect(reply.moved).toMatchObject({ environmentId: box, followed: false });
    }),
  );

  it("probes every declaration that changes something", () => {
    const others = ["Declaration", "HandlersLayer", "toLayer"];
    expect(
      Object.keys(McpToolAccess)
        .filter((name) => !name.startsWith("reads") && !others.includes(name))
        .toSorted(),
    ).toEqual(Object.keys(writeProbes).toSorted());
  });

  it.effect.each([...Object.values(writeProbes), ["local_only", outsideClient] as const])(
    "refuses %s on a moved thread with the link to where it went",
    ([tool, scope]) =>
      Effect.gen(function* () {
        const reply = yield* call(tool, { threadId: departedId }, scope);
        expect(reply).toMatchObject({ code: "thread_not_sendable" });
        expect(reply.message).toContain(`moved to Box`);
        expect(reply.message).toContain(`<${link(box, there)}>`);
        expect(yield* call(tool, { threadId: openId }, scope)).toEqual({ ran: `here ${openId}` });
      }),
  );

  it.effect("refuses a write whose second thread moved", () =>
    Effect.gen(function* () {
      const reply = yield* call("writes_threads", {
        threadId: openId,
        targetThreadId: departedId,
      });
      expect(reply.code).toBe("thread_not_sendable");
      expect(reply.message).toContain(link(box, there));
    }),
  );

  it.effect("points a retry at the destination, where its first call may have gone with it", () =>
    Effect.gen(function* () {
      const args = { threadId: departedId };
      expect((yield* call("writes_threads", args)).message).not.toContain("clientRequestId");
      expect(
        (yield* call("writes_threads", { ...args, clientRequestId: "again" })).message,
      ).toContain("clientRequestId");
    }),
  );

  it.effect("checks a caller before telling it where a thread went", () =>
    Effect.gen(function* () {
      const readOnly = {
        ...outsideClient,
        client: { ...claudeCode, access: "read-only" as const },
      };
      const refusals = yield* Effect.forEach(
        Object.values(writeProbes).filter(([, scope]) => scope === outsideClient),
        ([tool]) => call(tool, { threadId: departedId }, readOnly),
      );
      refusals.push(yield* call("writes_threads", { threadId: departedFullAccessId }));
      for (const { code, message } of refusals) {
        expect(code).toMatch(/capability_denied|runtime_mode_escalation_denied/);
        expect(message).not.toContain("Box");
      }
    }),
  );

  it.effect("answers a read of the latest state only from where the thread went", () =>
    Effect.gen(function* () {
      expect((yield* call("reads_latest", { threadId: departedId })).ran).toBe(`${box} ${there}`);
      const unread = yield* call("reads_latest", { threadId: lostId });
      expect(unread.ran).toBeUndefined();
      expect(unread.code).toBe("orchestration_error");
      expect(unread.message).toContain("Attic did not answer.");
      expect(unread.message).toContain(`<${link(attic, there)}>`);
    }),
  );

  it.effect("tells a linked caller's environment where to read the latest state", () =>
    Effect.gen(function* () {
      const reply = yield* call("reads_latest", { threadId: departedId }, peer);
      expect(reply.moved).toMatchObject({ environmentId: box, threadId: there, followed: false });
    }),
  );
});

it.effect.each([
  [
    "on again",
    { environmentId: box, label: "Box", threadId: chainedThere },
    { ran: `${box} ${chainedThere}`, moved: { threadId: chainedThere, followed: true } },
  ],
  [
    "somewhere unreachable",
    { environmentId: attic, label: "Attic", threadId: furtherId },
    { ran: `${box} ${there}`, moved: { threadId: furtherId, followed: false } },
  ],
  [
    "back to where the read started",
    { environmentId: here, label: "Here", threadId: departedId },
    { ran: `${box} ${there}`, moved: { threadId: there, followed: true } },
  ],
] as const)("follows a thread that moved %s", ([, next, expected]) =>
  Effect.gen(function* () {
    expect(yield* call("reads", { threadId: departedId })).toMatchObject(expected);
  }).pipe(Effect.provide(makeLinkServer({ moved: { ...next, followed: false, note: "" } }))),
);

it.effect("fails a read of the latest state when the thread moved on out of reach", () =>
  Effect.gen(function* () {
    const reply = yield* call("reads_latest", { threadId: departedId });
    expect(reply.ran).toBeUndefined();
    expect(reply.message).toContain("Attic did not answer.");
    expect(reply.message).toContain(`<${link(attic, furtherId)}>`);
  }).pipe(
    Effect.provide(
      makeLinkServer({
        moved: {
          environmentId: attic,
          label: "Attic",
          threadId: furtherId,
          followed: false,
          note: "",
        },
      }),
    ),
  ),
);
