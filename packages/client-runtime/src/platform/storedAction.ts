import {
  CommandId,
  EnvironmentId,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  PlanId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts/baseSchemas";
import { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  OrchestrationV2CreationSource,
  OrchestrationV2SeenThread,
  OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts/orchestrationV2";
import {
  ProviderApprovalDecision,
  ProviderInteractionMode,
  ProviderUserInputAnswers,
  RuntimeMode,
} from "@t3tools/contracts/providerPolicy";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

const writtenFields = {
  messageId: MessageId,
  text: Schema.String,
  context: Schema.optionalKey(OrchestrationMessageContext),
  modelSelection: Schema.optionalKey(ModelSelection),
  creationSource: OrchestrationV2CreationSource,
  /** The modes chosen with the message, where they differ from the ones shown. */
  runtimeMode: Schema.optionalKey(RuntimeMode),
  interactionMode: Schema.optionalKey(ProviderInteractionMode),
  titleSeed: Schema.optionalKey(TrimmedNonEmptyString),
  /** Starts a new provider session (`/clear`). */
  freshContext: Schema.optionalKey(Schema.Literal(true)),
  sourcePlanRef: Schema.optionalKey(Schema.Struct({ threadId: ThreadId, planId: PlanId })),
};
const messageFields = {
  ...writtenFields,
  /** What the server already holds. Files that are still on the device are in the entry's `local`. */
  attachments: Schema.Array(ChatAttachment),
  /** Absent where the app did not record it, as for every entry with `local`. */
  seen: Schema.optionalKey(OrchestrationV2SeenThread),
};

/** What a person did, exactly as they did it. How it is sent is decided at delivery. */
export const StoredAction = Schema.Union([
  Schema.Struct({ type: Schema.Literal("message"), ...messageFields }),
  /** A message the person asked to run after the current work. */
  Schema.Struct({ type: Schema.Literal("queued-message"), ...messageFields }),
  Schema.Struct({ type: Schema.Literal("steer"), targetRunId: RunId, ...messageFields }),
  Schema.Struct({ type: Schema.Literal("restart"), targetRunId: RunId, ...messageFields }),
  /** Compacts before a message, and only while the run shown is still the latest. */
  Schema.Struct({
    type: Schema.Literal("compact"),
    messageId: MessageId,
    creationSource: OrchestrationV2CreationSource,
    seen: OrchestrationV2SeenThread,
  }),
  /** The first message of a thread, which may already exist and be empty. */
  Schema.Struct({
    type: Schema.Literal("new-thread"),
    launch: OrchestrationV2ThreadLaunchInput.mapFields(Struct.omit(["commandId", "threadId"])),
  }),
  /**
   * The first message of a thread whose launch is not known yet: its files are not uploaded, or its
   * pull request is not checked out. The rest of it is in the entry's `local`.
   */
  Schema.Struct({ type: Schema.Literal("new-thread-draft"), ...writtenFields }),
  Schema.Struct({
    type: Schema.Literal("answer"),
    requestId: RuntimeRequestId,
    decision: Schema.optionalKey(ProviderApprovalDecision),
    feedback: Schema.optionalKey(Schema.String),
    answers: Schema.optionalKey(ProviderUserInputAnswers),
    modelSelection: Schema.optionalKey(ModelSelection),
    seen: OrchestrationV2SeenThread,
  }),
  Schema.Struct({ type: Schema.Literal("dismiss"), requestId: RuntimeRequestId }),
  Schema.Struct({ type: Schema.Literal("stop"), runId: RunId }),
  Schema.Struct({ type: Schema.Literal("settle") }),
  Schema.Struct({ type: Schema.Literal("snooze"), snoozedUntil: IsoDateTime }),
]);
export type StoredAction = typeof StoredAction.Type;
export type StoredActionOf<Type extends StoredAction["type"]> = Extract<
  StoredAction,
  { readonly type: Type }
>;
export type TriageAction = StoredActionOf<"settle" | "snooze">;
export type MessageAction = StoredActionOf<"message" | "queued-message" | "steer" | "restart">;

/** The newest point reached in one run of a server. */
export const HistoryCursor = Schema.Struct({
  eventLogId: TrimmedNonEmptyString,
  sequence: NonNegativeInt,
});
export type HistoryCursor = typeof HistoryCursor.Type;

export const CommandOutboxFailure = Schema.Struct({
  /** An `OutboxFailureReason`, a refusal reason of the server, or a newer one. */
  reason: Schema.String,
  /** The server's own words. */
  detail: Schema.optionalKey(Schema.String),
  /** The thread's modes before the ones that a stock server took ahead of the refused message. */
  modesBefore: Schema.optionalKey(
    Schema.Struct({
      runtimeMode: Schema.optionalKey(RuntimeMode),
      interactionMode: Schema.optionalKey(ProviderInteractionMode),
    }),
  ),
});
export type CommandOutboxFailure = typeof CommandOutboxFailure.Type;

export const CommandOutboxEntry = Schema.Struct({
  commandId: CommandId,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  action: StoredAction,
  queuedAt: Schema.DateTimeUtcFromString,
  shown: Schema.Struct({
    /**
     * The thread as the person saw it. A kind that needs it unchanged is dropped if it differs. Null
     * for a kind that does not need it.
     */
    thread: Schema.NullOr(Schema.String),
    latestRunId: Schema.NullOr(RunId),
    /** Names the thread in a notice after it left the list. */
    title: Schema.optionalKey(Schema.String),
    /** The thread had no messages, and none of this device waited ahead of this one. */
    isEmpty: Schema.optionalKey(Schema.Literal(true)),
    /** The latest run in what a stock server can be compared by. It may issue a run id again. */
    run: Schema.optionalKey(
      Schema.Struct({
        requestedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
        stopRequested: Schema.Boolean,
      }),
    ),
    /** The modes that messages of this device waiting ahead of this one choose. */
    modesAhead: Schema.optionalKey(
      Schema.Struct({
        runtimeModes: Schema.Array(RuntimeMode),
        interactionModes: Schema.Array(ProviderInteractionMode),
      }),
    ),
  }),
  /**
   * `attempted` is stored before the command is sent, and the content never changes from then on:
   * servers recognise a repeat by its id alone. `failed` stays until the person dismisses it. An
   * entry with `local` stays `waiting` while its app sends it, always under the entry's id.
   */
  state: Schema.Literals(["waiting", "attempted", "failed"]),
  failure: Schema.optionalKey(CommandOutboxFailure),
  /** The person let the messages behind this failed one go. */
  letsPass: Schema.optionalKey(Schema.Literal(true)),
  /** The person chose to send it as it is, after what changed in the thread was shown. */
  confirmed: Schema.optionalKey(Schema.Literal(true)),
  /**
   * Until when, in epoch milliseconds, the attempt can still be under way. Another tab that finds
   * the entry does not give up on it before that.
   */
  inFlightUntil: Schema.optionalKey(Schema.Number),
  /**
   * A message whose machine left the list. It is `failed`, so that no version sends it, whatever
   * machine has its environment id by then.
   */
  setAside: Schema.optionalKey(
    Schema.Struct({
      machine: Schema.String,
      /** Signed out of. The message waits for this account, and nobody else is told of it. */
      account: Schema.optionalKey(Schema.String),
      state: Schema.Literals(["waiting", "attempted", "failed"]),
      /** Text that was never sent, such as a draft. It is only ever shown. */
      draft: Schema.optionalKey(Schema.Literal(true)),
    }),
  ),
  /** Took the place of an attempted entry of the same kind, which may have reached the server. */
  replacedAttempted: Schema.optionalKey(Schema.Literal(true)),
  /**
   * The newest point the device had reached at the first attempt and in every run of the server
   * since. None is ever dropped: a server that lacks one of them was restored from a backup.
   */
  cursors: Schema.Array(HistoryCursor),
  /**
   * What only the app that wrote the entry can read, such as the files it has yet to upload. That
   * app alone prepares, sends, shows and removes the entry.
   */
  local: Schema.optionalKey(Schema.Unknown),
});
export type CommandOutboxEntry = typeof CommandOutboxEntry.Type;
export type CommandOutboxEntries = ReadonlyArray<CommandOutboxEntry>;
