import type { AgentAttachmentCreateUploadUrlInput } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestratorMcpFailure,
  OrchestratorMcpThreadInterruptInput,
  OrchestratorMcpThreadInterruptResult,
  OrchestratorMcpThreadReadInput,
  OrchestratorMcpThreadReadResult,
  OrchestratorMcpThreadWaitInput,
  OrchestratorMcpThreadWaitResult,
  type OrchestratorMcpEnvironmentLinksResult,
} from "@t3tools/contracts/orchestratorMcp";
import type { PeerLinkError } from "@t3tools/contracts/peerLink";
import { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as Stream from "effect/Stream";
import * as Struct from "effect/Struct";
import type * as Tool from "effect/ai/Tool";

import { runtimeModeRank } from "../mcp/delegatedTaskModes.ts";
import { assertNotLinked } from "../mcp/linkOrigin.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import {
  DEFAULT_WAIT_TIMEOUT_MS,
  MAX_WAIT_TIMEOUT_MS,
  readCaller,
  unavailable,
  validateThreadWaitTimeoutMs,
} from "../mcp/threadAccess.ts";
import { AttachmentToolkit } from "../mcp/toolkits/attachment/tools.ts";
import { refusesArgument } from "../mcp/unknownArguments.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";
import * as LastUsedDevice from "../orchestration-v2/LastUsedDevice.ts";
import * as PeerSends from "./PeerSends.ts";

type Scope = McpInvocationContext.McpInvocationScope;

/**
 * What a forwarded tool does with its `clientRequestId`. `creates` starts something there, so its
 * key is kept with its link; `repeats` is safe to send over any link; `finds` only reads with it.
 */
export const CLIENT_REQUEST_ID_USE: Readonly<Record<string, "creates" | "repeats" | "finds">> = {
  t3_thread_send: "creates",
  t3_thread_send_attachments: "creates",
  t3_thread_launch: "creates",
  t3_thread_interrupt: "repeats",
  t3_thread_update: "repeats",
  t3_thread_list: "finds",
  schedule_task: "creates",
};

/** `schedule_task` with a `scheduledTaskId` changes that task and creates nothing. */
const clientRequestIdUse = (toolName: string, args: Record<string, unknown>) =>
  toolName === "schedule_task" && args.scheduledTaskId !== undefined
    ? "repeats"
    : CLIENT_REQUEST_ID_USE[toolName];

/** A key the caller knows the call by, for a call made on its behalf under another. */
export interface SendKey {
  readonly operation: string;
  readonly clientRequestId: string;
  /** The caller passed none, so it was made here. */
  readonly madeHere: boolean;
  /** What the caller asked for, which a repeat must match. */
  readonly asked: unknown;
}

/** A file waiting here that a forwarded call names, to go there with it. */
export interface OutgoingUpload {
  readonly id: string;
  readonly file: typeof AgentAttachmentCreateUploadUrlInput.Type;
  readonly bytes: Stream.Stream<Uint8Array, OrchestratorMcpFailure>;
}

export interface ForwardOptions {
  readonly sendKey?: SendKey | undefined;
  /**
   * Opens the pending uploads among the call's `attachments`, refusing any the caller may not
   * send. Without it, a call that carries attachments is refused.
   */
  readonly openUploads?: Effect.Effect<ReadonlyArray<OutgoingUpload>, OrchestratorMcpFailure>;
  /**
   * Arguments an older peer may refuse as unknown. The call is then made again without them, and
   * without the others in their group.
   */
  readonly droppable?: ReadonlyArray<ReadonlyArray<string>> | undefined;
}

/**
 * Runs T3 MCP tools in a linked environment for an agent here. The tool's own
 * declaration checks the agent here first; the linked environment then holds
 * the call to the link's access, narrowed to the agent's modes, which every
 * forwarded call carries.
 */
export class PeerForwarding extends Context.Service<
  PeerForwarding,
  {
    /**
     * Runs `tool` in the linked environment `environmentId` with `params`. A
     * `t3_thread_wait` goes in pieces short enough to survive any route.
     */
    readonly call: <T extends Tool.Any>(
      scope: Scope,
      tool: T,
      environmentId: EnvironmentId,
      params: Tool.Parameters<T>,
      options?: ForwardOptions,
    ) => Effect.Effect<Tool.Success<T>, OrchestratorMcpFailure>;
    /**
     * Copies a file there as a pending upload of the caller's and returns its id there, which
     * `beforeSend` learns before any byte leaves.
     */
    readonly upload: <E, E2 = never>(
      scope: Scope,
      environmentId: EnvironmentId,
      file: typeof AgentAttachmentCreateUploadUrlInput.Type,
      bytes: Stream.Stream<Uint8Array, E>,
      beforeSend?: (attachmentId: string) => Effect.Effect<void, E2>,
    ) => Effect.Effect<string, OrchestratorMcpFailure | E | E2>;
    /** `t3_thread_read` there, of its own copy. Older peers refuse `runId`, which `call` handles. */
    readonly readThread: (
      scope: Scope,
      environmentId: EnvironmentId,
      input: Omit<OrchestratorMcpThreadReadInput, "runId">,
    ) => Effect.Effect<OrchestratorMcpThreadReadResult, OrchestratorMcpFailure>;
    /** `t3_thread_interrupt` there. */
    readonly interruptThread: (
      scope: Scope,
      environmentId: EnvironmentId,
      input: OrchestratorMcpThreadInterruptInput,
    ) => Effect.Effect<OrchestratorMcpThreadInterruptResult, OrchestratorMcpFailure>;
    /** `t3_thread_wait` there, bounded like a local wait. */
    readonly waitForThread: (
      scope: Scope,
      environmentId: EnvironmentId,
      input: OrchestratorMcpThreadWaitInput,
      questionCursor?: string,
    ) => Effect.Effect<OrchestratorMcpThreadWaitResult, OrchestratorMcpFailure>;
    /** The environments this one links to, as an agent sees them. */
    readonly links: (
      scope: Scope,
    ) => Effect.Effect<OrchestratorMcpEnvironmentLinksResult, OrchestratorMcpFailure>;
  }
>()("t3/peer/PeerForwarding") {}

/** What an agent hears when it names another machine while a managed policy turns links off. */
export const linkedEnvironmentsOff = new OrchestratorMcpFailure({
  code: "capability_denied",
  message:
    "Linked environments is turned off on this machine by its organization's policy, so no tool can act on another machine. Leave out environmentId to work here.",
});

const isRuntimeMode = Schema.is(RuntimeMode);

const linkStorageFailure = (error: PeerLinkError) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message });

/** The linked environment a call names, or nothing when it names this one. */
export const remoteTarget = (scope: Scope, environmentId: EnvironmentId | undefined) =>
  environmentId === scope.environmentId ? undefined : environmentId;

/** Whether an older peer refused a `t3_thread_read` because it does not know `beforePosition`. */
export const refusesBeforePosition = (failure: {
  readonly code: string;
  readonly message: string;
}) =>
  failure.code === "invalid_request" &&
  refusesArgument(failure.message, "t3_thread_read", "beforePosition");

/**
 * A read by `tool` there, made again without each group of `optional` arguments of which an older
 * peer refuses one as unknown. `beforeDropping` runs first, and fails a read whose reply would then
 * mislead.
 */
const readWithoutRefused = <A>(
  tool: string,
  read: (args: Record<string, unknown>) => Effect.Effect<A, OrchestratorMcpFailure>,
  args: Record<string, unknown>,
  optional: ReadonlyArray<ReadonlyArray<string>>,
  beforeDropping: (
    refused: ReadonlyArray<string>,
  ) => Effect.Effect<unknown, OrchestratorMcpFailure> = () => Effect.void,
): Effect.Effect<A, OrchestratorMcpFailure> =>
  read(args).pipe(
    Effect.catch((failure) => {
      const refused =
        failure.code === "invalid_request"
          ? optional.filter((group) =>
              group.some((name) => refusesArgument(failure.message, tool, name)),
            )
          : [];
      return refused.length === 0
        ? Effect.fail(failure)
        : Effect.andThen(
            beforeDropping(refused.flat()),
            readWithoutRefused(
              tool,
              read,
              Struct.omit(args, refused.flat()),
              optional.filter((group) => !refused.includes(group)),
              beforeDropping,
            ),
          );
    }),
  );

const DISCARD_TIMEOUT = "10 seconds";

/** `attachments` as the other machine knows them, or nothing for a call without any. */
const namingCopies = (attachments: unknown, copies: PeerSends.SentUploads) =>
  Array.isArray(attachments)
    ? {
        attachments: attachments.map((attachment: unknown) =>
          Predicate.hasProperty(attachment, "id") &&
          typeof attachment.id === "string" &&
          Object.hasOwn(copies, attachment.id)
            ? { ...attachment, id: copies[attachment.id] }
            : attachment,
        ),
      }
    : {};

const make = Effect.gen(function* () {
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const links = yield* PeerLinks.PeerLinks;
  const crypto = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const sends = yield* PeerSends.make;
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagement.ThreadManagementService;

  /**
   * The caller's own limits and thread, which travel with every forwarded call: the peer sees only the
   * link's credential, so a caller that may not control threads here is refused here. Work a
   * link started never uses this environment's links, since the peer would see this
   * environment's session instead of that link, and its fence could not hold.
   */
  const forwardingCaller = (scope: Scope) =>
    readCaller().pipe(
      Effect.tap((caller) => assertNotLinked(caller, "use this environment's links")),
      Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
      Effect.provideService(ThreadManagement.ThreadManagementService, threads),
    );

  /**
   * Whose key it is. A thread keeps its keys across provider sessions and restarts; a caller
   * without one has them only as long as its sign-in.
   */
  const senderOf = (scope: Scope) =>
    scope.thread === undefined ? scope.requestNamespace : `thread:${scope.thread.threadId}`;

  /**
   * Every caller here reaches the peer as the one link session, so a retry
   * key is scoped to its caller before it leaves: two agents here reusing a
   * key never collide there, and one agent retrying gets its first result.
   */
  const scopedRequestId = (sender: string, clientRequestId: string) =>
    crypto.digest(Digest.sha256, new TextEncoder().encode(`${sender}\n${clientRequestId}`)).pipe(
      Effect.map((digest) => `fwd:${Hex.encode(digest)}`),
      Effect.orDie,
    );

  /** What to do about an unknown outcome. */
  const repeatHint = (scope: Scope, use: "creates" | "repeats", clientRequestId: string) => {
    const unknown = "The call may still have run there.";
    if (use === "repeats") {
      return `${unknown} Look there, and repeat it with clientRequestId "${clientRequestId}" if it is still needed.`;
    }
    const from =
      scope.thread === undefined
        ? "from this same sign-in, since the key ends with your sign-in."
        : "from this same thread.";
    return `${unknown} Repeat it with clientRequestId "${clientRequestId}" ${from} It happens at most once: if the machines have been linked again since, nothing is sent, so look there instead.`;
  };

  /**
   * The calls in flight under each kept key. Calls of one key share its record, so only the last
   * to end may drop it, and only if none of them can have reached the other machine.
   */
  const inFlight = new Map<
    string,
    { calls: number; claimed: boolean; spared: boolean; uploads?: PeerSends.SentUploads }
  >();
  // Claiming and releasing a key each read and write both the record and its count.
  const keys = yield* Semaphore.make(1);
  // Calls of one key copy its files there once, so all of them name the same copies.
  const copying = yield* KeyedLock.make<string>();

  /**
   * Keeps the key with its link before the first attempt, since the other machine knows it only
   * over that link. Returns the link to send over, and `release`, which every call that got one
   * must run when it ends. It answers with the copies there that the freed key leaves unused.
   */
  const keepKey = Effect.fn("PeerForwarding.keepKey")(function* (
    send: PeerSends.PeerSendKey,
    asked: unknown,
    madeHere: boolean,
  ) {
    const secretName = Option.getOrUndefined(
      yield* links.secretName(send.environmentId).pipe(Effect.mapError(linkStorageFailure)),
    );
    const record = {
      ...send,
      sentHash: canonicalJsonDigest(asked),
      secretName: secretName ?? "",
      madeHere,
    };
    // Without a link nothing can leave, so only an earlier record matters.
    const { kept, fresh } =
      secretName === undefined
        ? { kept: yield* sends.find(send), fresh: false }
        : yield* sends.claim(record);
    if (Option.isSome(kept)) {
      if (kept.value.sentHash !== record.sentHash) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `clientRequestId ${send.clientRequestId} was already used for a different ${send.operation} call, so nothing was sent. Use a new clientRequestId.`,
        });
      }
      if (kept.value.secretName !== record.secretName) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `clientRequestId ${send.clientRequestId} was first sent over an earlier link to that environment, which cannot recognise it now, so nothing was sent. The first attempt may already be there: look before sending it under a new clientRequestId.`,
        });
      }
    }
    const id = canonicalJsonDigest([
      send.sender,
      send.operation,
      send.environmentId,
      send.clientRequestId,
    ]);
    const group = inFlight.get(id) ?? { calls: 0, claimed: false, spared: false };
    group.calls += 1;
    group.claimed ||= fresh;
    inFlight.set(id, group);
    return {
      id,
      // Empty matches no credential, so a link made just now is not sent over unrecorded.
      secretName: secretName ?? "",
      uploads: Effect.map(sends.find(send), (row) => Option.getOrUndefined(row)?.uploads),
      keepUploads: (uploads: PeerSends.SentUploads) =>
        Effect.suspend(() => {
          group.uploads = uploads;
          return sends.keepUploads(send, uploads);
        }),
      onUnknown: Effect.suspend(() => {
        group.spared = true;
        // Another call of the same made key may have succeeded and removed it.
        return secretName === undefined
          ? Effect.void
          : Effect.asVoid(sends.claim({ ...record, uploads: group.uploads }));
      }),
      release: Effect.fn("PeerForwarding.releaseKey")(function* (
        exit: Exit.Exit<unknown, unknown>,
      ) {
        group.calls -= 1;
        // A call that was interrupted may have left.
        group.spared ||= Exit.isSuccess(exit) || Exit.hasInterrupts(exit);
        if (group.calls === 0) inFlight.delete(id);
        const row = yield* sends.find(send);
        if (Option.isNone(row)) return [];
        // A key made here is of no further use once the caller has its result. One no call
        // of which ran is free again, unless an earlier attempt may have.
        const done =
          (Exit.isSuccess(exit) && row.value.madeHere) ||
          (group.calls === 0 && group.claimed && !group.spared);
        if (done) yield* sends.remove(send);
        return done && Exit.isFailure(exit) ? Object.values(row.value.uploads ?? {}) : [];
      }, keys.withPermits(1)),
    };
  }, keys.withPermits(1));

  /**
   * The linked environment refuses a mode above the link's access too, but as
   * "broader than parent mode", which misleads when the parent here is broader.
   * A read-only link refuses the launch there with its own capability error,
   * and an expired one is left to say it expired.
   */
  const assertWithinLinkAccess = Effect.fn("PeerForwarding.assertWithinLinkAccess")(function* (
    environmentId: EnvironmentId,
    requested: unknown,
  ) {
    if (!isRuntimeMode(requested)) return;
    const link = yield* links.get(environmentId).pipe(Effect.mapError(linkStorageFailure));
    if (Option.isNone(link)) return;
    if (DateTime.isLessThanOrEqualTo(link.value.expiresAt, yield* DateTime.now)) return;
    const { label, access } = link.value;
    // oxlint-disable-next-line t3code/no-raw-link-level -- sending side: only the other environment knows its policy, and it decides.
    if (access === "read-only" || runtimeModeRank(requested) <= runtimeModeRank(access)) return;
    return yield* new OrchestratorMcpFailure({
      code: "runtime_mode_escalation_denied",
      message: `Linked environment "${label}" was linked with ${access} access, so work there cannot run in ${requested}. Omit runtimeMode to run it at a mode up to ${access}, or link it again with broader access.`,
    });
  });

  /** Tool and contract schemas are plain data: they encode and decode without services. */
  const forward = Effect.fn("PeerForwarding.forward")(function* <A>(
    scope: Scope,
    toolName: string,
    parameters: Schema.Top,
    success: Schema.Top,
    environmentId: EnvironmentId,
    params: unknown,
    options: {
      readonly questionCursor?: string | undefined;
      readonly sendKey?: SendKey | undefined;
      readonly openUploads?: ForwardOptions["openUploads"];
      /** Said of an unknown outcome when the key is not one the caller can repeat. */
      readonly hint?: string;
    } = {},
  ) {
    const { caller, limits } = yield* forwardingCaller(scope);
    const encoded = (yield* Schema.encodeUnknownEffect(parameters as Schema.Encoder<unknown>)(
      params,
    ).pipe(Effect.mapError(unavailable))) as Record<string, unknown>;
    const { environmentId: _target, ...args } = encoded;
    yield* assertWithinLinkAccess(environmentId, args.runtimeMode);
    const { openUploads } = options;
    if (
      openUploads === undefined &&
      Array.isArray(args.attachments) &&
      args.attachments.length > 0
    ) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "A launch in a linked environment cannot carry attachments yet.",
      });
    }
    const use = clientRequestIdUse(toolName, args);
    const { clientRequestId: passed, ...unkeyed } = args;
    const makesKey = use === "creates" || use === "repeats";
    const clientRequestId =
      typeof passed === "string"
        ? passed
        : makesKey
          ? yield* random.uuidV4().pipe(Effect.orDie)
          : undefined;
    const keySender = senderOf(scope);
    if (clientRequestId !== undefined) {
      // A stop or change must not be taken for an earlier one that shared its key: it counts as a
      // repeat only when it says the same within one provider session.
      args.clientRequestId =
        use === "repeats"
          ? yield* scopedRequestId(
              scope.requestNamespace,
              `${clientRequestId}\n${canonicalJsonDigest(unkeyed)}`,
            )
          : yield* scopedRequestId(keySender, clientRequestId);
    }
    const shownKey = options.sendKey?.clientRequestId ?? clientRequestId;
    const keyed =
      use === "creates" && shownKey !== undefined
        ? {
            send: {
              sender: keySender,
              operation: options.sendKey?.operation ?? toolName,
              environmentId,
              clientRequestId: shownKey,
            },
            asked: options.sendKey === undefined ? unkeyed : options.sendKey.asked,
            madeHere: options.sendKey?.madeHere ?? typeof passed !== "string",
          }
        : undefined;
    // So a message sent there names the thread that sent it, even to a client that cannot reach here.
    const sender =
      caller === undefined
        ? undefined
        : {
            environmentId: scope.environmentId,
            threadId: caller.id,
            title: caller.title,
          };
    // Only a full-access link is the user's own, so only it learns where they are.
    const userDevice =
      caller === undefined
        ? undefined
        : yield* links.get(environmentId).pipe(
            Effect.flatMap((link) =>
              // oxlint-disable-next-line t3code/no-raw-link-level -- sending side: how far this environment trusts the link.
              Option.isSome(link) && link.value.access === "full-access"
                ? LastUsedDevice.userDeviceHeader(sql, caller.id)
                : Effect.undefined,
            ),
            // The call matters, and the device is only a hint.
            Effect.orElseSucceed(() => undefined),
          );
    const attempt = (
      kept?: Effect.Success<ReturnType<typeof keepKey>>,
      uploads: PeerSends.SentUploads = {},
    ) =>
      peers.call({
        environmentId,
        tool: toolName,
        questionCursor: options.questionCursor,
        arguments: { ...args, ...namingCopies(args.attachments, uploads) },
        limits,
        ...(sender === undefined ? {} : { sender }),
        ...(userDevice === undefined ? {} : { userDevice }),
        ...((use === "creates" || use === "repeats") && shownKey !== undefined
          ? {
              repeat: {
                hint: options.hint ?? repeatHint(scope, use, shownKey),
                onUnknown: kept?.onUnknown ?? Effect.void,
              },
            }
          : {}),
        secretName: kept?.secretName,
        success: success as Schema.Decoder<A>,
      });
    if (keyed === undefined) return yield* attempt();
    return yield* Effect.acquireUseRelease(
      keepKey(keyed.send, keyed.asked, keyed.madeHere),
      (kept) =>
        openUploads === undefined
          ? attempt(kept)
          : copyUploads(scope, environmentId, kept, openUploads).pipe(
              Effect.flatMap((uploads) => attempt(kept, uploads)),
            ),
      (kept, exit) =>
        Effect.flatMap(kept.release(exit), (unused) => discard(scope, environmentId, unused)),
    );
  });

  /**
   * The copies there of the files a call sends, made on its key's first call and kept with the
   * key. A repeat may come after the files here are gone, so it looks for the copies first.
   */
  const copyUploads = (
    scope: Scope,
    environmentId: EnvironmentId,
    kept: Effect.Success<ReturnType<typeof keepKey>>,
    openUploads: Effect.Effect<ReadonlyArray<OutgoingUpload>, OrchestratorMcpFailure>,
  ) =>
    copying.withLock(
      kept.id,
      Effect.gen(function* () {
        const earlier = yield* kept.uploads;
        if (earlier !== undefined) return earlier;
        const files = yield* openUploads;
        const copies: Record<string, string> = {};
        yield* Effect.forEach(
          files,
          ({ id, file, bytes }) =>
            upload(scope, environmentId, file, bytes, (copy) =>
              Effect.sync(() => {
                copies[id] = copy;
              }),
            ),
          { discard: true },
        ).pipe(Effect.tapError(() => discard(scope, environmentId, Object.values(copies))));
        yield* kept.keepUploads(copies);
        return copies;
      }),
    );

  /** Best effort: the other machine drops pending uploads by itself in time. */
  const discard = (scope: Scope, environmentId: EnvironmentId, ids: ReadonlyArray<string>) =>
    Effect.forEach(
      ids,
      (attachmentId) =>
        call(scope, AttachmentToolkit.tools.t3_attachment_discard, environmentId, {
          attachmentId,
        }),
      { discard: true },
    ).pipe(Effect.interruptible, Effect.timeout(DISCARD_TIMEOUT), Effect.ignore);

  const readThread: PeerForwarding["Service"]["readThread"] = (scope, environmentId, input) =>
    forward<OrchestratorMcpThreadReadResult>(
      scope,
      "t3_thread_read",
      OrchestratorMcpThreadReadInput,
      OrchestratorMcpThreadReadResult,
      environmentId,
      input,
    );

  const interruptThread: PeerForwarding["Service"]["interruptThread"] = (
    scope,
    environmentId,
    input,
  ) =>
    forward<OrchestratorMcpThreadInterruptResult>(
      scope,
      "t3_thread_interrupt",
      OrchestratorMcpThreadInterruptInput,
      OrchestratorMcpThreadInterruptResult,
      environmentId,
      input,
      // The key is this environment's own, and the stop is sent again until it gets there.
      { hint: "The stop may still have run there. Stopping again is safe." },
    );

  const waitForThread: PeerForwarding["Service"]["waitForThread"] = (
    scope,
    environmentId,
    input,
    questionCursor,
  ) =>
    forward<OrchestratorMcpThreadWaitResult>(
      scope,
      "t3_thread_wait",
      OrchestratorMcpThreadWaitInput,
      OrchestratorMcpThreadWaitResult,
      environmentId,
      {
        ...input,
        timeoutMs: Math.min(
          MAX_WAIT_TIMEOUT_MS,
          Math.max(1, input.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS),
        ),
      },
      { questionCursor },
    );

  // While a policy turns links off, agents start nothing over them. Tasks already running there
  // keep following through readThread, waitForThread and interruptThread, so they still finish.
  const requireEnabled =
    links.disabled === undefined ? Effect.void : Effect.fail(linkedEnvironmentsOff);

  // Older peers page some cursorless reads forward; ask for the newest page, as a read here gets.
  const forwardRead = <A>(
    read: (args: unknown) => Effect.Effect<A, OrchestratorMcpFailure>,
    scope: Scope,
    environmentId: EnvironmentId,
    input: OrchestratorMcpThreadReadInput,
  ) => {
    // Its wait knows `runId` and fails with `run_not_found` where its read would answer regardless.
    const confirmRun = (refused: ReadonlyArray<string>) =>
      refused.includes("runId")
        ? waitForThread(scope, environmentId, {
            threadId: input.threadId,
            runId: input.runId,
            timeoutMs: 1,
          })
        : Effect.void;
    return input.afterPosition === undefined && input.beforePosition === undefined
      ? readWithoutRefused(
          "t3_thread_read",
          read,
          { ...input, beforePosition: Number.MAX_SAFE_INTEGER },
          [["beforePosition"], ["runId"]],
          confirmRun,
        )
      : readWithoutRefused("t3_thread_read", read, input, [["runId"]], confirmRun);
  };

  const call: PeerForwarding["Service"]["call"] = (scope, tool, environmentId, params, options) => {
    const forwardTool = (
      args: unknown,
    ): Effect.Effect<Tool.Success<typeof tool>, OrchestratorMcpFailure> =>
      forward(
        scope,
        tool.name,
        tool.parametersSchema,
        tool.successSchema,
        environmentId,
        args,
        options,
      );
    const forwarded: Effect.Effect<
      Tool.Success<typeof tool>,
      OrchestratorMcpFailure
    > = tool.name === "t3_thread_wait"
      ? (validateThreadWaitTimeoutMs((params as OrchestratorMcpThreadWaitInput).timeoutMs).pipe(
          Effect.flatMap((timeoutMs) =>
            waitForThread(scope, environmentId, {
              ...(params as OrchestratorMcpThreadWaitInput),
              timeoutMs,
            }),
          ),
        ) as Effect.Effect<Tool.Success<typeof tool>, OrchestratorMcpFailure>)
      : tool.name === "t3_thread_read"
        ? forwardRead(forwardTool, scope, environmentId, params as OrchestratorMcpThreadReadInput)
        : options?.droppable === undefined
          ? forwardTool(params)
          : readWithoutRefused(
              tool.name,
              forwardTool,
              params as Record<string, unknown>,
              options.droppable,
            );
    return Effect.andThen(requireEnabled, forwarded);
  };

  const upload: PeerForwarding["Service"]["upload"] = Effect.fn("PeerForwarding.upload")(
    function* (scope, environmentId, file, bytes, beforeSend) {
      const { attachmentId, relativeUrl } = yield* call(
        scope,
        AttachmentToolkit.tools.t3_attachment_prepare_upload,
        environmentId,
        { upload: file },
      );
      if (beforeSend !== undefined) yield* beforeSend(attachmentId);
      yield* peers.upload({
        environmentId,
        relativeUrl,
        bytes,
        sizeBytes: file.sizeBytes,
        mimeType: file.mimeType,
      });
      return attachmentId;
    },
  );

  /**
   * The next step for an agent whose machine is not linked: without it, an
   * empty list reads as a dead end and agents go looking elsewhere.
   */
  const NOT_LISTED =
    "Not listed: not linked yet. Call t3_environment_link with a hint from the user's words.";

  const listLinks: PeerForwarding["Service"]["links"] = Effect.fn("PeerForwarding.listLinks")(
    function* (scope) {
      yield* forwardingCaller(scope);
      yield* requireEnabled;
      const listed = yield* links.list.pipe(Effect.mapError(linkStorageFailure));
      return {
        environmentId: scope.environmentId,
        links: listed.map((link) => ({
          environmentId: link.environmentId,
          label: link.label,
          status: link.status,
          access: link.access,
          expiresAt: DateTime.formatIso(link.expiresAt),
          lastError: link.lastError,
        })),
        notListed: NOT_LISTED,
      };
    },
  );

  return PeerForwarding.of({
    call,
    upload,
    readThread,
    interruptThread,
    waitForThread,
    links: listLinks,
  });
});

export const layer = Layer.effect(PeerForwarding, make);
