import {
  CommandId,
  EventId,
  ProjectId,
  ThreadId,
  TurnItemId,
  type RunId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2LinkOrigin,
  OrchestrationV2ProviderThread,
} from "@t3tools/contracts/orchestrationV2";
import {
  threadMoveMessageId,
  type OrchestratorMcpFailure,
  type OrchestratorMcpNativeSession,
  type OrchestratorMcpThreadImportInput,
  type OrchestratorMcpThreadImportResult,
} from "@t3tools/contracts/orchestratorMcp";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { derive as deriveId } from "@t3tools/provider-core/server/IdAllocator";
import { ProviderSessionMoveError } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { DispatchModeLimit } from "./DispatchModeLimit.ts";
import * as EventSink from "./EventSink.ts";
import * as ImportedHistory from "./importedHistory.ts";
import { movedFolderNote, movePrompt } from "./movePrompt.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const IMPORT_EVENT_PREFIX = "thread-import:v1";
const MAX_KEPT_FAILURES = 100;

/** The imported thread's events could not be written. */
export class ThreadImportWriteError extends Schema.TaggedError<ThreadImportWriteError>()(
  "ThreadImportWriteError",
  { threadId: ThreadId, cause: Schema.Defect() },
) {
  override get message(): string {
    return "The thread could not be imported.";
  }
}

/** A retried import named another project than the one the thread landed in. */
export class ThreadImportProjectMismatchError extends Schema.TaggedError<ThreadImportProjectMismatchError>()(
  "ThreadImportProjectMismatchError",
  { threadId: ThreadId, existingProjectId: ProjectId },
) {
  override get message(): string {
    return `This handoff was already imported into another project (${this.existingProjectId}).`;
  }
}

/** A retried import came over another link than the one that moved the thread here. */
export class ThreadImportOtherLinkError extends Schema.TaggedError<ThreadImportOtherLinkError>()(
  "ThreadImportOtherLinkError",
  { threadId: ThreadId },
) {
  override get message(): string {
    return "This handoff was already imported over another link.";
  }
}

export type ThreadImportError =
  | ThreadImportWriteError
  | ThreadImportOtherLinkError
  | ThreadImportProjectMismatchError;

/** A checkout an import prepared for its thread. */
export interface ImportedWorkspace {
  readonly worktreePath: string;
  readonly branch: string | null;
  readonly undo: Effect.Effect<void>;
  /** Spends resources (such as a pending upload) only after the thread is durably written. */
  readonly commit?: Effect.Effect<void>;
}

/** What reading the agent's own session needs from the caller that received it. */
export interface ReceivedSessions {
  /** The folder the thread works in when no workspace is prepared for it. */
  readonly cwd: string;
  /** The most one session may take on this machine. */
  readonly maxBytes: number;
  readonly file: (
    attachmentId: string,
  ) => Effect.Effect<
    { readonly path: string; readonly discard: Effect.Effect<void> },
    OrchestratorMcpFailure
  >;
}

type NativeSessionImport =
  | {
      readonly type: "adopted";
      readonly providerThread: OrchestrationV2ProviderThread;
      readonly undo: Effect.Effect<void>;
      /** Throws the upload away, once the thread is written and no retry needs it. */
      readonly commit: Effect.Effect<void>;
    }
  | { readonly type: "left"; readonly reason: string; readonly commit?: Effect.Effect<void> };

/**
 * Creates a thread here from another environment's conversation. Its history is run-less and
 * marked imported, so the first run gets it as context unless the agent's own session came too.
 * Ids derive from the source thread and the handoff, so a retry returns the first one's thread.
 * An import outlives its request, which a tunnel can cut; a retry waits for the same import.
 */
export class ThreadImportService extends Context.Service<
  ThreadImportService,
  {
    readonly importThread: (
      input: OrchestratorMcpThreadImportInput & {
        readonly projectId: ProjectId;
        readonly runtimeMode: RuntimeMode;
        readonly interactionMode: ProviderInteractionMode;
        readonly linkOrigin: OrchestrationV2LinkOrigin | undefined;
        /** Prepares the thread's checkout, only when this import creates the thread. */
        readonly workspace?: (
          threadId: ThreadId,
        ) => Effect.Effect<ImportedWorkspace, OrchestratorMcpFailure>;
        /** Without it an uploaded session is not read. */
        readonly sessions?: ReceivedSessions;
      },
    ) => Effect.Effect<
      OrchestratorMcpThreadImportResult,
      ThreadImportError | OrchestratorMcpFailure
    >;
  }
>()("t3/orchestration-v2/ThreadImportService") {}

/** A session is another machine's data: what breaks on it refuses the session, not the thread. */
const refuseDefects = Effect.catchDefect((cause) =>
  Effect.fail(new ProviderSessionMoveError({ reason: "It could not be read.", cause })),
);

/** The thread an import of `source` creates here, the same on every retry. */
export const importedThreadId = (
  crypto: Digest.Digest["Service"],
  source: OrchestratorMcpThreadImportInput["source"],
) =>
  crypto
    .digest(
      Digest.sha256,
      new TextEncoder().encode(`${source.environmentId}\n${source.threadId}\n${source.handoffId}`),
    )
    .pipe(
      Effect.map((digest) => ThreadId.make(`thread:import:${Hex.encode(digest).slice(0, 32)}`)),
      Effect.orDie,
    );

type ImportInput = Parameters<ThreadImportService["Service"]["importThread"]>[0];

const make = Effect.gen(function* () {
  const sink = yield* EventSink.EventSinkV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const crypto = yield* Digest.Digest;
  const adapters = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  const running = yield* FiberMap.make<
    ThreadId,
    OrchestratorMcpThreadImportResult,
    ThreadImportError | OrchestratorMcpFailure
  >();
  // A failed checkout spends its upload, so a retry that missed the answer gets it again.
  const failedUploads = new Map<
    ThreadId,
    { readonly upload: string | undefined; readonly failure: OrchestratorMcpFailure }
  >();

  const historyEvents = (
    threadId: ThreadId,
    messages: OrchestratorMcpThreadImportInput["messages"],
  ): ReadonlyArray<OrchestrationV2DomainEvent> =>
    messages.flatMap((message, index) =>
      ImportedHistory.importedMessageEvents({
        prefix: IMPORT_EVENT_PREFIX,
        threadId,
        index,
        message,
      }),
    );

  const adoptSession = Effect.fn("ThreadImportService.adoptSession")(function* (input: {
    readonly threadId: ThreadId;
    readonly instanceId: OrchestrationV2AppThread["providerInstanceId"];
    readonly session: Extract<OrchestratorMcpNativeSession, { readonly attachmentId: string }>;
    readonly sessions: ReceivedSessions;
    readonly cwd: string;
  }) {
    const { threadId, instanceId, session } = input;
    const file = yield* input.sessions.file(session.attachmentId);
    return yield* Effect.gen(function* () {
      const { driver, sessionMove } = yield* adapters.get(instanceId);
      if (driver !== session.driver || sessionMove === undefined || sessionMove === "unsupported") {
        return yield* new ProviderSessionMoveError({
          reason: "The agent on this machine cannot read it.",
        });
      }
      if (sessionMove.format !== session.format || sessionMove.version !== session.version) {
        return yield* new ProviderSessionMoveError({
          reason: "The two machines run versions that store it differently.",
        });
      }
      const { nativeThreadId, undo } = yield* sessionMove.importSession({
        threadId,
        path: file.path,
        sha256: session.sha256,
        ...(session.headId === undefined ? {} : { headId: session.headId }),
        cwd: input.cwd,
        maxBytes: input.sessions.maxBytes,
      });
      const now = yield* DateTime.now;
      const nativeRef = (nativeId: string) => ({ driver, nativeId, strength: "strong" as const });
      const providerThread: OrchestrationV2ProviderThread = {
        id: deriveId.providerThread({
          driver,
          providerInstanceId: instanceId,
          nativeThreadId,
        }),
        driver,
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: nativeRef(nativeThreadId),
        nativeConversationHeadRef: session.headId === undefined ? null : nativeRef(session.headId),
        status: "idle",
        firstRunOrdinal: null,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [],
        createdAt: now,
        updatedAt: now,
      };
      return { type: "adopted", providerThread, undo, commit: file.discard } as const;
    }).pipe(
      refuseDefects,
      Effect.catch((cause) =>
        Effect.logWarning("thread-import.session-refused", { threadId, cause }).pipe(
          Effect.as({ type: "left", reason: cause.message, commit: file.discard } as const),
        ),
      ),
    );
  });

  /** A session that cannot be read never fails the import: the transcript came with it. */
  const nativeSessionFor = (
    threadId: ThreadId,
    input: Parameters<ThreadImportService["Service"]["importThread"]>[0],
    cwd: string | undefined,
  ): Effect.Effect<NativeSessionImport | undefined> => {
    const { nativeSession: session, sessions } = input;
    if (session === undefined) return Effect.undefined;
    if ("left" in session) return Effect.succeed({ type: "left", reason: session.left });
    if (sessions === undefined) return Effect.undefined;
    return adoptSession({
      threadId,
      instanceId: input.modelSelection.instanceId,
      session,
      sessions,
      cwd: cwd ?? sessions.cwd,
    }).pipe(
      refuseDefects,
      Effect.catch((cause) =>
        Effect.logWarning("thread-import.session-refused", { threadId, cause }).pipe(
          Effect.as({ type: "left", reason: cause.message } as const),
        ),
      ),
    );
  };

  /** Says, after the imported messages, that the agent goes on from the transcript. */
  const sessionLeftEvent = (
    threadId: ThreadId,
    ordinal: number,
    reason: string,
    at: DateTime.Utc,
  ): OrchestrationV2DomainEvent => {
    const id = `${IMPORT_EVENT_PREFIX}:session-left:${threadId}`;
    return {
      id: EventId.make(id),
      type: "turn-item.updated",
      threadId,
      occurredAt: at,
      payload: {
        id: TurnItemId.make(id),
        threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal,
        status: "completed",
        title: null,
        startedAt: at,
        completedAt: at,
        updatedAt: at,
        type: "system_notice",
        message: `The agent's own session did not move with this thread, so it continues from the transcript. ${reason}`,
      },
    };
  };

  const uploadOf = (input: ImportInput) => input.bundle?.attachmentId ?? input.scratch;

  const keepFailure = (threadId: ThreadId, input: ImportInput, failure: OrchestratorMcpFailure) =>
    Effect.sync(() => {
      failedUploads.set(threadId, { upload: uploadOf(input), failure });
      const [oldest] = failedUploads.keys();
      if (failedUploads.size > MAX_KEPT_FAILURES && oldest !== undefined) {
        failedUploads.delete(oldest);
      }
    });

  const runImport = Effect.fn("ThreadImportService.runImport")(function* (
    threadId: ThreadId,
    input: ImportInput,
  ) {
    const existing = yield* threads
      .getThreadShell(threadId)
      .pipe(Effect.mapError((cause) => new ThreadImportWriteError({ threadId, cause })));
    let landed = existing;
    let workspace: ImportedWorkspace | undefined;
    let session: NativeSessionImport | undefined;
    if (existing === null) {
      workspace =
        input.workspace === undefined
          ? undefined
          : yield* input
              .workspace(threadId)
              .pipe(Effect.tapError((failure) => keepFailure(threadId, input, failure)));
      session = yield* nativeSessionFor(
        threadId,
        input,
        workspace?.worktreePath ?? input.worktreePath,
      ).pipe(Effect.onError(() => workspace?.undo ?? Effect.void));
      const adopted = session?.type === "adopted" ? session : undefined;
      const undo = Effect.andThen(adopted?.undo ?? Effect.void, workspace?.undo ?? Effect.void);
      const now = yield* DateTime.now;
      const thread: OrchestrationV2AppThread = {
        createdBy: "agent",
        creationSource: "mcp",
        id: threadId,
        projectId: input.projectId,
        title: input.title,
        ...(input.group ? { group: input.group } : {}),
        providerInstanceId: input.modelSelection.instanceId,
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
        branch: workspace === undefined ? (input.branch ?? null) : workspace.branch,
        worktreePath:
          workspace === undefined ? (input.worktreePath ?? null) : workspace.worktreePath,
        linkedPullRequest: null,
        branchPullRequest: null,
        activeProviderThreadId: adopted?.providerThread.id ?? null,
        historyOrigin: "v1_import",
        movedFrom: {
          environmentId: input.source.environmentId,
          threadId: input.source.threadId,
        },
        ...(workspace && input.subagentBranches?.length
          ? { movedSubagentBranches: input.subagentBranches.map(({ branch }) => branch) }
          : {}),
        ...(input.linkOrigin === undefined ? {} : { linkOrigin: input.linkOrigin }),
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        unsettledAt: null,
        snoozedUntil: null,
        snoozedAt: null,
        pinnedAt: input.pin?.pinnedAt ?? null,
        pinOrderKey: input.pin?.orderKey ?? null,
        ...(input.relayedQuestions === undefined
          ? {}
          : { relayedQuestions: input.relayedQuestions }),
        activeOrderKey: null,
        lastVisitedAt: null,
        deletedAt: null,
      };
      // Suspended, so that events which cannot be made undo the checkout too.
      landed = yield* Effect.suspend(() =>
        sink.write({
          events: [
            {
              id: EventId.make(`${IMPORT_EVENT_PREFIX}:thread:${threadId}:created`),
              type: "thread.created",
              threadId,
              providerInstanceId: input.modelSelection.instanceId,
              occurredAt: now,
              payload: thread,
            },
            ...historyEvents(threadId, input.messages),
            ...(adopted === undefined
              ? []
              : [
                  {
                    id: EventId.make(`${IMPORT_EVENT_PREFIX}:provider-thread:${threadId}`),
                    type: "provider-thread.updated" as const,
                    threadId,
                    driver: adopted.providerThread.driver,
                    providerInstanceId: adopted.providerThread.providerInstanceId,
                    occurredAt: now,
                    payload: adopted.providerThread,
                  },
                ]),
            ...(session?.type === "left"
              ? [sessionLeftEvent(threadId, input.messages.length + 1, session.reason, now)]
              : []),
          ],
        }),
      ).pipe(
        Effect.as(null),
        // A concurrent retry may have written the same events first.
        Effect.catchCause((cause) =>
          threads.getThreadShell(threadId).pipe(
            Effect.orElseSucceed(() => null),
            Effect.filterOrElse(
              (raced): raced is NonNullable<typeof raced> => raced !== null,
              () => Effect.failCause(cause),
            ),
          ),
        ),
        // The checkout was made for a thread that now does not exist.
        Effect.tapCause((cause) => (Cause.hasInterrupts(cause) ? Effect.void : undo)),
        // An interrupt can land after the write committed; the thread then owns the checkout.
        Effect.onInterrupt(() =>
          threads.getThreadShell(threadId).pipe(
            Effect.flatMap((written) =>
              written === null
                ? undo
                : Effect.andThen(workspace?.commit ?? Effect.void, session?.commit ?? Effect.void),
            ),
            // A lookup that fails says nothing about the write: keep the checkout.
            Effect.ignore,
          ),
        ),
        Effect.mapError((cause) => new ThreadImportWriteError({ threadId, cause })),
      );
    }
    // A retry, or the loser of a race, continues the thread only as the import that made it.
    if (landed !== null) {
      if (landed.projectId !== input.projectId) {
        return yield* new ThreadImportProjectMismatchError({
          threadId,
          existingProjectId: landed.projectId,
        });
      }
      if (landed.linkOrigin?.sessionId !== input.linkOrigin?.sessionId) {
        return yield* new ThreadImportOtherLinkError({ threadId });
      }
    }
    if (workspace?.commit !== undefined) {
      yield* workspace.commit;
    }
    if (session?.commit !== undefined) {
      yield* session.commit;
    }
    const note =
      input.continuationPrompt === undefined || input.nativeSession === undefined
        ? ""
        : yield* folderNote(threadId, input);
    const runId = yield* startContinuation(threadId, {
      ...input,
      continuationPrompt:
        input.continuationPrompt === undefined
          ? undefined
          : movePrompt(input.continuationPrompt, note),
    });
    return { threadId, projectId: input.projectId, created: landed === null, runId };
  });

  const importThread: ThreadImportService["Service"]["importThread"] = Effect.fn(
    "ThreadImportService.importThread",
  )(function* (input) {
    const threadId = yield* importedThreadId(crypto, input.source);
    const start = yield* FiberMap.runtime(running)<never>();
    // Nothing yields from this lookup to `start`, so only one import runs per thread.
    const current = FiberMap.getUnsafe(running, threadId);
    if (Option.isSome(current)) {
      yield* Fiber.await(current.value);
      return yield* importThread(input);
    }
    const failed = failedUploads.get(threadId);
    if (failed?.upload !== undefined && failed.upload === uploadOf(input)) {
      return yield* failed.failure;
    }
    failedUploads.delete(threadId);
    return yield* Fiber.join(start(threadId, runImport(threadId, input)));
  });

  const folderNote = (
    threadId: ThreadId,
    input: Parameters<ThreadImportService["Service"]["importThread"]>[0],
  ) =>
    threads.getThreadShell(threadId).pipe(
      Effect.map((thread) => thread?.worktreePath ?? input.sessions?.cwd),
      Effect.orElseSucceed(() => undefined),
      Effect.map((folder) => (folder === undefined ? "" : movedFolderNote(folder))),
    );

  /** Sends the continuation prompt once; a retry replays the same command. */
  const startContinuation = (threadId: ThreadId, input: ImportInput): Effect.Effect<RunId | null> =>
    input.continuationPrompt === undefined
      ? Effect.succeed(null)
      : threads
          .dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`command:thread-import:${threadId}:continue`),
            threadId,
            messageId: threadMoveMessageId(threadId),
            // Names where the thread came from; clients draw this message as the move's divider.
            linkedSender: {
              environmentId: input.source.environmentId,
              threadId: input.source.threadId,
              title: input.title,
            },
            text: input.continuationPrompt,
            attachments: [],
            modelSelection: input.modelSelection,
            dispatchMode: { type: "start_immediately" },
            createdBy: "agent",
            creationSource: "mcp",
          })
          .pipe(
            // The user there may have raised the thread's modes since it was imported.
            Effect.provideService(DispatchModeLimit, {
              runtimeMode: input.runtimeMode,
              interactionMode: input.interactionMode,
            }),
            Effect.flatMap(() => threads.getThreadRecords(threadId, ["runs"])),
            Effect.map(
              (records) =>
                records.runs.find((run) => run.userMessageId === threadMoveMessageId(threadId))
                  ?.id ?? null,
            ),
            // The thread already exists. Confirm the import even if its first run could not start.
            Effect.catch((cause) =>
              Effect.logWarning("thread-import.continuation-failed", { threadId, cause }).pipe(
                Effect.as(null),
              ),
            ),
          );

  return ThreadImportService.of({ importThread });
});

export const layer = Layer.effect(ThreadImportService, make);
