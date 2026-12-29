import { CommandId, type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2DispatchCommandError,
  type OrchestrationV2Run,
  type OrchestrationV2SeenThread,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadFamily,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { msg } from "gt-i18n";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as RcMap from "effect/RcMap";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SecureRandom from "effect/crypto/SecureRandom";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import { MarkedText, translatableMessage } from "../errors/translatable.ts";
import { dispatchInSession } from "../operations/commands.ts";
import {
  type CommandOutboxContents,
  CommandOutboxStore,
  serverRunOf,
  withCursor,
} from "../platform/commandOutboxStore.ts";
import type {
  CommandOutboxEntries,
  CommandOutboxEntry,
  CommandOutboxFailure,
  HistoryCursor,
  MessageAction,
  StoredActionOf,
  TriageAction,
} from "../platform/storedAction.ts";
import {
  currentSession,
  EnvironmentRpcUnavailableError,
  isAuthorizationFailure,
  isLostTransportCause,
  requestInSession,
  subscriptionRetryDelay,
} from "../rpc/client.ts";
import type { RpcSession } from "../rpc/session.ts";
import { threadKey } from "./entities.ts";
import {
  EMPTY_SHELL_STATE,
  type EnvironmentShells,
  type EnvironmentShellState,
} from "./environmentShells.ts";
import { afterLostHistory, storedCalls, triageOf } from "./storedActionKinds.ts";
import {
  asQueuedMessage,
  endedByItself,
  isMessageEntry,
  isOnThread,
  seenThread,
  shownForMessage,
  stockObjection,
  targetIsActive,
  usedSinceShown,
  waitsBehindAnother,
  withRenamedCommand,
} from "./storedMessages.ts";
import type { ThreadShellUpdate } from "./threadCommandQueue.ts";
import * as ThreadShellUpdates from "./threadShellUpdates.ts";

/** Why the device gave up on an entry by itself. A refusal has the server's reason instead. */
export type OutboxFailureReason =
  | "thread-changed"
  | "thread-gone"
  /** An attempt whose outcome nobody can tell. */
  | "history-lost"
  | "ended"
  /** Reasons that a MearCode server gives itself, found by the device for a stock one. */
  | "mode-changed"
  | "stopped-or-held"
  | "run-not-known"
  | "run-stopped"
  | "refused";

export class FilesNeedLinkError extends Schema.TaggedError<FilesNeedLinkError>()(
  "FilesNeedLinkError",
  { message: Schema.String, i18nMessage: Schema.optionalKey(MarkedText) },
) {}

/** A thread with work waiting on the device is neither settled nor snoozed. */
export class MessagesWaitError extends Schema.TaggedError<MessagesWaitError>()(
  "MessagesWaitError",
  { message: Schema.String, i18nMessage: Schema.optionalKey(MarkedText) },
) {}

const isUnavailable = Schema.is(EnvironmentRpcUnavailableError);
const isRefusal = Schema.is(OrchestrationV2DispatchCommandError);

/**
 * What the user acted on: the thread's work and every triage decision with its time. A rename,
 * tag change or visit is left out, so it does not drop the queued change. Entries are stored with
 * this text, so a change to it drops what earlier versions stored.
 */
function seenState(thread: OrchestrationV2ThreadShell, withOrder = true) {
  return JSON.stringify([
    thread.latestRunId,
    thread.status,
    thread.itemCount,
    thread.pendingRuntimeRequest?.id ?? null,
    thread.settledOverride,
    ...[
      thread.settledAt,
      thread.unsettledAt,
      thread.snoozedUntil,
      thread.snoozedAt,
      thread.pinnedAt,
    ].map((time) => (time == null ? null : DateTime.toEpochMillis(time))),
    ...(withOrder ? [[thread.pinOrderKey ?? null, thread.activeOrderKey ?? null]] : []),
  ]);
}

const isPending = (entry: CommandOutboxEntry) => entry.state !== "failed";
const isTriage = (entry: CommandOutboxEntry) =>
  isPending(entry) && triageOf(entry.action) !== undefined;
/** Whether this outbox delivers the entry. Every other kind needs checks of its own first. */
const isDeliverable = (entry: CommandOutboxEntry) =>
  isTriage(entry) || (isPending(entry) && isMessageEntry(entry));
/** One that will start work once it is delivered, whoever delivers it. */
const canStartWaiting = (entry: CommandOutboxEntry) =>
  isPending(entry) && afterLostHistory(entry.action) === "ask";
const mayHaveRun = (entry: CommandOutboxEntry) =>
  entry.state === "attempted" || entry.replacedAttempted === true;

const FIRST_RETRY_DELAY = Duration.seconds(1);
/** How many of its latest commands for a thread this device names as its own. */
const OWN_COMMANDS = 50;
/** How long an attempt waits for its answer. The connection can stay up without one. */
const SEND_TIMEOUT = Duration.seconds(60);
/** Longer than the timeout: a page in the background runs its timers late. */
const IN_FLIGHT = Duration.seconds(90);

/** Cursors are left out: they change without anything to show. */
const isSameEntry = (a: CommandOutboxEntry, b: CommandOutboxEntry) =>
  a.commandId === b.commandId && a.state === b.state;
const sameEntries = (a: CommandOutboxEntries, b: CommandOutboxEntries) =>
  a.length === b.length && a.every((entry, index) => isSameEntry(entry, b[index]!));

/** `stored` with the entries `current` already holds: storage decodes new objects on every read. */
function reuseEntries(current: CommandOutboxEntries, stored: CommandOutboxEntries) {
  const held = new Map(current.map((entry) => [entry.commandId, entry]));
  return stored.map((entry) => {
    const same = held.get(entry.commandId);
    return same !== undefined && isSameEntry(same, entry) ? same : entry;
  });
}

/** The snapshot with what waits for it on the device; the snapshot itself when nothing does. */
export function applyStoredTriage(
  snapshot: OrchestrationV2ShellSnapshot,
  entries: CommandOutboxEntries,
): OrchestrationV2ShellSnapshot {
  if (entries.length === 0) return snapshot;
  const byThread = new Map(entries.map((entry) => [entry.threadId, entry]));
  return {
    ...snapshot,
    threads: snapshot.threads.map((thread) => {
      const entry = byThread.get(thread.id);
      const update = entry && triageOf(entry.action)?.update;
      if (entry === undefined || update === undefined) return thread;
      return ThreadShellUpdates.applyOnce(entry, thread, (row) =>
        update(row, entry.queuedAt, false),
      );
    }),
  };
}

export const CANCELLED_ON_DEVICE = { sequence: 0, cancelledOnDevice: true } as const;

const isWorking = ({ status }: OrchestrationV2Run) =>
  ["preparing", "starting", "running", "waiting"].includes(status);

/**
 * What a person did while its environment could not take it: stored on the device, shown at once,
 * and sent when the environment's shell is synchronized again.
 */
export const makeCommandOutbox = Effect.fn("CommandOutbox.make")(function* (input: {
  readonly shells: EnvironmentShells["Service"];
  readonly registry: Pick<EnvironmentRegistry.EnvironmentRegistry["Service"], "run">;
  /** Runs the stored-entry recheck and send inside the thread's command lane so undo cannot race. */
  readonly runInLane: <A, E, R>(
    thread: ScopedThreadRef,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
  /** Shows `update` on the thread from the send until the shell has caught up with the reply. */
  readonly show: <A extends { readonly sequence: number }, E, R>(
    thread: ScopedThreadRef,
    update: ThreadShellUpdate,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
}) {
  const store = yield* CommandOutboxStore;
  const random = yield* SecureRandom.SecureRandom;
  const contents = yield* SubscriptionRef.make<CommandOutboxContents>({
    entries: [],
    unreadable: [],
  });
  // Storage is shared with other tabs, so memory takes each result in the order storage gave it.
  const order = yield* Semaphore.make(1);
  const update = (change: (stored: CommandOutboxEntries) => CommandOutboxEntries) =>
    store.update(change).pipe(
      Effect.tap((stored) =>
        SubscriptionRef.update(contents, (current) =>
          sameEntries(current.entries, stored.entries) &&
          current.unreadable.length === stored.unreadable.length &&
          current.unreadable.every(
            ({ id, kept }, index) =>
              id === stored.unreadable[index]!.id && kept === stored.unreadable[index]!.kept,
          )
            ? current
            : { ...stored, entries: reuseEntries(current.entries, stored.entries) },
        ),
      ),
      Effect.map(({ entries }) => entries),
      order.withPermit,
    );
  const read = update((stored) => stored);
  const shellState = (environmentId: EnvironmentId) =>
    input.shells
      .changes(environmentId)
      .pipe(Stream.runHead, Effect.map(Option.getOrElse(() => EMPTY_SHELL_STATE)));
  /**
   * The session of this process's last attempt at an entry. On the same session the server is the
   * one that got it, so it answers a repeat from its receipt.
   */
  const attempts = new Map<CommandId, RpcSession>();
  /** Messages that go out as they were pressed. Their outcome is not to be asked for meanwhile. */
  const sending = new Set<CommandId>();
  /** Never fails: an entry that stays stored is judged again on the next synchronized shell. */
  const forget = (commandIds: ReadonlyArray<CommandId>) =>
    commandIds.length === 0
      ? Effect.void
      : update((stored) =>
          stored.some((entry) => commandIds.includes(entry.commandId))
            ? stored.filter((entry) => !commandIds.includes(entry.commandId))
            : stored,
        ).pipe(
          Effect.ignore,
          Effect.andThen(Effect.sync(() => commandIds.forEach((id) => attempts.delete(id)))),
        );
  /** Changes the entry if it is still stored, and returns what is stored of it then. */
  const revise = (
    commandId: CommandId,
    change: (entry: CommandOutboxEntry) => CommandOutboxEntry,
  ) =>
    update((stored) =>
      stored.some((entry) => entry.commandId === commandId)
        ? stored.map((entry) => (entry.commandId === commandId ? change(entry) : entry))
        : stored,
    ).pipe(Effect.map((stored) => stored.find((entry) => entry.commandId === commandId)));
  const fail = (commandId: CommandId, failure: CommandOutboxFailure) =>
    revise(commandId, (entry) => ({ ...entry, state: "failed", failure })).pipe(
      Effect.ignore,
      Effect.andThen(Effect.sync(() => attempts.delete(commandId))),
      Effect.as("done" as const),
    );
  /** Whether another tab, or this app before a restart, can still be waiting for its answer. */
  const isInFlightElsewhere = Effect.fnUntraced(function* ({
    commandId,
    state,
    inFlightUntil = 0,
  }: CommandOutboxEntry) {
    if (state !== "attempted" || attempts.has(commandId)) return false;
    const left = inFlightUntil - DateTime.toEpochMillis(yield* DateTime.now);
    // Never longer than an attempt lasts, whatever was done to the clock.
    return left > 0 && left <= Duration.toMillis(IN_FLIGHT);
  });
  /** Gives up on the entry as it was judged, or leaves it while another tab can be sending it. */
  const giveUp = Effect.fnUntraced(function* (
    judged: CommandOutboxEntry,
    reason: OutboxFailureReason,
  ) {
    const { commandId, state, inFlightUntil = 0 } = judged;
    if (yield* isInFlightElsewhere(judged)) return "later" as const;
    yield* revise(commandId, (entry) =>
      entry.state === state && (entry.inFlightUntil ?? 0) === inFlightUntil
        ? { ...entry, state: "failed", failure: { reason } }
        : entry,
    ).pipe(Effect.ignore);
    attempts.delete(commandId);
    return "done" as const;
  });

  /** The newest point the device has reached, which can be ahead of the shell in an open thread. */
  const reachedCursor = (
    environmentId: EnvironmentId,
    { snapshot, status }: Pick<EnvironmentShellState, "snapshot" | "status">,
  ): HistoryCursor | undefined => {
    const newest = store.newestReached(environmentId);
    const shell = Option.getOrUndefined(snapshot);
    // While it catches up, a shell can hold a sequence of one run with the id of another.
    if (status !== "live" || shell?.eventLogId === undefined) return newest;
    const eventLogId = serverRunOf(shell.eventLogId);
    return newest?.eventLogId === eventLogId && newest.sequence > shell.snapshotSequence
      ? newest
      : { eventLogId, sequence: shell.snapshotSequence };
  };

  /** Whether an attempted entry has to be sent again; if not, whether to look at it later. */
  const shouldRepeat = Effect.fnUntraced(function* (
    entry: CommandOutboxEntry,
    session: RpcSession,
    storedCommands: boolean,
    reached: HistoryCursor | undefined,
  ) {
    const { commandId, threadId, cursors } = entry;
    const lost = Effect.suspend(() =>
      afterLostHistory(entry.action) === "repeat"
        ? Effect.succeed("repeat" as const)
        : giveUp(entry, "history-lost"),
    );
    if (!storedCommands) {
      if (attempts.get(commandId) === session) return "repeat" as const;
      // A stock server cannot be asked. Within one run it has the receipt, and answers a repeat
      // from that. A later run may be of a restored history, and a release that does not name its
      // runs cannot tell.
      return cursors.length > 0 && cursors.every((c) => c.eventLogId === reached?.eventLogId)
        ? ("repeat" as const)
        : yield* lost;
    }
    const call = storedCalls(entry, {
      storedCommands,
      latestRun:
        entry.shown.latestRunId === null ? null : { id: entry.shown.latestRunId, working: true },
    }).at(-1);
    if (call === undefined) return "done" as const;
    const outcome = yield* requestInSession(session, ORCHESTRATION_V2_WS_METHODS.resolveCommand, {
      commandId,
      threadId,
      sent:
        call.type === "command"
          ? { type: "command", commandType: call.command.type }
          : {
              type: "launch",
              ...(call.input.reuseExistingThread === undefined
                ? {}
                : { reuseExistingThread: call.input.reuseExistingThread }),
            },
      cursors,
    });
    switch (outcome.outcome) {
      case "not-seen":
        return "repeat" as const;
      case "unknown-history":
        return yield* lost;
      case "accepted":
        yield* forget([commandId]);
        return "done" as const;
      case "withdrawn-unless":
        return yield* fail(commandId, { reason: "withdrawn" });
      case "rejected":
        return yield* fail(commandId, {
          reason: outcome.reason ?? "refused",
          ...(outcome.detail === undefined ? {} : { detail: outcome.detail }),
        });
    }
  });

  /**
   * The run that a settle has to name, or "changed" when one started since. The thread list leaves
   * some runs out, which a server counts: an idle compaction, or what is queued behind a usage
   * limit. A settle cancels automatic ones among the queued and is refused for a person's, so the
   * server decides about those.
   */
  const latestRunFor = Effect.fnUntraced(function* (
    { threadId, shown, action }: CommandOutboxEntry,
    session: RpcSession,
  ) {
    if (action.type !== "settle" || shown.latestRunId === null) return null;
    const { runs } = yield* requestInSession(
      session,
      ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
      { threadId, fields: ["runs"], acceptPrunedOffWindowMessages: true },
    );
    const shownRun = runs.find((run) => run.id === shown.latestRunId);
    if (shownRun === undefined) return "changed" as const;
    const newer = runs.filter((run) => run.ordinal > shownRun.ordinal);
    if (newer.some(isWorking)) return "changed" as const;
    const latest = newer.reduce((a, b) => (b.ordinal > a.ordinal ? b : a), shownRun);
    return { id: latest.id, working: isWorking(latest) };
  });

  /** Sends the entry as an attempt that is stored first, and settles what is known of it then. */
  const attemptSend = Effect.fnUntraced(function* <A, E, R, E2 = never, R2 = never>(
    entry: CommandOutboxEntry,
    {
      session,
      storedCommands,
      reached,
    }: {
      readonly session: RpcSession;
      readonly storedCommands: boolean;
      readonly reached: HistoryCursor | undefined;
    },
    send: (session: RpcSession) => Effect.Effect<A, E, R>,
    onRefused?: (failure: CommandOutboxFailure) => Effect.Effect<"done" | "later", E2, R2>,
  ) {
    const { commandId } = entry;
    const now = yield* DateTime.now;
    let isFirstAttempt = false;
    // Not to be parted: an attempt that is stored without its session counts as one of another tab.
    const attempt = yield* revise(commandId, (current) => {
      // Another tab can have given up on it since it was read.
      if (current.state === "failed") return current;
      isFirstAttempt = current.state === "waiting";
      return {
        ...current,
        state: "attempted",
        inFlightUntil: DateTime.toEpochMillis(now) + Duration.toMillis(IN_FLIGHT),
        // What is reached after the first attempt is added as it is synced.
        ...(isFirstAttempt ? { cursors: reached === undefined ? [] : [reached] } : {}),
      };
    }).pipe(
      Effect.tap((stored) =>
        Effect.sync(() => {
          if (stored?.state === "attempted") attempts.set(commandId, session);
        }),
      ),
      Effect.uninterruptible,
    );
    if (attempt?.state !== "attempted") return "done" as const;
    const sent = yield* Effect.exit(send(session));
    if (Exit.isSuccess(sent)) {
      yield* forget([commandId]);
      return "done" as const;
    }
    // A connection that may only read: the server looked at the permission and at nothing else.
    if (isAuthorizationFailure(sent.cause)) {
      if (isFirstAttempt) {
        attempts.delete(commandId);
        yield* revise(
          commandId,
          ({ failure: _failure, inFlightUntil: _inFlightUntil, ...current }) => ({
            ...current,
            state: "waiting",
            cursors: [],
          }),
        );
      }
      return "done" as const;
    }
    const error = Option.getOrUndefined(Cause.findErrorOption(sent.cause));
    if (!isRefusal(error)) return "later" as const;
    // A server that failed by itself records no refusal, and gets the entry again later.
    if (storedCommands && error.reason === undefined) {
      const next = yield* shouldRepeat(
        { ...attempt, cursors: reached === undefined ? [] : [reached] },
        session,
        true,
        reached,
      );
      return next === "repeat" ? ("later" as const) : next;
    }
    const failure = { reason: error.reason ?? "refused", detail: error.detail ?? error.message };
    return yield* onRefused === undefined ? fail(commandId, failure) : onRefused(failure);
  });

  /** The steered run is over and took nothing of the message, which goes on under a new id. */
  const asOrdinary = Effect.fnUntraced(function* (entry: CommandOutboxEntry) {
    const next = asQueuedMessage(entry, CommandId.make(yield* random.uuidV4()));
    yield* update((stored) =>
      withRenamedCommand(stored, entry.commandId, next.commandId).map((other) =>
        other.commandId === entry.commandId ? next : other,
      ),
    );
    attempts.delete(entry.commandId);
    return "later" as const;
  });

  /**
   * Sends a message that waited, or goes on with one whose reply was lost. It names how it joins the
   * thread, and goes only if nobody changed what the person had seen. A MearCode server compares
   * that itself, in the step that takes the message.
   */
  const deliverMessage = Effect.fnUntraced(function* (
    entry: CommandOutboxEntry & { readonly action: MessageAction | StoredActionOf<"compact"> },
    thread: OrchestrationV2ThreadShell | undefined,
    shell: EnvironmentShellState,
  ) {
    const { commandId, environmentId } = entry;
    const isTargeted = entry.action.type === "steer" || entry.action.type === "restart";
    if (sending.has(commandId)) return "done" as const;
    if (waitsBehindAnother(yield* read, entry)) return "done" as const;
    const session = yield* currentSession();
    const synchronized = shell.commandHistory?.synchronizedSession;
    if (synchronized !== undefined && synchronized !== session) return "done" as const;
    const { capabilities } = (yield* session.initialConfig).environment;
    const storedCommands = capabilities.storedCommands === true;
    const reached = reachedCursor(environmentId, shell);
    if (entry.state === "attempted") {
      // The tab that sends it may have pressed it on a live link. A repeat that overtook it would
      // decide how it joins the thread.
      if (yield* isInFlightElsewhere(entry)) return "later" as const;
      const next = yield* shouldRepeat(entry, session, storedCommands, reached);
      if (next !== "repeat") {
        const left = isTargeted
          ? (yield* read).find((other) => other.commandId === commandId)
          : undefined;
        return left !== undefined && endedByItself(left.failure?.reason)
          ? yield* asOrdinary(left)
          : next;
      }
    }
    if (thread === undefined) return yield* giveUp(entry, "thread-gone");
    // An attempt has the content that the server may already have.
    if (entry.state === "waiting") {
      if (entry.confirmed !== true && usedSinceShown(entry, thread)) {
        return yield* giveUp(entry, "thread-changed");
      }
      const objection = storedCommands ? undefined : stockObjection(entry, thread);
      if (objection !== undefined) return yield* giveUp(entry, objection);
      // A run id can be issued again there, so the run is compared with the one shown.
      if (isTargeted && !storedCommands && !targetIsActive(entry, thread)) {
        return yield* asOrdinary(entry);
      }
    }
    const latestRunId = thread.activeRunId ?? thread.latestRunId;
    const calls = storedCalls(entry, {
      storedCommands,
      latestRun: latestRunId === null ? null : { id: latestRunId, working: true },
    }).flatMap((call) => (call.type === "command" ? [call.command] : []));
    const message = calls.at(-1);
    if (message === undefined) {
      yield* forget([commandId]);
      return "done" as const;
    }
    // Only a stock server has any: it takes the modes ahead of the message.
    const modes = calls.slice(0, -1).filter((command) => {
      if (command.type === "thread.runtime-mode.set") {
        return command.runtimeMode !== thread.runtimeMode;
      }
      return (
        command.type !== "thread.interaction-mode.set" ||
        command.interactionMode !== thread.interactionMode
      );
    });
    // The first attempt set the mode, or somebody changed it since. The id stays, so that a server
    // which has the message answers with that if the person sends it anyway.
    if (entry.state === "attempted" && modes.length > 0) {
      return yield* giveUp(entry, "history-lost");
    }
    let modesTaken = false;
    return yield* attemptSend(
      entry,
      { session, storedCommands, reached },
      (current) =>
        Effect.forEach(
          modes,
          (command) =>
            dispatchInSession(current, command).pipe(
              Effect.tap(() => Effect.sync(() => (modesTaken = true))),
            ),
          { discard: true },
        ).pipe(Effect.andThen(dispatchInSession(current, message)), Effect.timeout(SEND_TIMEOUT)),
      (failure) =>
        isTargeted && endedByItself(failure.reason)
          ? asOrdinary(entry)
          : fail(commandId, {
              ...failure,
              ...(!modesTaken
                ? {}
                : {
                    modesBefore: {
                      runtimeMode: thread.runtimeMode,
                      interactionMode: thread.interactionMode,
                    },
                  }),
            }),
    );
  });

  /**
   * Sends a settle or snooze if the thread is still as it was shown. Everything goes over one
   * session, so that what was compared and what is asked are about the server that gets it. An
   * entry stays stored when this fails. "later" means that the same session can still get further.
   */
  const deliver = Effect.fnUntraced(function* (
    entry: CommandOutboxEntry,
    thread: OrchestrationV2ThreadShell | undefined,
    shell: EnvironmentShellState,
  ) {
    if (isMessageEntry(entry)) return yield* deliverMessage(entry, thread, shell);
    const triage = triageOf(entry.action);
    if (triage === undefined) return "done" as const;
    const { commandId, environmentId, threadId } = entry;
    // Also what is left of one that was accepted and whose reply was lost.
    if (thread !== undefined && triage.isDone(thread)) {
      yield* forget([commandId]);
      return "done" as const;
    }
    const session = yield* currentSession();
    const synchronized = shell.commandHistory?.synchronizedSession;
    if (synchronized !== undefined && synchronized !== session) return "done" as const;
    const { environment } = yield* session.initialConfig;
    const storedCommands = environment.capabilities.storedCommands === true;
    const reached = reachedCursor(environmentId, shell);
    if (entry.state === "attempted") {
      const next = yield* shouldRepeat(entry, session, storedCommands, reached);
      if (next !== "repeat") return next;
    }
    // Only MearCode can say that an earlier attempt had no effect.
    const giveUpFor = (reason: OutboxFailureReason) =>
      giveUp(entry, entry.state === "attempted" && !storedCommands ? "history-lost" : reason);
    const now = yield* DateTime.now;
    if (triage.hasEnded(now)) return yield* giveUpFor("ended");
    if (thread === undefined) return yield* giveUpFor("thread-gone");
    const isUnchanged =
      // A change stored before order keys were compared has none, so it matches without them.
      (seenState(thread) === entry.shown.thread ||
        seenState(thread, false) === entry.shown.thread) &&
      triage.update(thread, now, false) !== thread;
    const latestRun = isUnchanged ? yield* latestRunFor(entry, session) : "changed";
    if (latestRun === "changed") return yield* giveUpFor("thread-changed");
    const [call] = storedCalls(entry, { storedCommands, latestRun });
    if (call?.type !== "command") return "done" as const;
    return yield* attemptSend(entry, { session, storedCommands, reached }, (attempt) =>
      input.show(
        { environmentId, threadId },
        triage.update,
        dispatchInSession(attempt, call.command).pipe(Effect.timeout(SEND_TIMEOUT)),
      ),
    );
  });

  /** Goes through what waits for one thread, in order. A slow thread keeps no other waiting. */
  const replayThread = Effect.fnUntraced(function* (
    environmentId: EnvironmentId,
    entries: CommandOutboxEntries,
  ) {
    let next: "done" | "later" = "done";
    for (const entry of entries) {
      const { threadId, commandId } = entry;
      const find = (rows: OrchestrationV2ThreadFamily | null | undefined) =>
        rows?.threads.find((candidate) => candidate.id === threadId);
      const before = Option.getOrNull((yield* shellState(environmentId)).snapshot);
      const family =
        find(before) === undefined && before?.olderSettled !== undefined
          ? yield* Effect.exit(
              input.registry.run(
                environmentId,
                currentSession().pipe(
                  Effect.flatMap((session) =>
                    requestInSession(session, ORCHESTRATION_V2_WS_METHODS.getThreadFamily, {
                      threadId,
                    }),
                  ),
                ),
              ),
            )
          : undefined;
      if (family?._tag === "Failure") {
        if (!isAuthorizationFailure(family.cause)) next = "later";
        continue;
      }
      const outcome = yield* input.runInLane(
        { environmentId, threadId },
        Effect.gen(function* () {
          // Read again inside the lane: undo or another tab may have cancelled or replaced it.
          const stored = (yield* read).find((current) => current.commandId === commandId);
          if (stored === undefined || !isDeliverable(stored)) return "done" as const;
          const shell = yield* shellState(environmentId);
          const current = Option.getOrNull(shell.snapshot);
          // A shell past the host's read may have changed or removed the row: replay with a new read.
          if (family && (current?.snapshotSequence ?? 0) > family.value.snapshotSequence) {
            return "restart" as const;
          }
          // The shell may have trimmed the row while storage was read; the host may still have it.
          if (!family && find(current) === undefined && current?.olderSettled !== undefined) {
            return "restart" as const;
          }
          const exit = yield* Effect.exit(
            input.registry.run(
              environmentId,
              deliver(stored, find(family?.value ?? current), shell),
            ),
          );
          if (Exit.isSuccess(exit)) return exit.value;
          if (isAuthorizationFailure(exit.cause)) return "done" as const;
          if (!isLostTransportCause(exit.cause)) {
            yield* Effect.logDebug(
              "A stored change could not be sent and stays on the device.",
            ).pipe(
              Effect.annotateLogs({ environmentId, threadId, cause: Cause.pretty(exit.cause) }),
            );
          }
          return "later" as const;
        }),
      );
      if (outcome === "restart") return outcome;
      if (outcome === "later") next = outcome;
    }
    return next;
  });

  // What the current live replay read first; a change stored after that needs a new replay.
  const replayed = new Map<EnvironmentId, ReadonlySet<CommandId>>();
  // Returns "restart" when the shell moved past a read of the host, and "later" when an entry is
  // left that this session may still deliver. Untraced: it runs on every shell status of every
  // environment, mostly to read an empty store, and a traced call captures a stack each time.
  const replayOnce = Effect.fnUntraced(function* (environmentId: EnvironmentId) {
    const pending = (yield* read).filter(isDeliverable);
    replayed.set(environmentId, new Set(pending.map((entry) => entry.commandId)));
    const byThread = new Map<ThreadId, CommandOutboxEntry[]>();
    for (const entry of pending) {
      if (entry.environmentId !== environmentId) continue;
      const entries = byThread.get(entry.threadId);
      if (entries === undefined) byThread.set(entry.threadId, [entry]);
      else entries.push(entry);
    }
    const outcomes = yield* Effect.forEach(
      byThread.values(),
      (entries) => replayThread(environmentId, entries),
      { concurrency: "unbounded" },
    );
    return (
      outcomes.find((outcome) => outcome === "restart") ??
      (outcomes.includes("later") ? "later" : "done")
    );
  });
  const replay = Effect.fnUntraced(function* (environmentId: EnvironmentId) {
    let retries = 0;
    while (true) {
      const next = yield* replayOnce(environmentId);
      if (next === "done") return;
      if (next === "later") {
        yield* Effect.sleep(subscriptionRetryDelay(FIRST_RETRY_DELAY, retries++));
      }
    }
  });
  const logFailure = <E>(sync: Effect.Effect<void, E>) =>
    Stream.fromEffect(
      sync.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Queued thread changes could not sync", cause),
        ),
      ),
    );
  // Bumped to restart an environment's live replay.
  const replayRestarts = new Map<EnvironmentId, SubscriptionRef.SubscriptionRef<number>>();
  // Restarted on each shell status, which stops a replay when the shell is no longer synchronized
  // and so keeps one replay per environment. Any other status only loads what is stored.
  const syncs = yield* RcMap.make({
    lookup: Effect.fnUntraced(function* (environmentId: EnvironmentId) {
      const restarts = yield* SubscriptionRef.make(0);
      replayRestarts.set(environmentId, restarts);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          replayRestarts.delete(environmentId);
          replayed.delete(environmentId);
        }),
      );
      return yield* input.shells.changes(environmentId).pipe(
        Stream.map((state) => state.status),
        Stream.changesWith((a, b) => a === b),
        Stream.switchMap((status) =>
          status === "live"
            ? SubscriptionRef.changes(restarts).pipe(
                Stream.switchMap(() => logFailure(replay(environmentId))),
              )
            : logFailure(
                Effect.suspend(() => {
                  replayed.delete(environmentId);
                  return Effect.asVoid(read);
                }),
              ),
        ),
        Stream.runDrain,
        Effect.forkScoped,
      );
    }),
  });
  const wake = (environmentId: EnvironmentId) => {
    const restarts = replayRestarts.get(environmentId);
    return restarts === undefined
      ? Effect.void
      : SubscriptionRef.update(restarts, (count) => count + 1);
  };
  /** Wakes the environment's live replay unless it has already seen the entry. */
  const wakeFor = (environmentId: EnvironmentId, commandId: CommandId) =>
    replayed.get(environmentId)?.has(commandId) === true ? Effect.void : wake(environmentId);
  // Another tab's change arrives only through storage; the next shell status would be too late.
  yield* Stream.runForEach(store.changes, () =>
    read.pipe(
      Effect.flatMap((stored) =>
        Effect.forEach(
          new Map(
            stored
              .filter(
                (entry) =>
                  isDeliverable(entry) &&
                  replayed.get(entry.environmentId)?.has(entry.commandId) === false,
              )
              .map((entry) => [entry.environmentId, entry.commandId]),
          ),
          ([environmentId, commandId]) => wakeFor(environmentId, commandId),
          { discard: true },
        ),
      ),
      Effect.ignore,
    ),
  ).pipe(Effect.forkScoped);

  // Removing an environment clears its entries in the store alone, and their notices go with them.
  // What an app moves there from a queue of its own can bring a notice.
  yield* Stream.runForEach(store.rewrites, () => Effect.ignore(read)).pipe(Effect.forkScoped);

  const queue = Effect.fn("CommandOutbox.queue")(function* (
    entry: Omit<CommandOutboxEntry, "replacedAttempted" | "failure">,
  ) {
    const { action } = entry;
    const isPrior = (other: CommandOutboxEntry) =>
      isOnThread(entry)(other) && triageOf(other.action) !== undefined;
    const stored = yield* update((current) => {
      const waiting = current.filter((other) => isPrior(other) && isPending(other));
      // One change per thread. A snooze cannot replace a settle, which online it keeps.
      if (action.type === "snooze" && waiting.some((other) => other.action.type === "settle")) {
        return current;
      }
      const replacedAttempted = waiting.some(
        (other) => other.action.type === action.type && mayHaveRun(other),
      );
      return [
        ...current.filter((other) => !isPrior(other)),
        { ...entry, ...(replacedAttempted ? { replacedAttempted } : {}) },
      ];
    });
    return stored.some((other) => other.commandId === entry.commandId);
  });

  /**
   * Sends the action, or stores it when its environment is not connected or its reply was lost.
   * The stored entry has the id that was sent, so a server that took it answers with its receipt.
   */
  const queueWhenOffline = Effect.fn("CommandOutbox.queueWhenOffline")(function* <
    A extends { readonly sequence: number },
    E,
    R,
  >(
    thread: ScopedThreadRef,
    action: TriageAction,
    send: (commandId: CommandId) => Effect.Effect<A, E, R>,
  ) {
    const { environmentId, threadId } = thread;
    const commandId = CommandId.make(yield* random.uuidV4());
    // As the server refuses it while a message is queued there.
    if ((yield* read).some((entry) => isOnThread(thread)(entry) && canStartWaiting(entry))) {
      return yield* new MessagesWaitError(
        translatableMessage(msg("A message for this thread still waits on this device.")),
      );
    }
    // Read before sending: the change is judged against what the user saw when acting.
    const shell = yield* shellState(environmentId);
    const snapshot = Option.getOrNull(shell.snapshot);
    const row = snapshot?.threads.find((candidate) => candidate.id === threadId);
    const before = reachedCursor(environmentId, shell);
    const prior = (yield* SubscriptionRef.get(contents)).entries
      .filter((entry) => isOnThread(thread)(entry) && triageOf(entry.action) !== undefined)
      .map((entry) => entry.commandId);
    return yield* send(commandId).pipe(
      // The server now has a newer decision than what was stored before this send.
      Effect.tap(() => forget(prior)),
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          const error = Option.getOrUndefined(Cause.findErrorOption(cause));
          const mayHaveArrived = isUnavailable(error)
            ? error.outcomeUnknown === true
            : isLostTransportCause(cause);
          if (!isUnavailable(error) && !mayHaveArrived) return yield* Effect.failCause(cause);
          const queuedAt = yield* DateTime.now;
          if (
            snapshot === null ||
            row === undefined ||
            triageOf(action)?.update(row, queuedAt, false) === row
          ) {
            return yield* Effect.failCause(cause);
          }
          const now = reachedCursor(environmentId, yield* shellState(environmentId));
          const cursors = [before, now].reduce<ReadonlyArray<HistoryCursor>>(
            (held, cursor) => (cursor === undefined ? held : withCursor(held, cursor)),
            [],
          );
          const isQueued = yield* queue({
            commandId,
            environmentId,
            threadId,
            action,
            queuedAt,
            shown: { thread: seenState(row), latestRunId: row.latestRunId, title: row.title },
            state: mayHaveArrived ? "attempted" : "waiting",
            cursors: mayHaveArrived ? cursors : [],
          });
          if (!isQueued) return yield* Effect.failCause(cause);
          // If the shell turned live before this local write landed, wake its replay now.
          yield* wakeFor(environmentId, commandId);
          return { sequence: snapshot.snapshotSequence };
        }),
      ),
    );
  });

  /**
   * Removes matching queued changes from storage first so replay skips them; offline, a change
   * never attempted on the wire returns `cancelledOnDevice`. Once attempted or while live, the
   * server is asked too (after any send already in the thread's lane). If that fails, a change that
   * the server may have is stored again, so that its outcome is still found out.
   */
  const cancelQueued = Effect.fn("CommandOutbox.cancelQueued")(function* <
    A extends { readonly sequence: number },
    E,
    R,
  >(thread: ScopedThreadRef, cancels: TriageAction["type"], send: Effect.Effect<A, E, R>) {
    const live = (yield* shellState(thread.environmentId)).status === "live";
    const isTarget = (entry: CommandOutboxEntry) =>
      isPending(entry) && isOnThread(thread)(entry) && entry.action.type === cancels;
    let removed = false;
    let attempted: CommandOutboxEntries = [];
    const left = yield* update((stored) => {
      const matching = stored.filter(isTarget);
      if (matching.length === 0) return stored;
      removed = true;
      attempted = matching.filter(mayHaveRun);
      return stored.filter((entry) => !isTarget(entry));
    });
    const cancelledOnDevice = removed && attempted.length === 0;
    const isPrior = (entry: CommandOutboxEntry) => isTriage(entry) && isOnThread(thread)(entry);
    const putBack =
      attempted.length === 0
        ? Effect.void
        : update((stored) => (stored.some(isPrior) ? stored : [...stored, ...attempted])).pipe(
            Effect.andThen(wake(thread.environmentId)),
            Effect.ignore,
          );
    if (cancelledOnDevice && !live) return CANCELLED_ON_DEVICE;
    const prior = left.filter(isPrior).map((entry) => entry.commandId);
    return yield* send.pipe(
      Effect.tap(() => forget(prior)),
      Effect.onError(() => putBack),
      // Only a never-sent entry can be treated as cancelled when the send cannot reach the server.
      Effect.catchIf(
        (error): error is E & EnvironmentRpcUnavailableError => isUnavailable(error),
        (unavailable) =>
          cancelledOnDevice ? Effect.succeed(CANCELLED_ON_DEVICE) : Effect.fail(unavailable),
      ),
    );
  });

  /** Commands of this device for the thread that the shell may not show yet. */
  const ownCommands = new Map<string, ReadonlyArray<CommandId>>();
  /**
   * The id for a command of this device, a new one unless `given`. What it changes in the thread
   * counts as seen by whatever is written after it.
   */
  const ownCommandId = Effect.fn("CommandOutbox.ownCommandId")(function* (
    thread: ScopedThreadRef,
    given?: CommandId,
  ) {
    const commandId = given ?? CommandId.make(yield* random.uuidV4());
    const key = threadKey(thread);
    ownCommands.set(key, [...(ownCommands.get(key) ?? []), commandId].slice(-OWN_COMMANDS));
    return commandId;
  });

  /**
   * Stores a message and sends it. With a synchronized link and nothing waiting ahead of it, `send`
   * makes the command, on the session of that moment alone. Otherwise, and when that session is
   * lost before the reply, the message has waited: it is then delivered as its stored action says.
   * Fails as `send` does when the server refused it, and keeps nothing.
   */
  const sendMessage = Effect.fn("CommandOutbox.sendMessage")(function* <A, E, R>(
    thread: ScopedThreadRef,
    {
      toAction,
      hasFiles,
      onStored,
    }: {
      readonly toAction: (
        seen: OrchestrationV2SeenThread,
        activeRunId: OrchestrationV2ThreadShell["activeRunId"],
      ) => MessageAction | StoredActionOf<"compact">;
      /** Its files are only kept on the server so far, so it does not wait on the device. */
      readonly hasFiles: boolean;
      /** Run once the device or the server has the text. */
      readonly onStored: Effect.Effect<void>;
    },
    send: (commandId: CommandId) => Effect.Effect<A, E, R>,
  ) {
    const { environmentId, threadId } = thread;
    const shell = yield* shellState(environmentId);
    const row = Option.getOrUndefined(shell.snapshot)?.threads.find(({ id }) => id === threadId);
    const queuedAt = yield* DateTime.now;
    const commandId = CommandId.make(yield* random.uuidV4());
    // An idle child can be left out of the list. Without a row nothing is known of what was seen.
    if (row === undefined) return yield* Effect.ensuring(send(commandId), onStored);
    const session = yield* Effect.option(input.registry.run(environmentId, currentSession()));
    const synchronized = shell.commandHistory?.synchronizedSession;
    const isLive =
      shell.status === "live" &&
      Option.isSome(session) &&
      (synchronized === undefined || synchronized === session.value);
    if (hasFiles && !isLive) {
      return yield* new FilesNeedLinkError(
        translatableMessage(
          msg("Files can only be sent while the environment is connected. Nothing was sent."),
        ),
      );
    }
    const reached = reachedCursor(environmentId, shell);
    const key = threadKey(thread);
    let goesNow = false;
    sending.add(commandId);
    const isStored = yield* update((stored) => {
      const ahead = stored.filter((entry) => isOnThread(thread)(entry) && isMessageEntry(entry));
      goesNow = isLive && !ahead.some((entry) => isPending(entry) || entry.letsPass !== true);
      const own = [
        ...new Set([
          ...(ownCommands.get(key) ?? []),
          ...stored.filter(isOnThread(thread)).map((entry) => entry.commandId),
        ]),
      ];
      return [
        // Work that is about to start takes back a settle or snooze that has not gone out.
        ...stored.filter(
          (entry) => !(isOnThread(thread)(entry) && isTriage(entry) && !mayHaveRun(entry)),
        ),
        {
          commandId,
          environmentId,
          threadId,
          action: toAction(seenThread(row, own), row.activeRunId),
          queuedAt,
          shown: shownForMessage(row, ahead.filter(isPending)),
          state: goesNow ? "attempted" : "waiting",
          cursors: goesNow && reached !== undefined ? [reached] : [],
          ...(goesNow
            ? { inFlightUntil: DateTime.toEpochMillis(queuedAt) + Duration.toMillis(IN_FLIGHT) }
            : {}),
        },
      ];
    }).pipe(
      Effect.as(true),
      // A device that stores nothing still sends on a live link, as before there was an outbox.
      Effect.catch((error) => (isLive ? Effect.succeed(false) : Effect.fail(error))),
      Effect.onError(() => Effect.sync(() => sending.delete(commandId))),
    );
    if (isStored) yield* onStored;
    yield* ownCommandId(thread, commandId);
    if (isStored && !goesNow) {
      sending.delete(commandId);
      yield* wakeFor(environmentId, commandId);
      return { waits: true as const, commandId };
    }
    if (Option.isSome(session)) attempts.set(commandId, session.value);
    return yield* send(commandId).pipe(
      Effect.tap(() => forget([commandId])),
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          const error = Option.getOrUndefined(Cause.findErrorOption(cause));
          const neverLeft = isUnavailable(error) && error.outcomeUnknown !== true;
          if (!isStored || !(neverLeft || isUnavailable(error) || isLostTransportCause(cause))) {
            yield* forget([commandId]);
            return yield* Effect.failCause(cause);
          }
          if (neverLeft) {
            attempts.delete(commandId);
            yield* revise(commandId, ({ inFlightUntil: _inFlightUntil, ...entry }) => ({
              ...entry,
              state: "waiting",
              cursors: [],
            })).pipe(Effect.ignore);
          }
          return { waits: true as const, commandId };
        }),
      ),
      Effect.ensuring(
        Effect.suspend(() => {
          sending.delete(commandId);
          return Effect.andThen(isStored ? Effect.void : onStored, wake(environmentId));
        }),
      ),
    );
  });

  /** Lets the messages behind a failed one go, which stays until the person takes it back. */
  const sendTheRest = Effect.fn("CommandOutbox.sendTheRest")(function* (commandId: CommandId) {
    const entry = yield* revise(commandId, (stored) =>
      stored.state === "failed" ? { ...stored, letsPass: true } : stored,
    );
    if (entry !== undefined) yield* wake(entry.environmentId);
  });

  /**
   * Sends a failed message after the person saw why. One that the server refused gets a new id,
   * since a refused id stays refused. One whose outcome is unknown keeps its id, so that a server
   * which has it after all answers with that.
   */
  const sendAnyway = Effect.fn("CommandOutbox.sendAnyway")(function* (commandId: CommandId) {
    const failed = (yield* read).find((entry) => entry.commandId === commandId);
    if (failed?.state !== "failed" || !isMessageEntry(failed)) return;
    const { environmentId, threadId, failure } = failed;
    const shell = yield* shellState(environmentId);
    const row = Option.getOrUndefined(shell.snapshot)?.threads.find(({ id }) => id === threadId);
    const nextId =
      failure?.reason === "history-lost" ? commandId : CommandId.make(yield* random.uuidV4());
    yield* update((stored) =>
      withRenamedCommand(stored, commandId, nextId).map((entry) => {
        if (entry.commandId !== commandId || !isMessageEntry(entry)) return entry;
        const {
          failure: _failure,
          letsPass: _letsPass,
          inFlightUntil: _until,
          ...rest
          // Refused for good, a steer goes on as a message: its run is over.
        } = nextId === commandId ? entry : asQueuedMessage(entry, nextId);
        const own = stored
          .filter((other) => isOnThread(failed)(other) && other.commandId !== commandId)
          .map((other) => other.commandId);
        return {
          ...rest,
          commandId: nextId,
          confirmed: true,
          state: "waiting",
          cursors: [],
          ...(row === undefined
            ? {}
            : {
                shown: { ...shownForMessage(row, []), title: row.title },
                action: { ...rest.action, seen: seenThread(row, own) },
              }),
        };
      }),
    );
    yield* wake(environmentId);
  });

  /** Takes a message off the device and returns it, unless the server may still take it. */
  const takeBack = Effect.fn("CommandOutbox.takeBack")(function* (commandId: CommandId) {
    let taken: CommandOutboxEntry | undefined;
    yield* update((stored) => {
      const entry = stored.find((other) => other.commandId === commandId);
      if (entry === undefined || entry.state === "attempted") return stored;
      taken = entry;
      return stored.filter((other) => other !== entry);
    });
    if (taken !== undefined) yield* wake(taken.environmentId);
    return taken;
  });

  /** Removes the entry if it is in `state`, and tells whether it is gone. */
  const removeIn = (state: CommandOutboxEntry["state"], commandId: CommandId) =>
    update((stored) =>
      stored.some((entry) => entry.commandId === commandId && entry.state === state)
        ? stored.filter((entry) => entry.commandId !== commandId)
        : stored,
    ).pipe(Effect.map((left) => !left.some((entry) => entry.commandId === commandId)));
  /**
   * Takes back an entry that was never attempted, whatever its kind. False, with the entry kept, for
   * one that the server may have.
   */
  const discard = Effect.fn("CommandOutbox.discard")((commandId: CommandId) =>
    removeIn("waiting", commandId),
  );
  /** Removes a failed entry, and leaves one that went back to waiting since the notice was shown. */
  const dismiss = Effect.fn("CommandOutbox.dismiss")((commandId: CommandId) =>
    removeIn("failed", commandId),
  );

  /** Applies what the person chose for stored entries that this version cannot read. */
  const settleUnreadable = (ids: ReadonlyArray<string>, choice: "keep" | "delete") =>
    store.settleUnreadable(ids, choice).pipe(
      Effect.tap((stored) => SubscriptionRef.set(contents, stored)),
      order.withPermit,
      Effect.asVoid,
    );

  /** The environment's settles and snoozes, then each change; sent while its shell is live. */
  const queued = (environmentId: EnvironmentId) =>
    Stream.unwrap(
      Effect.as(
        RcMap.get(syncs, environmentId),
        SubscriptionRef.changes(contents).pipe(
          Stream.map(({ entries }) =>
            entries.filter((entry) => entry.environmentId === environmentId && isTriage(entry)),
          ),
          Stream.changesWith(sameEntries),
        ),
      ),
    );

  /** All that is stored, for every environment, then each change. */
  const stored = Stream.unwrap(
    read.pipe(Effect.ignore, Effect.as(SubscriptionRef.changes(contents))),
  );

  /** What is stored for the thread in the order it was made, then each change. */
  const entriesOf = (thread: ScopedThreadRef) =>
    stored.pipe(
      Stream.map(({ entries }) => entries.filter(isOnThread(thread))),
      Stream.changesWith(sameEntries),
    );

  return {
    queueWhenOffline,
    cancelQueued,
    sendMessage,
    sendTheRest,
    sendAnyway,
    takeBack,
    ownCommandId,
    queued,
    stored,
    entriesOf,
    discard,
    dismiss,
    settleUnreadable,
    keeping: store.keeping,
  };
});

/** Thread ids with a change queued on the device. */
export const queuedThreadIds = (entries: CommandOutboxEntries): ReadonlySet<ThreadId> =>
  new Set(entries.map((entry) => entry.threadId));

export type CommandOutbox = Effect.Success<ReturnType<typeof makeCommandOutbox>>;
