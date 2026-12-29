import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as PlatformError from "effect/PlatformError";

import type { OrchestrationEffectRequestV2 } from "../../src/orchestration-v2/EffectOutbox.ts";
import type * as Orchestrator from "../../src/orchestration-v2/Orchestrator.ts";
import type { StoredRecordName } from "../../src/orchestration-v2/StoredRecords.ts";
import { type CallMatcher, type CallOutcome, type Calls, describeCall } from "./Calls.ts";
import { summarize } from "./Match.ts";
import { type ProviderEventBuilder, ProviderEvents } from "./ProviderEvents.ts";
import { StepFailed } from "./Report.ts";
import {
  type CallReply,
  type CallView,
  makeProviderOps,
  type ProviderOp,
  type ProviderOpName,
  type ProviderOps,
} from "./ProviderOps.ts";
import { type CommandBuilder, type StoryCommand, Thread } from "./ThreadCommands.ts";

export type RunStatusSpec = OrchestrationV2Run["status"] | `${OrchestrationV2Run["status"]}:held`;

export type RejectionTag = Orchestrator.OrchestratorV2Error["_tag"];

export type Step =
  | {
      readonly _tag: "When";
      readonly commands: ReadonlyArray<StoryCommand>;
      readonly beforeEffects?: ProviderEventBuilder;
      /** Emitted and ingested before `commands`, with the effects it queued still unclaimed. */
      readonly afterEvent?: ProviderEventBuilder;
    }
  | {
      readonly _tag: "Rejected";
      readonly errorTag: RejectionTag;
      readonly message?: RegExp;
      readonly reason?: string;
    }
  | { readonly _tag: "Call"; readonly op: ProviderOp; readonly args?: unknown }
  | {
      readonly _tag: "Answer";
      readonly op: ProviderOp;
      readonly summary: string;
      readonly answer: (calls: Calls) => Effect.Effect<void, StepFailed>;
    }
  | { readonly _tag: "Emit"; readonly event: ProviderEventBuilder }
  | {
      readonly _tag: "Projection";
      readonly threadId: ThreadId;
      readonly check: (projection: OrchestrationV2ThreadProjection) => void;
    }
  | {
      readonly _tag: "Shell";
      readonly threadId: ThreadId;
      readonly check: (shell: OrchestrationV2ThreadShell, index: ShellIndexView | null) => void;
    }
  | {
      readonly _tag: "Events";
      readonly threadId: ThreadId;
      readonly check: (events: ReadonlyArray<OrchestrationV2DomainEvent>) => void;
    }
  | {
      readonly _tag: "Runs";
      readonly threadId: ThreadId;
      readonly expected: ReadonlyArray<RunStatusSpec>;
    }
  | { readonly _tag: "Absent"; readonly threadId: ThreadId }
  | {
      readonly _tag: "Run";
      readonly summary: string;
      readonly effect: Effect.Effect<void, PlatformError.PlatformError>;
    }
  | {
      readonly _tag: "Diff";
      readonly threadId: ThreadId;
      readonly fromTurnCount: number;
      readonly toTurnCount: number;
      readonly check: (diff: string) => void;
    }
  | { readonly _tag: "BackUpDatabase" }
  | { readonly _tag: "RestoreDatabase" }
  | {
      readonly _tag: "BrowserFocus";
      readonly threadId: ThreadId;
      readonly expected: boolean;
    }
  | { readonly _tag: "ResumeQueuedRuns" }
  | { readonly _tag: "InterruptCalls" }
  | { readonly _tag: "UpdateSettings"; readonly patch: ServerSettingsPatch }
  | {
      readonly _tag: "FailWrites";
      readonly failing: boolean;
      readonly effectType?: OrchestrationEffectRequestV2["type"];
    }
  | { readonly _tag: "ChangeMode"; readonly threadId: ThreadId; readonly runtimeMode: RuntimeMode }
  | { readonly _tag: "Damage"; readonly threadId: ThreadId; readonly name: StoredRecordName }
  | { readonly _tag: "Advance"; readonly by: Duration.Input }
  | {
      readonly _tag: "Reconcile";
      readonly trigger: "startup" | "shutdown";
      readonly abortInFlightCalls: boolean;
      readonly beforeEffects: ReadonlyArray<StoryCommand>;
    };

/** Story steps may be grouped; the runner flattens groups so reports point at the inner step. */
export type Steps = Step | ReadonlyArray<Step>;

/** Operation tokens that match a call on any provider instance. */
export const anyProvider = makeProviderOps();

export const when = (...commands: readonly [StoryCommand, ...Array<StoryCommand>]): Step => ({
  _tag: "When",
  commands,
});

/** Emits `event` after `command` commits and before any effect it queued, such as a turn start, runs. */
export const whenBeforeEffects = (command: CommandBuilder, event: ProviderEventBuilder): Step => ({
  _tag: "When",
  commands: [command],
  beforeEffects: event,
});

/** Dispatches `commands` after `event` is stored and before any effect it queued runs. */
export const emitBeforeEffects = (
  event: ProviderEventBuilder,
  ...commands: ReadonlyArray<StoryCommand>
): Step => ({ _tag: "When", commands, afterEvent: event });

/** Dispatch errors only differ by cause, so they need a message pattern. */
export function rejected(
  errorTag: "OrchestratorDispatchError",
  message: RegExp,
  reason?: string,
): Step;
export function rejected(
  errorTag: Exclude<RejectionTag, "OrchestratorDispatchError">,
  message?: RegExp,
  reason?: string,
): Step;
export function rejected(errorTag: RejectionTag, message?: RegExp, reason?: string): Step {
  return {
    _tag: "Rejected",
    errorTag,
    ...(message === undefined ? {} : { message }),
    ...(reason === undefined ? {} : { reason }),
  };
}

/** Checks that an unchecked pending call matches; only checked calls can be answered. */
export const call = <Name extends ProviderOpName>(
  op: ProviderOp<Name>,
  args?: CallMatcher<Name>,
): Step => ({ _tag: "Call", op, ...(args === undefined ? {} : { args }) });

/** Checks that no call of `op` is pending. */
export const notCalled = (op: ProviderOp): Step => ({
  _tag: "Answer",
  op,
  summary: "not called",
  answer: (calls) =>
    Effect.suspend(() => {
      const made = calls.pending().find((pending) => pending.op === op.op);
      return made === undefined
        ? Effect.void
        : Effect.fail(new StepFailed({ message: `unexpected ${describeCall(made)}` }));
    }),
});

/** Names one call of `op`, for answering concurrent calls out of order. */
export const tag = <Name extends ProviderOpName>(
  name: string,
  op: ProviderOp<Name>,
): ProviderOp<Name> => ({ ...op, tag: name });

const answer = <Name extends ProviderOpName>(
  op: ProviderOp<Name>,
  summary: string,
  outcome: CallOutcome<Name>,
): Step => ({ _tag: "Answer", op, summary, answer: (calls) => calls.answer(op, outcome) });

export const succeed = <Name extends ProviderOpName>(
  op: ProviderOp<Name>,
  reply?: CallReply<Name>,
): Step => answer(op, reply === undefined ? "ok" : summarize(reply), () => Exit.succeed(reply));

export const fail = <Name extends ProviderOpName>(
  op: ProviderOp<Name>,
  error:
    | ProviderAdapter.ProviderAdapterError
    | ((call: CallView<Name>) => ProviderAdapter.ProviderAdapterError),
): Step =>
  answer(op, "fail", (view) => Exit.fail(typeof error === "function" ? error(view) : error));

export const emit = (event: ProviderEventBuilder): Step => ({ _tag: "Emit", event });

export const projection = (
  threadId: ThreadId,
  check: (projection: OrchestrationV2ThreadProjection) => void,
): Step => ({ _tag: "Projection", threadId, check });

/** What the active shell index says about a thread, or null when the index omits it. */
export type ShellIndexView = { readonly mayBeLive: boolean };

/** The thread's shell row as thread lists read it from storage, with its active index entry. */
export const shell = (
  threadId: ThreadId,
  check: (shell: OrchestrationV2ThreadShell, index: ShellIndexView | null) => void,
): Step => ({ _tag: "Shell", threadId, check });

export const events = (
  threadId: ThreadId,
  check: (events: ReadonlyArray<OrchestrationV2DomainEvent>) => void,
): Step => ({ _tag: "Events", threadId, check });

export const runs = (threadId: ThreadId, expected: ReadonlyArray<RunStatusSpec>): Step => ({
  _tag: "Runs",
  threadId,
  expected,
});

export const absent = (threadId: ThreadId): Step => ({ _tag: "Absent", threadId });

export const browserFocus = (threadId: ThreadId, expected: boolean): Step => ({
  _tag: "BrowserFocus",
  threadId,
  expected,
});

/** Interrupts the work that waits for in-flight provider calls, without a Stop or a restart. */
export const interruptCalls = (): Step => ({ _tag: "InterruptCalls" });

export const resumeQueuedRuns = (): Step => ({ _tag: "ResumeQueuedRuns" });

export const updateSettings = (patch: ServerSettingsPatch): Step => ({
  _tag: "UpdateSettings",
  patch,
});

/** Runs a self-contained effect outside the server, such as a change to the workspace. */
export const run = (
  summary: string,
  effect: Effect.Effect<void, PlatformError.PlatformError>,
): Step => ({
  _tag: "Run",
  summary,
  effect,
});

/** Asks for the diff between two turns, as the diff panel does, and checks its patch. */
export const diff = (
  threadId: ThreadId,
  range: { readonly from: number; readonly to: number },
  check: (diff: string) => void,
): Step => ({
  _tag: "Diff",
  threadId,
  fromTurnCount: range.from,
  toTurnCount: range.to,
  check,
});

/** Keeps a copy of the orchestration tables for `restoreDatabase`. */
export const backUpDatabase = (): Step => ({ _tag: "BackUpDatabase" });

/** Puts the orchestration tables back as `backUpDatabase` kept them, as a restored backup does. */
export const restoreDatabase = (): Step => ({ _tag: "RestoreDatabase" });

/**
 * While `failing`, every event write fails with SQLITE_FULL or, with `effectType`, every attempt to
 * queue an effect of that type is refused.
 */
export const failWrites = (
  failing: boolean,
  effectType?: OrchestrationEffectRequestV2["type"],
): Step => ({ _tag: "FailWrites", failing, ...(effectType === undefined ? {} : { effectType }) });

/** Another build opens the database and changes the mode, without a record of who did. */
export const changeModeUnrecorded = (threadId: ThreadId, runtimeMode: RuntimeMode): Step => ({
  _tag: "ChangeMode",
  threadId,
  runtimeMode,
});

/** Leaves every record of the kind that the thread has with a value that no build can read. */
export const damage = (threadId: ThreadId, name: StoredRecordName): Step => ({
  _tag: "Damage",
  threadId,
  name,
});

export const advance = (by: Duration.Input): Step => ({ _tag: "Advance", by });

/**
 * `abortInFlightCalls` models a process death: in-flight provider calls never return.
 * `beforeEffects` commands commit before any effect recovery queued, such as a continuation, runs.
 */
export const reconcile = (
  trigger: "startup" | "shutdown" = "startup",
  options: {
    readonly abortInFlightCalls?: boolean;
    readonly beforeEffects?: ReadonlyArray<StoryCommand>;
  } = {},
): Step => ({
  _tag: "Reconcile",
  trigger,
  abortInFlightCalls: options.abortInFlightCalls === true,
  beforeEffects: options.beforeEffects ?? [],
});

/** The provider receives a turn on `threadId`, accepts it, and reports it running. */
export const turnStarts = (
  threadId: ThreadId,
  text?: string | RegExp,
  options: { readonly provider?: ProviderOps; readonly model?: string } = {},
): ReadonlyArray<Step> => {
  const { startTurn } = options.provider ?? anyProvider;
  return [
    call(startTurn, {
      threadId,
      ...(text === undefined ? {} : { text }),
      ...(options.model === undefined ? {} : { model: options.model }),
    }),
    succeed(startTurn),
    emit(ProviderEvents.turnRunning(threadId)),
  ];
};

/** The provider receives an interrupt for `threadId`'s turn, accepts it, and confirms it. */
export const turnInterrupts = (
  threadId: ThreadId,
  options: { readonly provider?: ProviderOps } = {},
): ReadonlyArray<Step> => {
  const { interruptTurn } = options.provider ?? anyProvider;
  return [
    call(interruptTurn, { threadId }),
    succeed(interruptTurn),
    emit(ProviderEvents.turnInterrupted(threadId)),
  ];
};

/** Creates `threadId` and leaves its first turn running. */
export const runningTurn = (threadId: ThreadId, prompt: string): ReadonlyArray<Step> => [
  when(Thread.create(threadId)),
  when(Thread.send(threadId, prompt)),
  ...turnStarts(threadId, prompt),
];
