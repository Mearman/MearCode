import * as DocumentText from "../provider/DocumentText.ts";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ATTACHMENT_UPLOAD_ROUTE_PREFIX } from "../assets/AttachmentUpload.ts";
import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import {
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderTurnId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { managedPolicyDeniedMessage } from "@t3tools/contracts/managedPolicy";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpProviderCapability,
  OrchestratorMcpScheduledTask,
  OrchestratorMcpThreadListItem,
} from "@t3tools/contracts/orchestratorMcp";
import { Project } from "@t3tools/contracts/project";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { SourceControlCloneRepositoryInput } from "@t3tools/contracts/sourceControl";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as McpSchema from "effect/ai/McpSchema";
import * as Schema from "effect/Schema";
import * as McpServer from "effect/ai/McpServer";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as AssetSigner from "../assets/AssetSigner.ts";
import { resolveAttachmentPathById } from "../attachmentStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { AttachmentToolkit } from "../mcp/toolkits/attachment/tools.ts";
import { EnvironmentToolkit } from "../mcp/toolkits/environment/tools.ts";
import { OrchestratorToolkit } from "../mcp/toolkits/orchestrator/tools.ts";
import { ProjectToolkit } from "../mcp/toolkits/project/tools.ts";
import { PullRequestsToolkit } from "../mcp/toolkits/pullRequests/tools.ts";
import { ThreadToolkit } from "../mcp/toolkits/thread/tools.ts";
import { WorktreeToolkit } from "../mcp/toolkits/worktree/tools.ts";
import * as ServerConfig from "../config.ts";
import * as ServerHttp from "../http.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import type { ProjectionTimelinePageOptions } from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import * as PeerForwarding from "./PeerForwarding.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
  linkTo,
  lossyFetch,
  servePeer,
} from "./PeerLinks.testkit.ts";

const laptop = descriptorOf("environment-laptop", "Laptop");
const box = descriptorOf("environment-box", "Box");
const boxProject = ProjectId.make("project:box");
const boxThread = ThreadId.make("thread:box-auto");
const boxRun = RunId.make("run:box-auto");
/** A thread that went from the laptop to the box and back, leaving a copy at each step. */
const wentOut = ThreadId.make("thread:laptop-went-out");
const outThere = ThreadId.make("thread:box-was-visited");
const cameBack = ThreadId.make("thread:laptop-came-back");
const departedTo = (to: typeof laptop, threadId: ThreadId) => ({
  state: "departed" as const,
  handoffId: `handoff:${threadId}`,
  environmentId: to.environmentId,
  label: to.label,
  threadId,
});

/** What B's thread service was asked to do. */
interface Seen {
  readonly sends: ReadonlyArray<ThreadManagement.ThreadManagementSendInput>;
  readonly waits: ReadonlyArray<ThreadManagement.ThreadManagementWaitInput>;
  readonly reads: ReadonlyArray<ProjectionTimelinePageOptions>;
  readonly launches: ReadonlyArray<ThreadLaunch.ThreadLaunchInput>;
  readonly projects: ReadonlyArray<ProjectService.ProjectCreateInput>;
  readonly clones: ReadonlyArray<SourceControlCloneRepositoryInput>;
  /** Commands dispatched and delegated-task stops, as `<type> <threadId>`. */
  readonly stops: ReadonlyArray<string>;
}
const nothingSeen: Seen = {
  sends: [],
  waits: [],
  reads: [],
  launches: [],
  projects: [],
  clones: [],
  stops: [],
};

const makeRun = (threadId: ThreadId, status: OrchestrationV2Run["status"]): OrchestrationV2Run => ({
  id: boxRun,
  threadId,
  ordinal: 1,
  providerInstanceId: ProviderInstanceId.make("codex"),
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  providerThreadId: null,
  userMessageId: MessageId.make(`msg:${threadId}:1`),
  rootNodeId: null,
  activeAttemptId: null,
  status,
  requestedAt: DateTime.makeUnsafe(0),
  startedAt: null,
  completedAt: null,
  checkpointId: null,
  contextHandoffId: null,
});

/** Real OrchestrationV2 + SQLite core for either the box or the laptop. */
const layerOrchestrationCore = (name: string) => {
  const layerDatabase = SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer));
  const layerStores = Layer.mergeAll(
    layerDatabase,
    EventStore.layer.pipe(Layer.provide(layerDatabase)),
    ProjectionStore.layer.pipe(Layer.provide(layerDatabase), Layer.provide(NodeCrypto.layer)),
  );
  const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
    { name },
    ProviderAdapterRegistry.layerFromAdapters([]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      continuationRequests: Layer.succeed(
        ProviderContinuationRequests.ProviderContinuationRequests,
        { offer: () => Effect.void, take: Effect.never },
      ),
    },
  );
  return ThreadManagement.layer.pipe(
    Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
    Layer.provideMerge(Layer.merge(layerOrchestrator, ServerSettings.layerTest())),
    Layer.provideMerge(EventSink.layer.pipe(Layer.provide(layerStores))),
    Layer.provideMerge(layerStores),
  );
};

/**
 * B's threads on real ThreadManagement + SQLite: one `auto` thread in `boxProject` that the
 * laptop's link started, and the box user's own. Every send, wait, read, and stop is recorded.
 */
const wrapBoxThreads = (seen: Ref.Ref<Seen>, linkSession: Ref.Ref<string>) =>
  Layer.effect(
    ThreadManagement.ThreadManagementService,
    Effect.gen(function* () {
      const real = yield* ThreadManagement.ThreadManagementService;
      const attachLinkOrigin = <T extends { readonly id: ThreadId }>(thread: T): Effect.Effect<T> =>
        thread.id !== boxThread
          ? Effect.succeed(thread)
          : Ref.get(linkSession).pipe(
              Effect.map((sessionId) => ({
                ...thread,
                linkOrigin: { sessionId, label: "T3 Code · Laptop" },
              })),
            );
      return ThreadManagement.ThreadManagementService.of({
        ...real,
        getThreadShell: (threadId) =>
          real
            .getThreadShell(threadId)
            .pipe(
              Effect.flatMap((shell) =>
                shell === null ? Effect.succeed(null) : attachLinkOrigin(shell),
              ),
            ),
        getProjectThreadRecords: (input, kinds, options) =>
          real
            .getProjectThreadRecords(input, kinds, options)
            .pipe(
              Effect.flatMap((records) =>
                attachLinkOrigin(records.thread).pipe(
                  Effect.map((thread) => ({ ...records, thread })),
                ),
              ),
            ),
        getThreadRecords: (threadId, kinds, options) =>
          real
            .getThreadRecords(threadId, kinds, options)
            .pipe(
              Effect.flatMap((records) =>
                attachLinkOrigin(records.thread).pipe(
                  Effect.map((thread) => ({ ...records, thread })),
                ),
              ),
            ),
        listProjectThreads: (input) =>
          real
            .listProjectThreads(input)
            .pipe(Effect.flatMap((threads) => Effect.forEach(threads, attachLinkOrigin))),
        readShellSnapshot: () =>
          real
            .readShellSnapshot()
            .pipe(
              Effect.map(
                Effect.flatMap((snapshot) =>
                  Effect.forEach(snapshot.threads, attachLinkOrigin).pipe(
                    Effect.map((threads) => ({ ...snapshot, threads })),
                  ),
                ),
              ),
            ),
        getTimelinePage: (threadId, options) =>
          Ref.update(seen, (current) => ({ ...current, reads: [...current.reads, options] })).pipe(
            Effect.andThen(real.getTimelinePage(threadId, options)),
          ),
        sendToThread: (input) =>
          Ref.update(seen, (current) => ({ ...current, sends: [...current.sends, input] })).pipe(
            Effect.as({
              dispatch: { sequence: 1, storedEvents: [] },
              message: {
                id: input.messageId,
                threadId: input.threadId,
                runId: boxRun,
                nodeId: null,
                createdBy: "agent" as const,
                creationSource: "mcp" as const,
                role: "user" as const,
                text: input.text,
                attachments: input.attachments,
                turnId: null,
                streaming: false,
                createdAt: DateTime.makeUnsafe(0),
                updatedAt: DateTime.makeUnsafe(0),
              },
              run: makeRun(input.threadId, "running"),
              turnItem: null,
              delivery: "started" as const,
            }),
          ),
        dispatch: (command) =>
          Ref.update(seen, (current) => ({
            ...current,
            stops: [
              ...current.stops,
              `${command.type} ${"threadId" in command ? command.threadId : ""}`,
            ],
          })).pipe(
            Effect.andThen(
              command.type === "thread.stop"
                ? Effect.succeed({
                    sequence: 1,
                    storedEvents: [
                      {
                        sequence: 1,
                        commandId: command.commandId,
                        event: {
                          id: EventId.make(`event:interrupt:${command.commandId}`),
                          type: "turn-item.updated" as const,
                          threadId: command.threadId,
                          runId: boxRun,
                          occurredAt: DateTime.makeUnsafe(0),
                          payload: {
                            id: TurnItemId.make(`item:interrupt:${command.commandId}`),
                            threadId: command.threadId,
                            runId: boxRun,
                            nodeId: null,
                            providerThreadId: null,
                            providerTurnId: ProviderTurnId.make("provider-turn:box-auto"),
                            nativeItemRef: null,
                            parentItemId: null,
                            ordinal: 1,
                            type: "run_interrupt_request" as const,
                            message: "Interrupt requested",
                            status: "completed" as const,
                            title: null,
                            startedAt: DateTime.makeUnsafe(0),
                            completedAt: DateTime.makeUnsafe(0),
                            updatedAt: DateTime.makeUnsafe(0),
                          },
                        },
                      },
                    ],
                  })
                : real.dispatch(command),
            ),
          ),
        stopDelegatedTasks: (input) =>
          Ref.update(seen, (current) => ({
            ...current,
            stops: [...current.stops, `delegated-tasks.stop ${input.threadId}`],
          })),
        waitForThread: (input) =>
          Ref.update(seen, (current) => ({ ...current, waits: [...current.waits, input] })).pipe(
            Effect.andThen(
              input.runId === undefined || input.runId === boxRun
                ? Effect.succeed({
                    threadId: input.threadId,
                    run: makeRun(input.threadId, "completed"),
                    timedOut: false,
                  })
                : real.waitForThread(input),
            ),
          ),
      });
    }),
  );

/** B launches whatever it is asked to, and records it. */
const wrapBoxLaunches = (seen: Ref.Ref<Seen>) =>
  Layer.effect(
    ThreadLaunch.ThreadLaunchService,
    Effect.map(ThreadLaunch.ThreadLaunchService, (real) =>
      ThreadLaunch.ThreadLaunchService.of({
        ...real,
        launch: (input) =>
          Ref.update(seen, (current) => ({
            ...current,
            launches: [...current.launches, input],
          })).pipe(
            Effect.as({
              threadId: input.threadId!,
              projection: {
                ...idleThreadProjection({
                  ...liveThreadShell(input.threadId!, {
                    runtimeMode: input.runtimeMode,
                    interactionMode: input.interactionMode,
                  }),
                  projectId: input.projectId,
                  title: input.title,
                  modelSelection: input.modelSelection ?? {
                    instanceId: ProviderInstanceId.make("codex"),
                    model: "gpt-5.4",
                  },
                }),
                runs:
                  input.initialMessage === undefined
                    ? []
                    : [
                        {
                          ...makeRun(input.threadId!, "running"),
                          userMessageId: input.initialMessage.messageId!,
                        },
                      ],
              },
              resumed: false,
            }),
          ),
      }),
    ),
  );

/** B clones and registers whatever it is asked to, and records it. */
const wrapBoxProjects = (seen: Ref.Ref<Seen>) =>
  Layer.merge(
    Layer.effect(
      ProjectService.ProjectService,
      Effect.map(ProjectService.ProjectService, (real) =>
        ProjectService.ProjectService.of({
          ...real,
          create: (input) =>
            Ref.update(seen, (current) => ({
              ...current,
              projects: [...current.projects, input],
            })).pipe(
              Effect.as({
                id: input.projectId,
                title: input.title,
                workspaceRoot: input.workspaceRoot,
                defaultModelSelection: null,
                scripts: [],
                createdAt: "2026-10-18T00:00:00.000Z",
                updatedAt: "2026-10-18T00:00:00.000Z",
                deletedAt: null,
              }),
            ),
        }),
      ),
    ),
    Layer.effect(
      SourceControlRepositoryService.SourceControlRepositoryService,
      Effect.map(SourceControlRepositoryService.SourceControlRepositoryService, (real) =>
        SourceControlRepositoryService.SourceControlRepositoryService.of({
          ...real,
          cloneRepository: (input) =>
            Ref.update(seen, (current) => ({
              ...current,
              clones: [...current.clones, input],
            })).pipe(
              Effect.as({
                cwd: input.destinationPath,
                remoteUrl: "https://github.com/pingdotgg/t3code.git",
                repository: null,
              }),
            ),
        }),
      ),
    ),
  );

/** More scheduled tasks than any page holds. */
const boxTaskIds = Array.from({ length: 120 }, (_, index) =>
  ScheduledTaskId.make(`scheduled-task:box-${index}`),
);
const layerBoxTasks = Layer.effect(
  ScheduledTaskService.ScheduledTaskService,
  Effect.map(ScheduledTaskService.ScheduledTaskService, (real) =>
    ScheduledTaskService.ScheduledTaskService.of({
      ...real,
      list: () =>
        Effect.succeed({
          tasks: boxTaskIds.map((id) => ({
            id,
            title: `Run ${id}`,
            prompt: "Run the suite.",
            enabled: true,
            schedule: { type: "webhook" as const, signature: null },
            projectId: boxProject,
            threadId: null,
            sendMode: "queue" as const,
            workspaceStrategy: { type: "root" as const },
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
            runtimeMode: "auto" as const,
            interactionMode: "default" as const,
            createdBy: "agent" as const,
            creationSource: "mcp" as const,
            createdAt: "2026-10-18T00:00:00.000Z",
            updatedAt: "2026-10-18T00:00:00.000Z",
            nextRunAt: null,
            lastRunAt: null,
            lastRunStatus: "never" as const,
            lastRunError: null,
            runCount: 0,
          })),
        }),
    }),
  ),
);

const seedBoxState = Layer.effectDiscard(
  Effect.gen(function* () {
    const projectStore = yield* ProjectStore.ProjectStoreV2;
    yield* projectStore.apply({
      sequence: 1,
      eventId: EventId.make("seed:project:box"),
      aggregateKind: "project",
      aggregateId: boxProject,
      occurredAt: "2026-10-18T00:00:00.000Z",
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId: boxProject,
        title: "t3code",
        workspaceRoot: "/box/t3code",
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-10-18T00:00:00.000Z",
        updatedAt: "2026-10-18T00:00:00.000Z",
      },
    });
    const eventSink = yield* EventSink.EventSinkV2;
    const boxShell = {
      ...liveThreadShell(boxThread, { runtimeMode: "auto" }),
      projectId: boxProject,
    };
    const events: ReadonlyArray<OrchestrationV2DomainEvent> = [
      {
        id: EventId.make("seed:thread:box"),
        type: "thread.created",
        threadId: boxThread,
        occurredAt: DateTime.makeUnsafe(0),
        payload: idleThreadProjection(boxShell).thread,
      },
      {
        id: EventId.make("seed:run:box"),
        type: "run.created",
        threadId: boxThread,
        runId: boxRun,
        occurredAt: DateTime.makeUnsafe(0),
        payload: makeRun(boxThread, "running"),
      },
      {
        id: EventId.make("seed:thread:box-was-visited"),
        type: "thread.created",
        threadId: outThere,
        occurredAt: DateTime.makeUnsafe(0),
        payload: {
          ...idleThreadProjection(liveThreadShell(outThere, { runtimeMode: "auto" })).thread,
          handoff: departedTo(laptop, cameBack),
        },
      },
    ];
    yield* eventSink.write({ events });
  }),
).pipe(Layer.provide(ProjectStore.layer));

const layerNamedProjectsRoot = Layer.effect(
  ManagedProjectFolders.ManagedProjectFolders,
  Effect.map(ManagedProjectFolders.ManagedProjectFolders, (real) =>
    ManagedProjectFolders.ManagedProjectFolders.of({
      ...real,
      namedProjectsRoot: "/projects",
    }),
  ),
);

const attachmentsDirOf = (files: Context.Context<ServerConfig.ServerConfig>) =>
  Context.get(files, ServerConfig.ServerConfig).attachmentsDir;

/** One environment's attachments directory, secrets, and the signer of its upload URLs. */
const buildFiles = (prefix: string) =>
  AssetSigner.layer.pipe(
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix })),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.fresh,
    Layer.build,
  );

/**
 * The orchestrator and project toolkits on B's real `/mcp`, behind its real
 * OAuth. `linkSession` is filled in once A links, so B's fixture thread reads
 * as one that link started.
 */
const serveBox = (seen: Ref.Ref<Seen>, linkSession: Ref.Ref<string>) =>
  Effect.gen(function* () {
    const boxFiles = yield* buildFiles("t3-peer-forwarding-box-");
    const layerBoxFiles = Layer.succeedContext(boxFiles);
    const layerBoxCore = layerOrchestrationCore("peer-forwarding-box").pipe(
      // Not merged out: uploads are stored and read with the served peer's own config.
      Layer.provide(layerBoxFiles),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );
    const layerBoxEnv = Layer.succeed(ServerEnvironment.ServerEnvironment, {
      getEnvironmentId: Effect.succeed(box.environmentId),
      getDescriptor: Effect.succeed(box),
    });
    const layerBoxPeerLinks = PeerMcpClient.layer.pipe(
      Layer.provideMerge(PeerLinks.layer),
      Layer.provide(FetchHttpClient.layer),
    );
    const layerBoxSupport = McpToolkitSupport.layerMcpToolkitSupport.pipe(
      Layer.provideMerge(seedBoxState),
      Layer.provide(layerBoxPeerLinks),
      Layer.provide(layerBoxEnv),
      Layer.provide(FetchHttpClient.layer),
    );
    const tools = Layer.mergeAll(
      McpHttpServer.layerOrchestratorToolkit,
      McpHttpServer.layerProjectRegistration,
      McpHttpServer.layerThreadToolkit,
      McpHttpServer.layerAttachmentToolkit,
    ).pipe(
      Layer.provide(wrapBoxThreads(seen, linkSession)),
      Layer.provide(wrapBoxLaunches(seen)),
      Layer.provide(wrapBoxProjects(seen)),
      Layer.provide(layerBoxTasks),
      Layer.provide(layerNamedProjectsRoot),
      Layer.provide(layerBoxSupport),
      Layer.provide(layerBoxCore),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );
    const layerUploads = Layer.merge(
      Layer.succeed(AssetSigner.AssetSigner, Context.get(boxFiles, AssetSigner.AssetSigner)),
      DocumentText.layer,
    );
    const served = yield* servePeer(
      box,
      tools.pipe(Layer.provide(layerUploads)),
      ServerHttp.layerAttachmentUploadRoute,
    ).pipe(Effect.provide(layerUploads));
    return { ...served, attachmentsDir: served.config.attachmentsDir };
  });

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "peer-forwarding-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "peer-forwarding-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const seedLaptopThreads = Layer.effectDiscard(
  Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const shells = [
      liveThreadShell(ThreadId.make("thread:laptop-full"), { runtimeMode: "full-access" }),
      liveThreadShell(ThreadId.make("thread:laptop-other"), { runtimeMode: "full-access" }),
      liveThreadShell(ThreadId.make("thread:laptop-plan"), {
        runtimeMode: "full-access",
        interactionMode: "plan",
      }),
      {
        ...liveThreadShell(ThreadId.make("thread:laptop-from-desk"), {
          runtimeMode: "full-access",
        }),
        // Work another environment's link started on this laptop.
        linkOrigin: { sessionId: "session:desk", label: "T3 Code · Desk" },
      },
      liveThreadShell(wentOut, { runtimeMode: "auto" }),
      liveThreadShell(cameBack, { runtimeMode: "auto" }),
    ];
    yield* eventSink.write({
      events: shells.flatMap((shell, index): ReadonlyArray<OrchestrationV2DomainEvent> => {
        const runId = RunId.make(shell.id === cameBack ? "run:came-back" : `run:laptop:${index}`);
        return [
          {
            id: EventId.make(`seed:laptop:thread:${index}`),
            type: "thread.created",
            threadId: shell.id,
            occurredAt: DateTime.makeUnsafe(0),
            payload: {
              ...idleThreadProjection(shell).thread,
              ...(shell.id === wentOut ? { handoff: departedTo(box, outThere) } : {}),
            },
          },
          {
            id: EventId.make(`seed:laptop:run:${index}`),
            type: "run.created",
            threadId: shell.id,
            runId,
            occurredAt: DateTime.makeUnsafe(0),
            payload: { ...makeRun(shell.id, "running"), id: runId },
          },
        ];
      }),
    });
  }),
);

/**
 * Environment A: its own orchestrator toolkit with forwarding, and a thread
 * caller whose modes the test picks. Its local threads never matter here.
 */
const makeLaptop = Effect.gen(function* () {
  const linking = yield* layerLinkingEnvironment(laptop).pipe(Layer.build);
  const laptopFiles = yield* buildFiles("t3-peer-forwarding-laptop-");
  const layerLaptopCore = layerOrchestrationCore("peer-forwarding-laptop").pipe(
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const layerHere = Layer.mergeAll(
    McpHttpServer.layerOrchestratorToolkit,
    McpHttpServer.layerProjectRegistration,
    McpHttpServer.layerThreadToolkit,
    McpHttpServer.layerAttachmentToolkit,
  ).pipe(
    Layer.provide(DocumentText.layer),
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(layerNamedProjectsRoot),
    Layer.provide(McpToolkitSupport.layerMcpToolkitSupport),
    Layer.provide(seedLaptopThreads),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Layer.succeedContext(linking)),
    Layer.provide(layerLaptopCore),
    Layer.provide(Layer.succeedContext(laptopFiles)),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.fresh,
  );
  const here = yield* Layer.build(layerHere);
  const server = Context.get(here, McpServer.McpServer);
  const scopeOf = (
    caller: string,
    capabilities: ReadonlySet<McpInvocationContext.McpCapability> = new Set(["orchestration"]),
  ): McpInvocationContext.McpInvocationScope => ({
    environmentId: laptop.environmentId,
    requestNamespace: `provider-session:${caller}`,
    thread: {
      threadId: ThreadId.make(caller),
      providerSessionId: `provider-session:${caller}`,
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: undefined,
    capabilities,
    issuedAt: 1,
  });
  const call = (
    caller: string,
    name: string,
    args: Record<string, unknown>,
    capabilities?: ReadonlySet<McpInvocationContext.McpCapability>,
  ) =>
    server
      .callTool({ name, arguments: args })
      .pipe(
        Effect.provideService(
          McpInvocationContext.McpInvocationContext,
          scopeOf(caller, capabilities),
        ),
        Effect.provideService(McpSchema.McpServerClient, mcpClient),
      );
  const callAsClient = (
    name: string,
    args: Record<string, unknown>,
    access: AuthMcpClientAccess = "read-only",
  ) =>
    server.callTool({ name, arguments: args }).pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, {
        ...scopeOf("outside-client"),
        requestNamespace: "client:session-1",
        thread: undefined,
        client: { sessionId: "session-1", label: "claude.ai", access },
      }),
      Effect.provideService(McpSchema.McpServerClient, mcpClient),
    );
  /** The same thread after its provider session, or the server, was restarted. */
  const callAfterRestart = (caller: string, name: string, args: Record<string, unknown>) =>
    server.callTool({ name, arguments: args }).pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, {
        ...scopeOf(caller),
        requestNamespace: `provider-session:${caller}:restarted`,
      }),
      Effect.provideService(McpSchema.McpServerClient, mcpClient),
    );
  return {
    links: Context.get(linking, PeerLinks.PeerLinks),
    peers: Context.get(linking, PeerMcpClient.PeerMcpClient),
    call,
    callAsClient,
    callAfterRestart,
    attachmentsDir: attachmentsDirOf(laptopFiles),
  };
});

const setupLinked = (access: AuthMcpClientAccess = "auto") =>
  Effect.gen(function* () {
    const seen = yield* Ref.make<Seen>(nothingSeen);
    const linkSession = yield* Ref.make("");
    const b = yield* serveBox(seen, linkSession);
    const a = yield* makeLaptop;
    yield* linkTo(a.links, b, access);
    yield* Ref.set(linkSession, (yield* b.linkedSessions)[0]!.sessionId);
    return { a, b, seen };
  });

const failureOf = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text" ? JSON.parse(text.text) : undefined;
};

it.effect("the links list says the machine it runs on is left out, not unlinked", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { a } = yield* setupLinked("full-access");

      const listed = yield* a.call("thread:laptop-full", "t3_environment_links", {});
      expect(listed.structuredContent).toMatchObject({
        environmentId: laptop.environmentId,
        links: [{ environmentId: box.environmentId }],
        notListed: expect.stringMatching(/\b(this|current|own) (machine|environment)\b/i),
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("an agent here works on a linked environment's threads within its own modes", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { a, seen } = yield* setupLinked("auto");

      const listed = yield* a.call("thread:laptop-full", "t3_environment_links", {});
      expect(listed.structuredContent).toMatchObject({
        environmentId: laptop.environmentId,
        links: [
          { environmentId: box.environmentId, label: "Box", status: "reachable", access: "auto" },
        ],
      });

      const threads = yield* a.call("thread:laptop-full", "t3_thread_list", {
        environmentId: box.environmentId,
        projectId: boxProject,
      });
      expect(threads.isError).toBe(false);
      expect(threads.structuredContent).toMatchObject({
        projectId: boxProject,
        threads: [
          {
            threadId: boxThread,
            runtimeMode: "auto",
            link: `t3-thread://v2/${box.environmentId}/${boxThread}`,
            settledAt: null,
            snoozedUntil: null,
          },
        ],
      });
      const projects = yield* a.call("thread:laptop-full", "t3_project_list", {
        environmentId: box.environmentId,
      });
      expect(projects.structuredContent).toEqual({
        projects: [{ id: boxProject, title: "t3code", workspaceRoot: "/box/t3code" }],
        nextCursor: null,
      });
      expect(JSON.stringify(threads.structuredContent)).not.toMatch(
        /"(latestRunId|settled|snoozed|pinned)"/,
      );

      // An older version there or here refuses a row without every field, so the link carries them.
      const overLink = <S extends Schema.Decoder<unknown>>(tool: string, success: S) =>
        a.peers.call({
          environmentId: box.environmentId,
          tool,
          arguments: tool === "t3_thread_list" ? { projectId: boxProject } : {},
          limits: { runtimeMode: "auto", interactionMode: "default" },
          success,
        });
      const full = yield* overLink(
        "t3_thread_list",
        Schema.Struct({ threads: Schema.Array(OrchestratorMcpThreadListItem) }),
      );
      expect(full.threads).toMatchObject([{ threadId: boxThread, snoozed: false, pinned: false }]);
      yield* overLink("t3_project_list", Schema.Struct({ projects: Schema.Array(Project) }));

      // A full-access agent here is held to the link's `auto` there, which
      // the box's `auto` thread is within.
      const sent = yield* a.call("thread:laptop-full", "t3_thread_send", {
        environmentId: box.environmentId,
        threadId: boxThread,
        message: "Carry on there.",
        clientRequestId: "send-1",
      });
      expect(sent.isError).toBe(false);
      expect(sent.structuredContent).toMatchObject({ threadId: boxThread, delivery: "started" });
      // The box records which thread here sent it.
      expect((yield* Ref.get(seen)).sends[0]?.linkedSender).toEqual({
        environmentId: laptop.environmentId,
        threadId: "thread:laptop-full",
        title: "thread:laptop-full",
        receiverLabel: "Box",
      });

      // A plan-mode agent here may not steer that thread there: the box
      // refuses it, because the call carries the agent's own modes.
      const planned = yield* a.call("thread:laptop-plan", "t3_thread_send", {
        environmentId: box.environmentId,
        threadId: boxThread,
        message: "Change course.",
      });
      expect(failureOf(planned)).toMatchObject({ code: "interaction_mode_escalation_denied" });
      expect((yield* Ref.get(seen)).sends).toHaveLength(1);

      // stop=true stops the thread there as its Stop button does: the whole
      // thread and the tasks it delegated, not just the running turn.
      const stopped = yield* a.call("thread:laptop-full", "t3_thread_interrupt", {
        environmentId: box.environmentId,
        threadId: boxThread,
        stop: true,
        clientRequestId: "stop-1",
      });
      expect(stopped.structuredContent).toMatchObject({
        threadId: boxThread,
        runId: boxRun,
        status: "interrupt_requested",
      });
      expect((yield* Ref.get(seen)).stops).toEqual([
        `thread.stop ${boxThread}`,
        `delegated-tasks.stop ${boxThread}`,
      ]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect(
  "a policy turning links off stops existing ones from reading threads or probing peers",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const seen = yield* Ref.make<Seen>(nothingSeen);
        const linkSession = yield* Ref.make("");
        const b = yield* serveBox(seen, linkSession);
        const linking = yield* Layer.build(layerLinkingEnvironment(laptop));
        yield* linkTo(Context.get(linking, PeerLinks.PeerLinks), b);
        yield* Ref.set(linkSession, (yield* b.linkedSessions)[0]!.sessionId);

        const readThread = Effect.gen(function* () {
          const forwarding = yield* PeerForwarding.PeerForwarding;
          return yield* forwarding.readThread(
            {
              environmentId: laptop.environmentId,
              requestNamespace: "client:test",
              thread: undefined,
              client: { sessionId: "test", label: "Test", access: "full-access" },
              capabilities: new Set(["orchestration"]),
              issuedAt: 1,
            },
            box.environmentId,
            { threadId: boxThread },
          );
        }).pipe(
          Effect.provide(
            PeerForwarding.layer.pipe(
              Layer.provide(
                layerOrchestrationCore("peer-forwarding-policy").pipe(
                  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
                ),
              ),
            ),
          ),
        );
        yield* readThread.pipe(Effect.provideContext(linking));

        const policy = {
          organization: "Example Corp",
          lockedSettings: [],
          limits: { linkedEnvironments: false },
        };
        const locked = yield* Layer.build(
          layerLinkingEnvironment(
            laptop,
            Layer.succeed(
              ServerSecretStore.ServerSecretStore,
              Context.get(linking, ServerSecretStore.ServerSecretStore),
            ),
            Layer.succeed(SqlClient.SqlClient, Context.get(linking, SqlClient.SqlClient)),
            ServerSettings.layerTest({}, policy),
          ),
        );
        yield* Ref.set(b.probes, 0);
        yield* Ref.set(b.bearers, []);
        const read = yield* readThread.pipe(Effect.provideContext(locked), Effect.result);
        const links = yield* Context.get(locked, PeerLinks.PeerLinks).list;
        const message = managedPolicyDeniedMessage(policy.organization, "linked environments");
        expect.soft(read).toMatchObject({ _tag: "Failure", failure: { message } });
        expect
          .soft(links)
          .toMatchObject([
            { environmentId: box.environmentId, status: "unreachable", lastError: message },
          ]);
        expect.soft(yield* Ref.get(b.probes)).toBe(0);
        expect(yield* Ref.get(b.bearers)).toHaveLength(0);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("keeps a forwarded wait short and its retries scoped to the caller", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { a, seen } = yield* setupLinked("auto");

      const overCap = yield* a.call("thread:laptop-full", "t3_thread_wait", {
        environmentId: box.environmentId,
        threadId: boxThread,
        timeoutMs: 600_000,
      });
      expect(failureOf(overCap)).toMatchObject({ code: "invalid_request" });
      expect(failureOf(overCap)?.message).toContain("45000");
      expect((yield* Ref.get(seen)).waits).toEqual([]);

      const waited = yield* a.call("thread:laptop-full", "t3_thread_wait", {
        environmentId: box.environmentId,
        threadId: boxThread,
        timeoutMs: 45_000,
      });
      expect(waited.structuredContent).toEqual({
        threadId: boxThread,
        runId: boxRun,
        status: "completed",
        timedOut: false,
      });
      expect((yield* Ref.get(seen)).waits.map(({ timeoutMs }) => timeoutMs)).toEqual([45_000]);

      const send = (caller: string, clientRequestId: string) =>
        a.call(caller, "t3_thread_send", {
          environmentId: box.environmentId,
          threadId: boxThread,
          message: "Once.",
          clientRequestId,
        });
      yield* send("thread:laptop-full", "same-key");
      yield* send("thread:laptop-full", "same-key");
      yield* send("thread:laptop-other", "same-key");
      const [first, retried, other] = (yield* Ref.get(seen)).sends.map((input) => input.commandId);
      // The box sees every caller here as the one link, so the key is scoped
      // to its caller before it leaves: a retry matches, another agent's same
      // key does not.
      expect(retried).toBe(first);
      expect(other).not.toBe(first);
      expect(first).not.toContain("same-key");
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("launches in a linked environment with the caller's modes, retry-safe", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { a, b, seen } = yield* setupLinked("full-access");
      const codex = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" };
      const launch = (caller: string, args: Record<string, unknown> = {}) =>
        a.call(caller, "t3_thread_launch", {
          environmentId: box.environmentId,
          projectId: boxProject,
          title: "Run the suite there",
          modelSelection: codex,
          message: "Run the suite.",
          clientRequestId: "launch-1",
          ...args,
        });

      const first = yield* launch("thread:laptop-plan");
      expect(first.isError).toBe(false);
      expect(first.structuredContent).toMatchObject({
        projectId: boxProject,
        modelSelection: codex,
      });
      const retried = yield* launch("thread:laptop-plan");
      const [launched, relaunched] = (yield* Ref.get(seen)).launches;
      // The thread there runs with the caller's own modes here, below the
      // link's full access, and a retry asks for the same thread.
      expect(launched).toMatchObject({ runtimeMode: "full-access", interactionMode: "plan" });
      expect(relaunched?.threadId).toBe(launched?.threadId);
      expect(retried.structuredContent).toEqual(first.structuredContent);
      expect(first.structuredContent).not.toHaveProperty("next");

      // An escalation past the caller's own modes is refused here.
      const escalated = yield* launch("thread:laptop-plan", { interactionMode: "default" });
      expect(failureOf(escalated)).toMatchObject({ code: "interaction_mode_escalation_denied" });
      // A pending upload lives here, so it cannot go along.
      yield* Ref.set(b.bearers, []);
      const withUpload = yield* launch("thread:laptop-full", {
        clientRequestId: "launch-2",
        attachments: [
          { type: "image", id: "upload-1", name: "a.png", mimeType: "image/png", sizeBytes: 1 },
        ],
      });
      expect(failureOf(withUpload)).toMatchObject({ code: "invalid_request" });
      expect(yield* Ref.get(b.bearers)).toEqual([]);
      expect((yield* Ref.get(seen)).launches).toHaveLength(2);

      // An outside client here has no thread to wake, so it is told how to follow the run there.
      const outside = yield* a.callAsClient(
        "t3_thread_launch",
        {
          environmentId: box.environmentId,
          projectId: boxProject,
          title: "Run the suite there",
          modelSelection: codex,
          message: "Run the suite.",
        },
        "full-access",
      );
      const { threadId, runId, next } = outside.structuredContent as Record<string, string>;
      expect(next).toContain(
        JSON.stringify({
          environmentId: box.environmentId,
          threadId,
          runId,
          untilDelegatedWorkSettled: true,
        }),
      );
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("brings a repository to a linked environment, only through full access", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { a, b, seen } = yield* setupLinked("full-access");
      const clone = { repository: "pingdotgg/t3code", destinationPath: "/home/box/t3code" };
      const register = { title: "t3code", workspaceRoot: "/home/box/t3code" };

      const cloned = yield* a.call("thread:laptop-full", "t3_project_clone", {
        environmentId: box.environmentId,
        ...clone,
      });
      expect(cloned.structuredContent).toMatchObject({ cwd: clone.destinationPath });
      const created = yield* a.call("thread:laptop-full", "t3_project_create", {
        environmentId: box.environmentId,
        ...register,
      });
      expect(created.structuredContent).toMatchObject(register);
      expect((yield* Ref.get(seen)).clones).toEqual([clone]);
      expect((yield* Ref.get(seen)).projects).toMatchObject([register]);

      // A plan-mode agent here may not, and nothing leaves.
      yield* Ref.set(b.bearers, []);
      const planned = yield* a.call("thread:laptop-plan", "t3_project_create", {
        environmentId: box.environmentId,
        ...register,
      });
      expect(failureOf(planned)).toMatchObject({ code: "capability_denied" });
      expect(yield* Ref.get(b.bearers)).toEqual([]);

      // Nor may a full-access agent through a link with less: the box holds it.
      yield* linkTo(a.links, b, "auto");
      for (const [name, args] of [
        ["t3_project_clone", clone],
        ["t3_project_create", register],
      ] as const) {
        const refused = yield* a.call("thread:laptop-full", name, {
          environmentId: box.environmentId,
          ...args,
        });
        const failure = failureOf(refused);
        expect(failure, name).toMatchObject({ code: "capability_denied" });
        // The agent's thread is full access; what holds it is the link's access.
        expect(failure.message, name).toContain("linked environment");
        expect(failure.message, name).not.toContain("calling thread");
      }
      expect((yield* Ref.get(seen)).clones).toHaveLength(1);
      expect((yield* Ref.get(seen)).projects).toHaveLength(1);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("runs any tool that takes a linked environment there", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { a, seen } = yield* setupLinked("auto");

      const there = yield* a.call("thread:laptop-full", "t3_thread_configure", {
        environmentId: box.environmentId,
        threadId: boxThread,
      });
      expect(there.structuredContent).toMatchObject({ threadId: boxThread, runtimeMode: "auto" });
      const archived = yield* a.call("thread:laptop-full", "t3_thread_organize", {
        environmentId: box.environmentId,
        threadId: boxThread,
        action: "archive",
      });
      expect(archived.isError).toBe(false);
      expect((yield* Ref.get(seen)).stops).toEqual([`thread.archive ${boxThread}`]);
      // A cursorless read from here gets the newest page there, as it does locally.
      const read = yield* a.call("thread:laptop-full", "t3_thread_read", {
        environmentId: box.environmentId,
        threadId: boxThread,
      });
      expect(read.isError).toBe(false);
      const clientRead = yield* a.callAsClient("t3_thread_read", {
        environmentId: box.environmentId,
        threadId: boxThread,
      });
      expect(clientRead.isError).toBe(false);
      expect((yield* Ref.get(seen)).reads).toEqual([
        { beforePosition: Number.MAX_SAFE_INTEGER, limit: 10, view: "messages" },
        { beforePosition: Number.MAX_SAFE_INTEGER, limit: 10, view: "messages" },
      ]);
      // The link carries the full result, which an older version needs; the agent here gets it short.
      const item = {
        environmentId: box.environmentId,
        threadId: boxThread,
        itemId: "turn-item:box",
      };
      const itemRead = yield* a.call("thread:laptop-full", "t3_thread_read", item);
      expect(itemRead.structuredContent).toMatchObject({
        thread: { threadId: boxThread, title: expect.any(String), link: expect.any(String) },
      });
      expect(JSON.stringify(itemRead.structuredContent)).not.toContain('"runtimeMode"');
      const clientItemRead = yield* a.callAsClient("t3_thread_read", item);
      expect(clientItemRead.structuredContent).toMatchObject({ thread: { runtimeMode: "auto" } });

      // This environment's own id keeps the call here.
      const own = yield* a.call("thread:laptop-full", "t3_thread_configure", {
        environmentId: laptop.environmentId,
      });
      expect(own.structuredContent).toMatchObject({
        threadId: "thread:laptop-full",
        runtimeMode: "full-access",
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

/** How servers of different ages word an unknown argument, from the wording here. */
const refusalWordings = [
  { wording: "its name", reworded: (reply: string) => reply },
  {
    wording: "a schema failure",
    reworded: (reply: string) =>
      reply.replace(
        /Unknown arguments? \\"([^"\\]+)\\"/g,
        String.raw`Expected no excess property\n  at [\"$1\"]`,
      ),
  },
];

/** Reaches a box whose `tool` predates the arguments `newer`: it refuses them, renamed, in its own words. */
const olderBox = (
  tool: string,
  newer: ReadonlyArray<string>,
  reworded = (reply: string) => reply,
) =>
  Effect.map(FetchHttpClient.Fetch, (native): typeof globalThis.fetch => async (input, init) => {
    const body = init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : "";
    const asOlder = newer.reduce((text, name) => text.replaceAll(`"${name}"`, `"x-${name}"`), body);
    if (!body.includes(`"${tool}"`) || asOlder === body) return native(input, init);
    const response = await native(input, { ...init, body: new TextEncoder().encode(asOlder) });
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    const reply = newer.reduce(
      (text, name) => text.replaceAll(`x-${name}`, name),
      await response.text(),
    );
    return new Response(reworded(reply), { status: response.status, headers });
  });

const TaskPage = Schema.Struct({
  tasks: Schema.Array(Schema.Struct({ scheduledTaskId: ScheduledTaskId })),
  nextCursor: Schema.optional(Schema.NullOr(Schema.String)),
});
const decodeTaskPage = Schema.decodeUnknownEffect(TaskPage);
const listBoxTasks = (a: Laptop, args: Record<string, unknown>) =>
  a
    .call("thread:laptop-full", "list_scheduled_tasks", {
      environmentId: box.environmentId,
      projectId: boxProject,
      ...args,
    })
    .pipe(Effect.flatMap(({ structuredContent }) => decodeTaskPage(structuredContent)));

it.effect("pages a linked environment's scheduled tasks, and answers an older caller whole", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { a } = yield* setupLinked("auto");
      const seen: Array<ScheduledTaskId> = [];
      let cursor: string | null | undefined = "";
      while (typeof cursor === "string") {
        const page: typeof TaskPage.Type = yield* listBoxTasks(a, cursor === "" ? {} : { cursor });
        expect(page.tasks.length).toBeLessThan(boxTaskIds.length);
        seen.push(...page.tasks.map((task) => task.scheduledTaskId));
        cursor = page.nextCursor;
      }
      expect(cursor).toBeNull();
      expect(seen).toEqual(boxTaskIds);

      // An older environment decodes with every field required, and cannot tell that more follow.
      const overLink = <S extends Schema.Decoder<unknown>>(
        tool: string,
        args: Record<string, unknown>,
        success: S,
      ) =>
        a.peers.call({
          environmentId: box.environmentId,
          tool,
          arguments: args,
          limits: { runtimeMode: "auto", interactionMode: "default" },
          success,
        });
      const whole = yield* overLink(
        "list_scheduled_tasks",
        { projectId: boxProject },
        Schema.Struct({ tasks: Schema.Array(OrchestratorMcpScheduledTask) }),
      );
      expect(whole.tasks.map((task) => task.scheduledTaskId)).toEqual(boxTaskIds);
      yield* overLink(
        "orchestrator_capabilities",
        {},
        Schema.Struct({ providers: Schema.Array(OrchestratorMcpProviderCapability) }),
      );
      const found = yield* overLink(
        "t3_thread_search",
        { query: "box-auto" },
        Schema.Struct({
          matches: Schema.Array(
            Schema.Struct({
              threadId: ThreadId,
              projectId: ProjectId,
              title: Schema.String,
              source: Schema.Literals(["title", "user", "assistant"]),
            }),
          ),
        }),
      );
      expect(found.matches.map((match) => match.threadId)).toContain(boxThread);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

const ThreadPage = Schema.Struct({
  threads: Schema.Array(Schema.Struct({ threadId: ThreadId })),
  nextCursor: Schema.NullOr(Schema.Union([Schema.Finite, Schema.String])),
});
const decodeThreadPage = Schema.decodeUnknownEffect(ThreadPage);

it.effect("pages a linked environment's threads one by one, each checked against the last", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { a } = yield* setupLinked("auto");
      const page = (args: Record<string, unknown>) =>
        a
          .call("thread:laptop-full", "t3_thread_list", {
            environmentId: box.environmentId,
            allProjects: true,
            ...args,
          })
          .pipe(Effect.flatMap(({ structuredContent }) => decodeThreadPage(structuredContent)));
      const whole = yield* page({ limit: 100 });
      const seen: Array<ThreadId> = [];
      const cursors: Array<unknown> = [];
      let cursor: typeof ThreadPage.Type.nextCursor = "";
      while (cursor !== null) {
        const next: typeof ThreadPage.Type = yield* page({ limit: 1, cursor });
        seen.push(...next.threads.map((thread) => thread.threadId));
        cursors.push(next.nextCursor);
        cursor = next.nextCursor;
      }
      expect(seen).toEqual(whole.threads.map((thread) => thread.threadId));
      expect(cursors).toEqual([
        ...seen.slice(0, -1).map((threadId, index) => `${index + 1}:${threadId}`),
        null,
      ]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect.each(refusalWordings)(
  "lists every scheduled task of an environment whose list has no pages and refuses by $wording",
  ({ reworded }) =>
    Effect.gen(function* () {
      const older = yield* olderBox(
        "list_scheduled_tasks",
        ["cursor", "limit", "fields"],
        reworded,
      );
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { a } = yield* setupLinked("auto");
          for (const args of [
            {},
            { limit: 5 },
            { fields: ["enabled"] },
            { limit: 5, fields: ["enabled"] },
          ]) {
            const listed = yield* listBoxTasks(a, args);
            expect(
              listed.tasks.map((task) => task.scheduledTaskId),
              JSON.stringify(args),
            ).toEqual(boxTaskIds);
          }
          // There is no second page to give, and the first would read as one.
          const later = yield* a.call("thread:laptop-full", "list_scheduled_tasks", {
            environmentId: box.environmentId,
            projectId: boxProject,
            cursor: boxTaskIds[19],
          });
          expect(failureOf(later)?.message).toContain('"cursor"');
        }),
      ).pipe(Effect.provideService(FetchHttpClient.Fetch, older));
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("forks a thread of an older environment when the call fills in page arguments", () =>
  Effect.gen(function* () {
    const older = yield* olderBox("t3_thread_transfer", ["cursor", "limit", "fields"]);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const { a, seen } = yield* setupLinked("auto");
        const forked = yield* a.call("thread:laptop-full", "t3_thread_transfer", {
          environmentId: box.environmentId,
          threadId: boxThread,
          action: "fork",
          cursor: "",
          limit: 20,
          fields: ["status"],
        });
        expect((yield* Ref.get(seen)).stops, JSON.stringify(forked.content)).toContain(
          "thread.fork ",
        );
      }),
    ).pipe(Effect.provideService(FetchHttpClient.Fetch, older));
  }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("reads a run's thread in an environment whose read tool is older", () =>
  Effect.gen(function* () {
    const older = yield* olderBox("t3_thread_read", ["runId", "beforePosition"]);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const { a, seen } = yield* setupLinked("auto");
        for (const args of [{ runId: boxRun }, { runId: boxRun, afterPosition: 0 }, {}]) {
          const read = yield* a.call("thread:laptop-full", "t3_thread_read", {
            environmentId: box.environmentId,
            threadId: boxThread,
            ...args,
          });
          expect(read.isError, JSON.stringify(read.content)).toBe(false);
          expect(read.structuredContent).toMatchObject({ thread: { threadId: boxThread } });
        }
        expect((yield* Ref.get(seen)).reads).toHaveLength(3);
        // One the caller passes is not dropped, since the reply would be another page.
        const paged = yield* a.call("thread:laptop-full", "t3_thread_read", {
          environmentId: box.environmentId,
          threadId: boxThread,
          beforePosition: 5,
        });
        expect(failureOf(paged)?.message).toContain('Unknown argument "beforePosition"');

        // The box cannot say which run its copy lacks, so its page must not stand in for the run's.
        const unknown = yield* a.call("thread:laptop-full", "t3_thread_read", {
          environmentId: box.environmentId,
          threadId: boxThread,
          runId: "run:unknown",
        });
        expect(failureOf(unknown)?.code).toBe("run_not_found");
        const back = yield* a.call("thread:laptop-full", "t3_thread_read", {
          threadId: wentOut,
          runId: "run:came-back",
        });
        expect(back.structuredContent, JSON.stringify(back.content)).toMatchObject({
          thread: { threadId: cameBack },
          moved: { environmentId: laptop.environmentId, threadId: cameBack, followed: true },
        });
      }),
    ).pipe(Effect.provideService(FetchHttpClient.Fetch, older));
  }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("refuses what a linked environment cannot take before anything leaves", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { a, b } = yield* setupLinked("auto");
      yield* Ref.set(b.bearers, []);

      const unknown = yield* a.call("thread:laptop-full", "t3_thread_read", {
        environmentId: EnvironmentId.make("environment-elsewhere"),
        threadId: boxThread,
      });
      expect(failureOf(unknown)).toMatchObject({ code: "invalid_request" });
      expect(yield* Ref.get(b.bearers)).toEqual([]);

      // The box sees only the link's credential, so one that may not control
      // threads here may not reach them there either.
      const previewOnly = new Set<McpInvocationContext.McpCapability>(["preview"]);
      for (const [name, args] of [
        ["t3_environment_links", {}],
        ["t3_project_list", { environmentId: box.environmentId }],
        ["t3_thread_list", { environmentId: box.environmentId, projectId: boxProject }],
        ["t3_thread_read", { environmentId: box.environmentId, threadId: boxThread }],
        ["t3_thread_wait", { environmentId: box.environmentId, threadId: boxThread }],
        [
          "t3_thread_send",
          { environmentId: box.environmentId, threadId: boxThread, message: "Carry on there." },
        ],
        [
          "t3_thread_organize",
          { environmentId: box.environmentId, threadId: boxThread, action: "archive" },
        ],
        [
          "t3_thread_launch",
          {
            environmentId: box.environmentId,
            projectId: boxProject,
            title: "Start there",
            modelSelection: { instanceId: "codex", model: "gpt-5" },
            message: "Start there.",
          },
        ],
      ] as const) {
        const refused = yield* a.call("thread:laptop-full", name, args, previewOnly);
        expect(failureOf(refused), name).toMatchObject({ code: "capability_denied" });
      }
      expect(yield* Ref.get(b.bearers)).toEqual([]);

      // Work a desk's link started here never uses this laptop's links: the
      // box would see the laptop, not the desk, so its fence could not hold.
      for (const [name, args] of [
        ["t3_thread_read", { environmentId: box.environmentId, threadId: boxThread }],
        [
          "t3_thread_send",
          { environmentId: box.environmentId, threadId: boxThread, message: "From the desk." },
        ],
        [
          "t3_thread_launch",
          { environmentId: box.environmentId, projectId: boxProject, title: "x" },
        ],
      ] as const) {
        const relayed = yield* a.call("thread:laptop-from-desk", name, args);
        expect(failureOf(relayed), name).toMatchObject({ code: "capability_denied" });
      }
      expect(yield* Ref.get(b.bearers)).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

const codex = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" };
const creating = [
  {
    name: "t3_thread_send",
    args: (text: string) => ({
      environmentId: box.environmentId,
      threadId: boxThread,
      message: text,
    }),
    refused: {
      environmentId: box.environmentId,
      threadId: ThreadId.make("thread:box-missing"),
      message: "Once.",
    },
    arrived: (seen: Seen): ReadonlyArray<string | undefined> =>
      seen.sends.map((input) => input.commandId),
  },
  {
    name: "t3_thread_launch",
    args: (text: string) => ({
      environmentId: box.environmentId,
      projectId: boxProject,
      title: "Run the suite there",
      modelSelection: codex,
      message: text,
    }),
    refused: {
      environmentId: box.environmentId,
      projectId: ProjectId.make("project:box-missing"),
      title: "Run the suite there",
      modelSelection: codex,
      message: "Once.",
    },
    arrived: (seen: Seen): ReadonlyArray<string | undefined> =>
      seen.launches.map((input) => input.threadId),
  },
] as const;

/** The key an unknown outcome tells the caller to repeat with. */
const keyNamedIn = (result: McpSchema.CallToolResult) => {
  const message: string = failureOf(result)?.message ?? "";
  const key = /clientRequestId "([^"]+)"/.exec(message)?.[1];
  expect(key, message).toBeDefined();
  return key!;
};

/** Runs `test` against a linked box whose tool replies the test can lose. */
const withLossyLink = <A, E, R>(
  test: (
    linked: Effect.Success<ReturnType<typeof setupLinked>> & {
      readonly wire: ReturnType<typeof lossyFetch>;
    },
  ) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const wire = lossyFetch(yield* FetchHttpClient.Fetch);
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const linked = yield* setupLinked("full-access");
        return yield* test({ ...linked, wire });
      }),
    ).pipe(Effect.provideService(FetchHttpClient.Fetch, wire.fetch));
  }).pipe(Effect.provide(NodeHttpServer.layerTest));

it.effect.each(creating)("$name without a key repeats a lost reply under one key", (tool) =>
  withLossyLink(({ a, seen, wire }) =>
    Effect.gen(function* () {
      wire.loseReplies(tool.name, 1);
      const result = yield* a.call("thread:laptop-full", tool.name, tool.args("Once."));
      expect(result.isError, JSON.stringify(result.content)).toBe(false);
      const arrived = tool.arrived(yield* Ref.get(seen));
      expect(arrived).toHaveLength(2);
      expect(new Set(arrived).size).toBe(1);
    }),
  ),
);

it.effect.each(creating)("$name names a key that still works after a restart", (tool) =>
  withLossyLink(({ a, seen, wire }) =>
    Effect.gen(function* () {
      wire.loseReplies(tool.name, 2);
      const unknown = yield* a.call("thread:laptop-full", tool.name, tool.args("Once."));
      expect(failureOf(unknown)?.message).toContain("same thread");
      const repeated = yield* a.callAfterRestart("thread:laptop-full", tool.name, {
        ...tool.args("Once."),
        clientRequestId: keyNamedIn(unknown),
      });
      expect(repeated.isError, JSON.stringify(repeated.content)).toBe(false);
      expect(new Set(tool.arrived(yield* Ref.get(seen))).size).toBe(1);
    }),
  ),
);

it.effect.each(
  creating.flatMap((tool) => [
    { ...tool, chosen: undefined, made: "made here" },
    { ...tool, chosen: "chosen-key", made: "the caller chose" },
  ]),
)("$name sends nothing over a new link with a key $made", (tool) =>
  withLossyLink(({ a, b, seen, wire }) =>
    Effect.gen(function* () {
      wire.loseReplies(tool.name, 2);
      const unknown = yield* a.call("thread:laptop-full", tool.name, {
        ...tool.args("Once."),
        ...(tool.chosen === undefined ? {} : { clientRequestId: tool.chosen }),
      });
      const clientRequestId = keyNamedIn(unknown);
      yield* linkTo(a.links, b, "full-access");
      const before = wire.sent(tool.name);
      const arrived = tool.arrived(yield* Ref.get(seen)).length;
      const repeated = yield* a.call("thread:laptop-full", tool.name, {
        ...tool.args("Once."),
        clientRequestId,
      });
      expect(failureOf(repeated)?.message).toContain("may already be there");
      expect(wire.sent(tool.name)).toBe(before);
      expect(tool.arrived(yield* Ref.get(seen))).toHaveLength(arrived);
    }),
  ),
);

it.effect.each(creating)("$name refuses a key repeated with another text", (tool) =>
  withLossyLink(({ a, wire }) =>
    Effect.gen(function* () {
      const call = (text: string) =>
        a.call("thread:laptop-full", tool.name, {
          ...tool.args(text),
          clientRequestId: "one-key",
        });
      expect((yield* call("Once.")).isError).toBe(false);
      const before = wire.sent(tool.name);
      expect(failureOf(yield* call("Another."))).toMatchObject({ code: "invalid_request" });
      expect(wire.sent(tool.name)).toBe(before);
    }),
  ),
);

it.effect.each(creating)("$name frees a key whose call was refused", (tool) =>
  withLossyLink(({ a, b }) =>
    Effect.gen(function* () {
      const call = (args: object) =>
        a.call("thread:laptop-full", tool.name, { ...args, clientRequestId: "one-key" });
      expect((yield* call(tool.refused)).isError).toBe(true);
      // Over another link, so only a forgotten key can be sent with other text.
      yield* linkTo(a.links, b, "full-access");
      const sent = yield* call(tool.args("Once."));
      expect(sent.isError, JSON.stringify(sent.content)).toBe(false);
    }),
  ),
);

it.effect("a new scheduled task is not sent over a new link, and a change to one is", () =>
  withLossyLink(({ a, b, wire }) =>
    Effect.gen(function* () {
      const schedule = (args: Record<string, unknown>) =>
        a.call("thread:laptop-full", "schedule_task", {
          environmentId: box.environmentId,
          projectId: boxProject,
          ...args,
        });
      const create = {
        prompt: "Run the suite.",
        schedule: { type: "webhook" },
        clientRequestId: "create-key",
      };
      const change = {
        scheduledTaskId: "scheduled-task:one",
        enabled: false,
        clientRequestId: "change-key",
      };
      for (const args of [create, change]) {
        wire.loseReplies("schedule_task", 2);
        expect((yield* schedule(args)).isError).toBe(true);
      }
      yield* linkTo(a.links, b, "full-access");
      const before = wire.sent("schedule_task");
      expect(failureOf(yield* schedule(create))?.message).toContain("may already be there");
      expect(wire.sent("schedule_task")).toBe(before);
      yield* schedule(change);
      expect(wire.sent("schedule_task")).toBe(before + 1);
    }),
  ),
);

it.effect("a key that was not known to arrive stays kept when its repeat is refused", () =>
  withLossyLink(({ a, b, wire }) =>
    Effect.gen(function* () {
      const send = () =>
        a.call("thread:laptop-full", "t3_thread_send", {
          environmentId: box.environmentId,
          threadId: boxThread,
          message: "Once.",
          clientRequestId: "one-key",
        });
      wire.loseReplies("t3_thread_send", 2);
      expect((yield* send()).isError).toBe(true);
      // The address goes quiet, so the repeat cannot leave: the first attempt may still be there.
      const down = yield* send().pipe(
        Effect.provideService(FetchHttpClient.Fetch, () =>
          Promise.reject(new TypeError("Nothing answers.")),
        ),
      );
      expect(down.isError).toBe(true);
      yield* linkTo(a.links, b, "full-access");
      expect(failureOf(yield* send())?.message).toContain("may already be there");
    }),
  ),
);

it.effect("a caller without a thread is told that its key ends with its sign-in", () =>
  withLossyLink(({ a, wire }) =>
    Effect.gen(function* () {
      wire.loseReplies("t3_thread_send", 2);
      const unknown = yield* a.callAsClient(
        "t3_thread_send",
        { environmentId: box.environmentId, threadId: boxThread, message: "Once." },
        "full-access",
      );
      expect(failureOf(unknown)?.message).toContain("ends with your sign-in");
    }),
  ),
);

it.effect("a lost stop is delivered by the next attempt, over whatever link exists", () =>
  withLossyLink(({ a, b, seen, wire }) =>
    Effect.gen(function* () {
      const stop = (args: Record<string, unknown>) =>
        a.call("thread:laptop-full", "t3_thread_interrupt", {
          environmentId: box.environmentId,
          threadId: boxThread,
          clientRequestId: "stop-key",
          ...args,
        });
      wire.loseReplies("t3_thread_interrupt", 2);
      expect((yield* stop({ stop: true })).isError).toBe(true);
      yield* linkTo(a.links, b, "full-access");
      const before = (yield* Ref.get(seen)).stops.length;
      const stopped = yield* stop({ stop: true, reason: "Now." });
      expect(stopped.isError, JSON.stringify(stopped.content)).toBe(false);
      expect((yield* Ref.get(seen)).stops.length).toBeGreaterThan(before);
    }),
  ),
);

it.effect("a reused key sends a new stop or change, and repeats only a retry", () =>
  withLossyLink(({ a, wire }) =>
    Effect.gen(function* () {
      const forwarded = () => wire.calls.at(-1)?.args.clientRequestId;
      const keyOf = (name: string, args: object, send: typeof a.call = a.call) =>
        send("thread:laptop-full", name, {
          environmentId: box.environmentId,
          threadId: boxThread,
          clientRequestId: "one-key",
          ...args,
        }).pipe(Effect.map(forwarded));
      const stopped = yield* keyOf("t3_thread_interrupt", { stop: true });
      expect(yield* keyOf("t3_thread_interrupt", { stop: true })).toBe(stopped);
      expect(yield* keyOf("t3_thread_interrupt", { stop: true, runId: boxRun })).not.toBe(stopped);
      expect(yield* keyOf("t3_thread_interrupt", { stop: true }, a.callAfterRestart)).not.toBe(
        stopped,
      );
      const renamed = yield* keyOf("t3_thread_update", { action: "rename", title: "One" });
      expect(yield* keyOf("t3_thread_update", { action: "rename", title: "Two" })).not.toBe(
        renamed,
      );
      expect(yield* keyOf("t3_thread_update", { action: "rename", title: "One" })).toBe(renamed);
    }),
  ),
);

/** A `fetch` that holds a tool call until the test says whether it leaves or is refused. */
const heldCall = (native: typeof globalThis.fetch) => {
  const arrived = Promise.withResolvers<void>();
  const ending = Promise.withResolvers<"send" | "refuse">();
  const fetch: typeof globalThis.fetch = (input, init) => {
    const body = init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : "";
    const rpc: { id?: number; method?: string } = body.startsWith("{") ? JSON.parse(body) : {};
    if (rpc.method !== "tools/call") return native(input, init);
    arrived.resolve();
    return ending.promise.then((end) =>
      end === "send"
        ? native(input, init)
        : Response.json({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              isError: true,
              content: [{ type: "text", text: `{"code":"invalid_request","message":"Refused."}` }],
            },
          }),
    );
  };
  return {
    fetch,
    arrived: Effect.promise(() => arrived.promise),
    end: (how: "send" | "refuse") => Effect.sync(() => ending.resolve(how)),
  };
};

it.effect.each(["before", "after"] as const)(
  "a call refused %s another of the same key succeeds leaves the key kept",
  (order) =>
    withLossyLink(({ a, b, wire }) =>
      Effect.gen(function* () {
        const send = (fetch: typeof globalThis.fetch) =>
          a
            .call("thread:laptop-full", "t3_thread_send", {
              environmentId: box.environmentId,
              threadId: boxThread,
              message: "Once.",
              clientRequestId: "one-key",
            })
            .pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
        const refused = heldCall(wire.fetch);
        const accepted = heldCall(wire.fetch);
        const first = yield* send(refused.fetch).pipe(Effect.forkChild);
        yield* refused.arrived;
        const second = yield* send(accepted.fetch).pipe(Effect.forkChild);
        yield* accepted.arrived;
        const endings = [
          refused.end("refuse").pipe(Effect.andThen(Fiber.join(first))),
          accepted.end("send").pipe(Effect.andThen(Fiber.join(second))),
        ];
        const results = yield* Effect.all(order === "before" ? endings : endings.toReversed());
        expect(results.filter((result) => result.isError)).toHaveLength(1);
        yield* linkTo(a.links, b, "full-access");
        expect(failureOf(yield* send(wire.fetch))?.message).toContain("may already be there");
      }),
    ),
);

it.effect("a key whose concurrent calls were all refused is free again", () =>
  withLossyLink(({ a, b, wire }) =>
    Effect.gen(function* () {
      const send = (message: string, fetch: typeof globalThis.fetch) =>
        a
          .call("thread:laptop-full", "t3_thread_send", {
            environmentId: box.environmentId,
            threadId: boxThread,
            message,
            clientRequestId: "one-key",
          })
          .pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
      const one = heldCall(wire.fetch);
      const two = heldCall(wire.fetch);
      const first = yield* send("Once.", one.fetch).pipe(Effect.forkChild);
      yield* one.arrived;
      const second = yield* send("Once.", two.fetch).pipe(Effect.forkChild);
      yield* two.arrived;
      yield* one.end("refuse");
      expect((yield* Fiber.join(first)).isError).toBe(true);
      yield* two.end("refuse");
      expect((yield* Fiber.join(second)).isError).toBe(true);
      yield* linkTo(a.links, b, "full-access");
      const sent = yield* send("Another.", wire.fetch);
      expect(sent.isError, JSON.stringify(sent.content)).toBe(false);
    }),
  ),
);

const log = new TextEncoder().encode("The suite failed on line 7.");
type Laptop = Effect.Success<typeof makeLaptop>;

/** A file `caller` uploaded on the laptop and has not sent, as its tools name it. */
const stageUpload = (a: Laptop, caller: string) =>
  Effect.gen(function* () {
    const file = {
      type: "file" as const,
      name: "run.log",
      mimeType: "text/plain",
      sizeBytes: log.byteLength,
    };
    const prepared = yield* a.call(caller, "t3_attachment_prepare_upload", { upload: file });
    const { attachmentId } = prepared.structuredContent as { readonly attachmentId: string };
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.makeDirectory(a.attachmentsDir, { recursive: true });
    yield* fileSystem.writeFile(`${a.attachmentsDir}/${attachmentId}.log`, log);
    expect(waitingIn(a, attachmentId), "staged where the laptop looks for it").toBe(true);
    return { ...file, id: attachmentId };
  });

const waitingIn = (at: { readonly attachmentsDir: string }, attachmentId: string) =>
  resolveAttachmentPathById({ attachmentsDir: at.attachmentsDir, attachmentId }) !== null;

type StagedUpload = Effect.Success<ReturnType<typeof stageUpload>>;
const sendFiles = (attachments: ReadonlyArray<StagedUpload>, more: object = {}) => ({
  environmentId: box.environmentId,
  threadId: boxThread,
  message: "Look at this.",
  attachments,
  ...more,
});

/** The ids the box was given for the files of each send that left. */
const namedThere = (wire: ReturnType<typeof lossyFetch>) =>
  wire.calls
    .filter((call) => call.tool === "t3_thread_send_attachments")
    .map((call) =>
      (call.args.attachments as ReadonlyArray<{ readonly id: string }>).map(({ id }) => id),
    );

it.effect("sends a file here to a linked thread, and keeps no copy waiting", () =>
  withLossyLink(({ a, b, seen, wire }) =>
    Effect.gen(function* () {
      const upload = yield* stageUpload(a, "thread:laptop-full");
      const sent = yield* a.call(
        "thread:laptop-full",
        "t3_thread_send_attachments",
        sendFiles([upload]),
      );
      expect(sent.isError, JSON.stringify(sent.content)).toBe(false);
      const [message, ...others] = (yield* Ref.get(seen)).sends;
      expect(others).toEqual([]);
      expect(message).toMatchObject({ threadId: boxThread, text: "Look at this." });
      const [attachment] = message!.attachments;
      expect(attachment).toMatchObject({ name: "run.log", sizeBytes: log.byteLength });
      const stored = resolveAttachmentPathById({
        attachmentsDir: b.attachmentsDir,
        attachmentId: attachment!.id,
      });
      const fileSystem = yield* FileSystem.FileSystem;
      expect(new Uint8Array(yield* fileSystem.readFile(stored!))).toEqual(log);
      expect(namedThere(wire).flat()).not.toContain(upload.id);
      expect(waitingIn(a, upload.id)).toBe(false);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("sends no file another caller uploaded, nor one that never arrived", () =>
  withLossyLink(({ a, seen, wire }) =>
    Effect.gen(function* () {
      const upload = yield* stageUpload(a, "thread:laptop-full");
      const taken = yield* a.call(
        "thread:laptop-other",
        "t3_thread_send_attachments",
        sendFiles([upload]),
      );
      expect(failureOf(taken)).toMatchObject({ code: "invalid_request" });
      const short = yield* a.call(
        "thread:laptop-full",
        "t3_thread_send_attachments",
        sendFiles([{ ...upload, sizeBytes: upload.sizeBytes + 1 }]),
      );
      expect(failureOf(short)?.message).toContain("size does not match");
      expect(wire.calls).toEqual([]);
      expect((yield* Ref.get(seen)).sends).toEqual([]);
      expect(waitingIn(a, upload.id)).toBe(true);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("a repeated send names the copies its first attempt left there", () =>
  withLossyLink(({ a, seen, wire }) =>
    Effect.gen(function* () {
      const args = sendFiles([yield* stageUpload(a, "thread:laptop-full")], {
        clientRequestId: "one-key",
      });
      wire.loseReplies("t3_thread_send_attachments", 2);
      const unknown = yield* a.call("thread:laptop-full", "t3_thread_send_attachments", args);
      expect(keyNamedIn(unknown)).toBe("one-key");
      expect(waitingIn(a, args.attachments[0]!.id)).toBe(true);
      // The first repeat succeeds and leaves no file here, so the second has only the record.
      for (const attempt of ["first", "second"]) {
        const repeated = yield* a.callAfterRestart(
          "thread:laptop-full",
          "t3_thread_send_attachments",
          args,
        );
        expect(repeated.isError, `${attempt}: ${JSON.stringify(repeated.content)}`).toBe(false);
        expect(waitingIn(a, args.attachments[0]!.id)).toBe(false);
      }
      expect(wire.sent("t3_attachment_prepare_upload")).toBe(1);
      expect(new Set(namedThere(wire).flat()).size).toBe(1);
      expect(new Set((yield* Ref.get(seen)).sends.map((send) => send.commandId)).size).toBe(1);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("concurrent sends of one key copy its file there once", () =>
  withLossyLink(({ a, wire }) =>
    Effect.gen(function* () {
      const args = sendFiles([yield* stageUpload(a, "thread:laptop-full")], {
        clientRequestId: "one-key",
      });
      const send = a.call("thread:laptop-full", "t3_thread_send_attachments", args);
      const results = yield* Effect.all([send, send], { concurrency: "unbounded" });
      expect(results.map((result) => result.isError)).toEqual([false, false]);
      expect(wire.sent("t3_attachment_prepare_upload")).toBe(1);
      expect(new Set(namedThere(wire).flat()).size).toBe(1);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("a refused send keeps the file here, drops its copy, and frees its key", () =>
  withLossyLink(({ a, b, seen, wire }) =>
    Effect.gen(function* () {
      const upload = yield* stageUpload(a, "thread:laptop-full");
      const send = (more: object) =>
        a.call(
          "thread:laptop-full",
          "t3_thread_send_attachments",
          sendFiles([upload], { clientRequestId: "one-key", ...more }),
        );
      const refused = yield* send({ threadId: ThreadId.make("thread:box-missing") });
      expect(refused.isError).toBe(true);
      const [copy] = namedThere(wire).flat();
      expect(waitingIn(b, copy!)).toBe(false);
      expect(waitingIn(a, upload.id)).toBe(true);
      const sent = yield* send({});
      expect(sent.isError, JSON.stringify(sent.content)).toBe(false);
      const changed = yield* send({ message: "Look at that." });
      expect(failureOf(changed)?.message).toContain("already used");
      expect((yield* Ref.get(seen)).sends).toHaveLength(1);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("an upload cut off on its way sends nothing and says so without its URL", () =>
  withLossyLink(({ a, seen, wire }) =>
    Effect.gen(function* () {
      const upload = yield* stageUpload(a, "thread:laptop-full");
      const cut: typeof globalThis.fetch = (input, init) =>
        String(input instanceof Request ? input.url : input).includes(
          ATTACHMENT_UPLOAD_ROUTE_PREFIX,
        )
          ? Promise.reject(new TypeError("The connection was reset."))
          : wire.fetch(input, init);
      const failed = yield* a
        .call("thread:laptop-full", "t3_thread_send_attachments", sendFiles([upload]))
        .pipe(Effect.provideService(FetchHttpClient.Fetch, cut));
      expect(failureOf(failed)?.message).toBe(
        "The linked environment stopped answering mid-upload.",
      );
      expect(wire.sent("t3_thread_send_attachments")).toBe(0);
      expect(wire.sent("t3_attachment_discard")).toBe(1);
      expect((yield* Ref.get(seen)).sends).toEqual([]);
      expect(waitingIn(a, upload.id)).toBe(true);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

// A tool added without a decision here would be forwarded with no key and never repeated.
it("says what each forwarded tool does with its clientRequestId", () => {
  const keyed = [
    AttachmentToolkit,
    EnvironmentToolkit,
    OrchestratorToolkit,
    ProjectToolkit,
    PullRequestsToolkit,
    ThreadToolkit,
    WorktreeToolkit,
  ].flatMap((toolkit) =>
    Object.values(toolkit.tools).filter((tool) => {
      const { fields } = tool.parametersSchema as { readonly fields?: Record<string, unknown> };
      return (
        fields?.environmentId === OrchestratorMcpEnvironmentTarget && "clientRequestId" in fields
      );
    }),
  );
  expect(keyed.map((tool) => tool.name).toSorted()).toEqual(
    Object.keys(PeerForwarding.CLIENT_REQUEST_ID_USE).toSorted(),
  );
});
