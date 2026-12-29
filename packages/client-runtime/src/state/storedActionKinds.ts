import { CommandId, type RunId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Command,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2ThreadLaunchInput,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import type { CommandOutboxEntry, StoredAction, StoredActionOf } from "../platform/storedAction.ts";
import type { ThreadShellUpdate } from "./threadCommandQueue.ts";
import * as ThreadShellUpdates from "./threadShellUpdates.ts";

/** What is read from the server on the session that delivers, directly before sending. */
export interface DeliveryContext {
  /** The server's `storedCommands` capability. Stock servers lack it. */
  readonly storedCommands: boolean;
  /** The thread's newest run, one that the thread list leaves out included. */
  readonly latestRun: { readonly id: RunId; readonly working: boolean } | null;
}

export type StoredCall =
  | { readonly type: "command"; readonly command: OrchestrationV2Command }
  | { readonly type: "launch"; readonly input: OrchestrationV2ThreadLaunchInput };

type RequestAtDelivery = Pick<OrchestrationV2RuntimeRequest, "responseCapability">;
type Entry<Type extends StoredAction["type"]> = Omit<CommandOutboxEntry, "action"> & {
  readonly action: StoredActionOf<Type>;
};

interface Triage<Type extends StoredAction["type"]> {
  readonly update: (action: StoredActionOf<Type>) => ThreadShellUpdate;
  /** Whether the thread already is as the action would leave it. */
  readonly isDone: (action: StoredActionOf<Type>, thread: OrchestrationV2ThreadShell) => boolean;
  /** Whether the action has lost its meaning by `now`. */
  readonly hasEnded: (action: StoredActionOf<Type>, now: DateTime.Utc) => boolean;
}

interface Kind<Type extends StoredAction["type"]> {
  /**
   * Whether its arrival can start or steer work, which an answer does only where no provider waits
   * for it any more. After a restore such an entry is not repeated without asking, and a Stop
   * holds it back.
   */
  readonly startsWork: boolean | ((request: RequestAtDelivery) => boolean);
  /** Set for a kind that applies only to the thread as it was shown. */
  readonly triage?: Triage<Type>;
  /** What is sent for an entry that waited, in order; the last one carries the entry's id. */
  readonly calls: (entry: Entry<Type>, context: DeliveryContext) => ReadonlyArray<StoredCall>;
}
export type StoredActionKinds = { readonly [Type in StoredAction["type"]]: Kind<Type> };

const command = (value: OrchestrationV2Command): StoredCall => ({
  type: "command",
  command: value,
});

type MessageType = "message" | "queued-message" | "steer" | "restart";
type DispatchMode = Extract<OrchestrationV2Command, { type: "message.dispatch" }>["dispatchMode"];

const messageCalls = (
  { commandId, threadId, action }: Entry<MessageType>,
  dispatchMode: DispatchMode,
  { storedCommands }: DeliveryContext,
): ReadonlyArray<StoredCall> => {
  const { runtimeMode, interactionMode, seen } = action;
  const modes = {
    ...(runtimeMode === undefined ? {} : { runtimeMode }),
    ...(interactionMode === undefined ? {} : { interactionMode }),
  };
  const message = command({
    type: "message.dispatch",
    commandId,
    threadId,
    createdBy: "user",
    creationSource: action.creationSource,
    messageId: action.messageId,
    text: action.text,
    ...(action.context === undefined ? {} : { context: action.context }),
    attachments: action.attachments,
    ...(action.titleSeed === undefined ? {} : { titleSeed: action.titleSeed }),
    ...(action.modelSelection === undefined ? {} : { modelSelection: action.modelSelection }),
    ...(action.sourcePlanRef === undefined ? {} : { sourcePlanRef: action.sourcePlanRef }),
    ...(action.freshContext === undefined ? {} : { freshContext: true }),
    ...(storedCommands ? { ...modes, ...(seen === undefined ? {} : { seen }) } : {}),
    dispatchMode,
  });
  if (storedCommands) return [message];
  // A stock server takes no modes with a message.
  return [
    ...(runtimeMode === undefined
      ? []
      : [
          command({
            type: "thread.runtime-mode.set",
            commandId: CommandId.make(`${commandId}:runtime-mode`),
            threadId,
            runtimeMode,
          }),
        ]),
    ...(interactionMode === undefined
      ? []
      : [
          command({
            type: "thread.interaction-mode.set",
            commandId: CommandId.make(`${commandId}:interaction-mode`),
            threadId,
            interactionMode,
          }),
        ]),
    message,
  ];
};

/**
 * One row for each kind of stored action. None sends a `deliveryIntent`: with it the server picks a
 * run on arrival, which the person may never have seen.
 */
const KINDS: StoredActionKinds = {
  message: {
    startsWork: true,
    calls: (entry, context) => messageCalls(entry, { type: "start_immediately" }, context),
  },
  "queued-message": {
    startsWork: true,
    calls: (entry, context) => messageCalls(entry, { type: "queue_after_active" }, context),
  },
  steer: {
    startsWork: true,
    calls: (entry, context) =>
      messageCalls(entry, { type: "steer_active", targetRunId: entry.action.targetRunId }, context),
  },
  restart: {
    startsWork: true,
    calls: (entry, context) =>
      messageCalls(
        entry,
        { type: "restart_active", targetRunId: entry.action.targetRunId },
        context,
      ),
  },
  compact: {
    startsWork: true,
    calls: ({ commandId, threadId, action }, { storedCommands, latestRun }) =>
      (latestRun?.id ?? null) === action.seen.latestRunId
        ? [
            command({
              type: "message.dispatch",
              commandId,
              threadId,
              createdBy: "user",
              creationSource: action.creationSource,
              messageId: action.messageId,
              text: "/compact",
              attachments: [],
              idleCompaction: "onReturn",
              ...(storedCommands ? { seen: action.seen } : {}),
              dispatchMode: { type: "queue_after_active" },
            }),
          ]
        : [],
  },
  "new-thread": {
    startsWork: true,
    calls: ({ commandId, threadId, action }) => [
      { type: "launch", input: { ...action.launch, commandId, threadId } },
    ],
  },
  "new-thread-draft": {
    startsWork: true,
    // The app launches it, once it has worked out how.
    calls: () => [],
  },
  answer: {
    startsWork: ({ responseCapability }) => responseCapability.type === "message",
    calls: ({ commandId, threadId, action }, { storedCommands }) => {
      const { type: _type, seen, ...answer } = action;
      return [
        command({
          type: "runtime-request.respond",
          commandId,
          threadId,
          ...answer,
          ...(storedCommands ? { seen } : {}),
        }),
      ];
    },
  },
  dismiss: {
    startsWork: false,
    calls: ({ commandId, threadId, action: { requestId } }) => [
      command({ type: "thread.user-input.dismiss", commandId, threadId, requestId }),
    ],
  },
  stop: {
    startsWork: false,
    calls: ({ commandId, threadId, action: { runId } }, { storedCommands, latestRun }) => {
      const interrupt = command({
        type: "run.interrupt",
        commandId,
        threadId,
        runId,
        holdQueue: true,
      });
      if (storedCommands) return [interrupt];
      // A stock server refuses a run that ended, and its other command names none.
      if (latestRun?.id !== runId) return [];
      return [
        latestRun.working ? interrupt : command({ type: "thread.stop", commandId, threadId }),
      ];
    },
  },
  settle: {
    startsWork: false,
    triage: {
      update: () => ThreadShellUpdates.settle,
      isDone: (_action, thread) => thread.settledOverride === "settled",
      hasEnded: () => false,
    },
    calls: ({ commandId, threadId }, { latestRun }) => [
      command({
        type: "thread.settle",
        commandId,
        threadId,
        ...(latestRun === null ? {} : { expectedLatestRunId: latestRun.id }),
      }),
    ],
  },
  snooze: {
    startsWork: false,
    triage: {
      update: (action) => ThreadShellUpdates.snooze(action),
      isDone: ({ snoozedUntil }, thread) =>
        thread.snoozedUntil != null &&
        DateTime.toEpochMillis(thread.snoozedUntil) === Date.parse(snoozedUntil),
      hasEnded: ({ snoozedUntil }, now) =>
        !(Date.parse(snoozedUntil) > DateTime.toEpochMillis(now)),
    },
    calls: ({ commandId, threadId, action: { snoozedUntil } }) => [
      command({ type: "thread.snooze", commandId, threadId, snoozedUntil }),
    ],
  },
};

/** The row of the action's own kind, which the compiler cannot tie to the action through a union. */
const kindOf = (action: StoredAction) => KINDS[action.type] as Kind<StoredAction["type"]>;

export const storedCalls = (
  entry: CommandOutboxEntry,
  context: DeliveryContext,
): ReadonlyArray<StoredCall> => kindOf(entry.action).calls(entry, context);

/**
 * Whether delivering the action can start or steer work. `request` is the one that an answer
 * names, as it is at delivery; an answer without it may start work.
 */
const canStartWork = (action: StoredAction, request?: RequestAtDelivery): boolean => {
  const { startsWork } = kindOf(action);
  if (typeof startsWork === "boolean") return startsWork;
  return request === undefined || startsWork(request);
};

/** How a settle or snooze meets the thread; undefined for a kind that does not need it unchanged. */
export const triageOf = (action: StoredAction) => {
  const { triage } = kindOf(action);
  if (triage === undefined) return undefined;
  return {
    update: triage.update(action),
    isDone: (thread: OrchestrationV2ThreadShell) => triage.isDone(action, thread),
    hasEnded: (now: DateTime.Utc) => triage.hasEnded(action, now),
  };
};

/**
 * What becomes of an attempted entry when the server no longer holds all the history that the
 * device saw, so that nobody can tell whether it ran.
 */
export const afterLostHistory = (
  action: StoredAction,
  request?: RequestAtDelivery,
): "ask" | "drop" | "repeat" => {
  if (canStartWork(action, request)) return "ask";
  return kindOf(action).triage === undefined ? "repeat" : "drop";
};
