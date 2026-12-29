import type { CommandId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ShellSnapshot } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type {
  CommandOutboxContents,
  CommandOutboxStorageError,
  OutboxKeeping,
} from "../platform/commandOutboxStore.ts";
import type {
  CommandOutboxEntries,
  CommandOutboxEntry,
  TriageAction,
} from "../platform/storedAction.ts";
import type { StartThreadTurnInput } from "../operations/commands.ts";
import {
  isBranchPullRequestLinkedElsewhere,
  shareBranchPullRequestLinks,
} from "../threadPullRequests.ts";
import { applyStoredTriage, queuedThreadIds } from "./commandOutbox.ts";
import { threadKey } from "./entities.ts";
import { messageActionOf } from "./messageActions.ts";
import { type ClosedOutboxNotice, outboxNotices } from "./outboxNotices.ts";
import { type AtomCommand, provideAtomRuntime } from "./runtime.ts";
import { getShellArrayReplacementIndex, replaceShellArrayAt } from "./shellReducer.ts";
import { isMessageEntry } from "./storedMessages.ts";
import {
  applyPendingThreadUpdates,
  type PendingThreadUpdate,
  pendingThreadIds,
  ThreadCommandQueue,
  type ThreadShellUpdate,
} from "./threadCommandQueue.ts";

type Target<Input> = { readonly environmentId: EnvironmentId; readonly input: Input };

const EMPTY_PENDING: ReadonlyArray<PendingThreadUpdate> = [];
const EMPTY_QUEUED: CommandOutboxEntries = [];
const EMPTY_STORED: CommandOutboxContents = { entries: [], unreadable: [] };

type Threads = OrchestrationV2ShellSnapshot["threads"];
type Thread = Threads[number];
type Filtered = { readonly source: Threads; readonly threads: Threads };
const releasedThreads = new WeakMap<Threads, Threads>();
const releasedRows = new WeakMap<Thread, Thread>();

function released(thread: Thread) {
  let row = releasedRows.get(thread);
  if (!row) releasedRows.set(thread, (row = { ...thread, branchPullRequest: null }));
  return row;
}

// Every input of the filter, for this row and for the links index the other rows read.
const sameLinkInputs = (left: Thread, right: Thread) =>
  left.id === right.id &&
  left.projectId === right.projectId &&
  left.worktreePath === right.worktreePath &&
  left.branchPullRequest === right.branchPullRequest &&
  left.pullRequests === right.pullRequests &&
  left.linkedPullRequest === right.linkedPullRequest;

/**
 * A streamed patch that replaced one row without touching its links keeps every row's result,
 * so only that slot of the previous result changes, and the replacement stays visible downstream.
 */
function replacedRow(previous: Filtered, source: Threads): Threads | undefined {
  const index = getShellArrayReplacementIndex(previous.source, source);
  if (index === undefined) return undefined;
  const before = previous.source[index];
  const thread = source[index];
  if (before === undefined || thread === undefined || !sameLinkInputs(before, thread)) {
    return undefined;
  }
  shareBranchPullRequestLinks(previous.source, source);
  if (previous.threads === previous.source) return source;
  const suppressed = previous.threads[index] !== before;
  const threads = replaceShellArrayAt(
    previous.threads,
    index,
    suppressed ? released(thread) : thread,
  );
  shareBranchPullRequestLinks(source, threads);
  return threads;
}

/** Drops each branch pull request that another thread on the same shared checkout linked. */
function withoutBranchPullRequestsLinkedElsewhere(source: Threads, previous: Filtered | undefined) {
  let threads = releasedThreads.get(source);
  if (threads === undefined) {
    threads = previous === undefined ? undefined : replacedRow(previous, source);
    if (threads === undefined) {
      threads = source.map((thread) => {
        const branch = thread.branchPullRequest;
        if (!branch || !isBranchPullRequestLinkedElsewhere(source, thread, branch)) return thread;
        return released(thread);
      });
      if (threads.every((thread, index) => thread === source[index])) threads = source;
      else shareBranchPullRequestLinks(source, threads);
    }
    releasedThreads.set(source, threads);
  }
  return threads;
}

/**
 * Atoms over `ThreadCommandQueue`: its queued and pending updates shown on top of
 * `sourceSnapshotAtom`, and commands that go through it.
 */
export function createOptimisticThreadLifecycle<R, E>(
  runtime: Atom.AtomRuntime<ThreadCommandQueue | R, E>,
  sourceSnapshotAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<OrchestrationV2ShellSnapshot | null>,
) {
  const streamAtom = <A>(
    stream: (queue: ThreadCommandQueue["Service"]) => Stream.Stream<A>,
    empty: A,
  ) =>
    Atom.map(
      runtime.atom(Stream.unwrap(Effect.map(ThreadCommandQueue, stream)), { initialValue: empty }),
      (result) => AsyncResult.getOrElse(result, () => empty),
    );
  const pendingAtom = Atom.family((environmentId: EnvironmentId) =>
    streamAtom((queue) => queue.pending(environmentId), EMPTY_PENDING),
  );
  // Reading it keeps the device's queued changes syncing while the environment is live.
  const queuedAtom = Atom.family((environmentId: EnvironmentId) =>
    streamAtom((queue) => queue.queued(environmentId), EMPTY_QUEUED),
  );

  const snapshotAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: Filtered | undefined;
    return Atom.make((get) => {
      const snapshot = get(sourceSnapshotAtom(environmentId));
      if (snapshot === null) {
        previous = undefined;
        return snapshot;
      }
      const shown = applyPendingThreadUpdates(
        applyStoredTriage(snapshot, get(queuedAtom(environmentId))),
        get(pendingAtom(environmentId)),
      );
      const threads = withoutBranchPullRequestsLinkedElsewhere(shown.threads, previous);
      previous = { source: shown.threads, threads };
      return threads === shown.threads ? shown : { ...shown, threads };
    });
  });

  // Until the durable snapshot catches up, an older pending update can still replace what shows.
  const pendingThreadIdsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): ReadonlySet<ThreadId> =>
      pendingThreadIds(get(sourceSnapshotAtom(environmentId)), get(pendingAtom(environmentId))),
    ),
  );

  /** Threads with a change kept on the device until the environment is reachable. */
  const pendingSyncAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => queuedThreadIds(get(queuedAtom(environmentId)))),
  );

  const storedAtom = streamAtom<CommandOutboxContents>((queue) => queue.stored, EMPTY_STORED);
  /** Keys of the threads with any stored change, waiting or refused, for every environment. */
  const storedThreadKeysAtom = Atom.make(
    (get): ReadonlySet<string> => new Set(get(storedAtom).entries.map(threadKey)),
  );
  /** What is stored on the device and will not be sent, for every environment. */
  const outboxNoticesAtom = Atom.make((get) => outboxNotices(get(storedAtom)));
  /** How long the device keeps the changes that wait. */
  const outboxKeepingAtom = streamAtom<OutboxKeeping>((queue) => queue.keeping, "kept");
  /** Takes back a stored change that was never sent. */
  const discardStored: AtomCommand<CommandId, boolean, CommandOutboxStorageError | E> = {
    label: "environment-data:commands:thread:discard-stored",
    run: (registry, commandId) =>
      ThreadCommandQueue.use((queue) => queue.discard(commandId)).pipe(
        provideAtomRuntime(registry, runtime),
      ),
  };

  /** Applies the person's answer to a notice, after which it is not shown again. */
  const closeOutboxNotice: AtomCommand<ClosedOutboxNotice, void, CommandOutboxStorageError | E> = {
    label: "environment-data:commands:thread:close-outbox-notice",
    run: (registry, { about, answer }) =>
      ThreadCommandQueue.use((queue) =>
        about.type !== "unreadable"
          ? about.type === "set-aside" && answer !== "delete"
            ? Effect.void
            : Effect.asVoid(queue.dismiss(about.commandId))
          : queue.settleUnreadable(about.ids, answer === "delete" ? "delete" : "keep"),
      ).pipe(provideAtomRuntime(registry, runtime)),
  };

  const through = <Input extends { readonly threadId: ThreadId }, A, CE, B, BE>(
    command: AtomCommand<Target<Input>, A, CE>,
    run: (
      queue: ThreadCommandQueue["Service"],
      target: Target<Input>,
      send: (target: Target<Input>) => Effect.Effect<A, CE>,
    ) => Effect.Effect<B, BE>,
  ): AtomCommand<Target<Input>, B, BE | E> => ({
    label: command.label,
    run: (registry, target) =>
      ThreadCommandQueue.use((queue) =>
        run(queue, target, (sent) => command.run(registry, sent)),
      ).pipe(provideAtomRuntime(registry, runtime)),
  });
  const threadOf = (target: Target<{ readonly threadId: ThreadId }>) => ({
    environmentId: target.environmentId,
    threadId: target.input.threadId,
  });

  const wrap = <
    Input extends { readonly threadId: ThreadId },
    A extends { readonly sequence: number },
    CE,
  >(
    command: AtomCommand<Target<Input>, A, CE>,
    update: (input: Input) => ThreadShellUpdate,
  ) =>
    through(command, (queue, target, send) =>
      queue.optimistic(threadOf(target), update(target.input), send(target)),
    );

  const queueWhenOffline = <
    Input extends { readonly threadId: ThreadId; readonly commandId?: CommandId },
    A extends { readonly sequence: number },
    CE,
  >(
    command: AtomCommand<Target<Input>, A, CE>,
    toAction: (input: Input) => TriageAction,
  ) =>
    through(command, (queue, target, send) =>
      queue.queueWhenOffline(threadOf(target), toAction(target.input), (commandId) =>
        send({ ...target, input: { ...target.input, commandId } }),
      ),
    );

  const cancelQueued = <
    Input extends { readonly threadId: ThreadId },
    A extends { readonly sequence: number },
    CE,
  >(
    command: AtomCommand<Target<Input>, A, CE>,
    cancels: TriageAction["type"],
  ) =>
    through(command, (queue, target, send) =>
      queue.cancelQueued(threadOf(target), cancels, send(target)),
    );

  /**
   * Sends a message, or keeps it on the device until it can go. A first message, and one whose files
   * are not uploaded, go straight to the server.
   */
  const sendMessage = <
    Input extends StartThreadTurnInput,
    A extends { readonly sequence: number },
    CE,
  >(
    command: AtomCommand<Target<Input>, A, CE>,
  ) =>
    through(command, (queue, target, send) => {
      const { input } = target;
      const toAction = messageActionOf(input);
      if (toAction === undefined) return send(target);
      const { onSent, waitForSession: _waitForSession, ...rest } = input;
      return queue.sendMessage(
        threadOf(target),
        {
          toAction,
          hasFiles: input.message.attachments.length > 0,
          onStored: Effect.sync(() => onSent?.()),
        },
        (commandId) =>
          send({
            ...target,
            input: { ...(rest as Input), commandId, resendAfterSocketLoss: false },
          }),
      );
    });

  const onStored = (
    label: string,
    run: (
      queue: ThreadCommandQueue["Service"],
      commandId: CommandId,
    ) => Effect.Effect<void, CommandOutboxStorageError>,
  ): AtomCommand<CommandId, void, CommandOutboxStorageError | E> => ({
    label: `environment-data:commands:thread:${label}`,
    run: (registry, commandId) =>
      ThreadCommandQueue.use((queue) => run(queue, commandId)).pipe(
        provideAtomRuntime(registry, runtime),
      ),
  });
  /** Lets the messages behind a failed one go. */
  const sendTheRest = onStored("send-the-rest", (queue, id) => queue.sendTheRest(id));
  /** Sends a message that was refused or whose outcome is unknown, once the person chose to. */
  const sendAnyway = onStored("send-anyway", (queue, id) => queue.sendAnyway(id));
  /** Takes a message off the device and returns it, or undefined if the server may still take it. */
  const takeBack: AtomCommand<
    CommandId,
    CommandOutboxEntry | undefined,
    CommandOutboxStorageError | E
  > = {
    label: "environment-data:commands:thread:take-back",
    run: (registry, commandId) =>
      ThreadCommandQueue.use((queue) => queue.takeBack(commandId)).pipe(
        provideAtomRuntime(registry, runtime),
      ),
  };
  /** Sends a command under an id of this device, whose change counts as seen by later messages. */
  const own = <
    Input extends { readonly threadId: ThreadId; readonly commandId?: CommandId },
    A,
    CE,
  >(
    command: AtomCommand<Target<Input>, A, CE>,
  ) =>
    through(command, (queue, target, send) =>
      queue
        .ownCommandId(threadOf(target), target.input.commandId)
        .pipe(
          Effect.flatMap((commandId) => send({ ...target, input: { ...target.input, commandId } })),
        ),
    );
  /** The thread's messages that wait or failed on this device, in the order they were written. */
  const waitingMessagesByKeyAtom = Atom.family((key: string) => {
    let previous: CommandOutboxEntries = EMPTY_QUEUED;
    return Atom.make((get) => {
      const next = get(storedAtom).entries.filter(
        (entry) => isMessageEntry(entry) && threadKey(entry) === key,
      );
      const isSame =
        next.length === previous.length && next.every((entry, index) => entry === previous[index]);
      if (!isSame) previous = next;
      return previous;
    });
  });

  const waitingMessagesAtom = (thread: ScopedThreadRef) =>
    waitingMessagesByKeyAtom(threadKey(thread));

  return {
    sendMessage,
    sendTheRest,
    sendAnyway,
    takeBack,
    own,
    waitingMessagesAtom,
    snapshotAtom,
    pendingThreadIdsAtom,
    pendingSyncAtom,
    storedThreadKeysAtom,
    outboxNoticesAtom,
    outboxKeepingAtom,
    discardStored,
    closeOutboxNotice,
    wrap,
    queueWhenOffline,
    cancelQueued,
  };
}
