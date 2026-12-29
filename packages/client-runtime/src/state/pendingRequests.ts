import {
  isSilentRunForShell,
  latestCompletedRunRequestedAt,
  latestUserAuthoredMessageAt,
  linkCardStillAsks,
  requestsAwaitingCard,
} from "@t3tools/shared/waitingCards";
import type { RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2PendingRequests,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { request } from "../rpc/client.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { createEnvironmentQueryAtomFamily, isAwaitingAnswer } from "./runtime.ts";
import {
  derivePendingThreadRequests,
  type PendingThreadRequests,
  type ThreadPendingApproval,
} from "./threadRequests.ts";
import * as ThreadSnapshotLoader from "./threadSnapshotHttp.ts";

const NOTHING_PENDING: OrchestrationV2PendingRequests = {
  snapshotSequence: 0,
  runtimeRequests: [],
  turnItems: [],
  cut: [],
};

/**
 * The pending requests and their cards in a thread's newest page. The page always holds pending
 * approvals and questions, but holds a secret or link card only while it is among the newest turns.
 */
function pendingRequestsInPage(
  snapshotSequence: number,
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "runtimeRequests" | "turnItems" | "runs" | "messages"
  >,
): LoadedRequests {
  // A link card the person has moved past no longer asks, as the server's own read decides.
  const userAuthoredAt = latestUserAuthoredMessageAt(projection);
  const completedRunRequestedAt = latestCompletedRunRequestedAt(
    projection.runs.filter((run) => !isSilentRunForShell(run, projection)),
  );
  // Everything the page holds that no longer asks, so that naming one is not a failure to load it.
  const passed = new Set<string>([
    ...projection.runtimeRequests
      .filter((request) => request.status !== "pending")
      .map((request) => request.id),
    ...projection.turnItems
      .filter(
        (item) =>
          (item.type === "secret_request" && item.status !== "waiting") ||
          (item.type === "link_request" &&
            !(
              item.status === "waiting" &&
              linkCardStillAsks(item, userAuthoredAt) &&
              linkCardStillAsks(item, completedRunRequestedAt)
            )),
      )
      .map((item) => item.id),
  ]);
  const runtimeRequests = projection.runtimeRequests.filter((entry) => entry.status === "pending");
  const pending = new Set<string>(runtimeRequests.map((entry) => entry.id));
  // The page always keeps the card of a pending request, so a missing one is not stored yet.
  const cardless = requestsAwaitingCard(projection);
  return {
    snapshotSequence,
    runtimeRequests,
    turnItems: projection.turnItems.filter((item) =>
      item.type === "approval_request" || item.type === "user_input_request"
        ? pending.has(item.requestId)
        : (item.type === "secret_request" || item.type === "link_request") &&
          item.status === "waiting" &&
          !passed.has(item.id),
    ),
    cut: cardless,
    paged: true,
    passed: [...passed],
  };
}

const requestIdOf = (item: OrchestrationV2PendingRequests["turnItems"][number]): string =>
  "requestId" in item ? item.requestId : item.id;

/** `read` with each request in `whole` replacing its cut copy. */
function withWholeRequest(
  read: OrchestrationV2PendingRequests,
  requestId: RuntimeRequestId,
  whole: OrchestrationV2PendingRequests,
): OrchestrationV2PendingRequests {
  const cut = read.cut.filter((id) => id !== requestId);
  const replacements = new Map(
    whole.turnItems
      .filter((item) => requestIdOf(item) === requestId)
      .map((item) => [item.id, item]),
  );
  // Resolved between the two reads: a cut copy left behind would offer to approve cut text.
  if (replacements.size === 0) {
    return {
      ...read,
      runtimeRequests: read.runtimeRequests.filter((request) => request.id !== requestId),
      turnItems: read.turnItems.filter((item) => requestIdOf(item) !== requestId),
      cut,
    };
  }
  const turnItems = read.turnItems.map((item) => {
    const replacement = replacements.get(item.id);
    replacements.delete(item.id);
    return replacement ?? item;
  });
  // A card stored since the listing has nothing to replace.
  return { ...read, turnItems: [...turnItems, ...replacements.values()], cut };
}

/** A lost read is asked again a few times before the person is told and offered a retry. */
const RETRY = { schedule: Schedule.exponential("1 second"), times: 4 } as const;

/** A read, with what of it could not be had. */
type LoadedRequests = OrchestrationV2PendingRequests & {
  /** Cut requests whose full text could not be loaded. */
  readonly failed?: ReadonlyArray<RuntimeRequestId>;
  /** The latest read was lost; what is here is from before it. */
  readonly unread?: true;
  /** The server can be asked neither way, so only the thread's stream knows. */
  readonly unsupported?: true;
  /** Read from the newest page, which need not hold what the shell names. */
  readonly paged?: true;
  /** Requests and cards in that page which no longer ask. */
  readonly passed?: ReadonlyArray<string>;
};

const pageLocks = new WeakMap<object, Semaphore.Semaphore>();

const lostRead = (previous: Option.Option<LoadedRequests>): LoadedRequests => ({
  ...Option.getOrElse(previous, () => NOTHING_PENDING),
  unread: true,
});

/**
 * Reads what a thread waits on. A server that has the read is asked for it, and each request it
 * cut is then loaded whole, `emit` showing the cut copies meanwhile. Any other server is asked
 * for the thread's newest page once, never subscribed to.
 */
export const fetchPendingRequests = Effect.fn("EnvironmentThreads.fetchPendingRequests")(function* (
  threadId: ThreadId,
  emit: (value: LoadedRequests) => Effect.Effect<void>,
  previous: Option.Option<LoadedRequests> = Option.none(),
) {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const session = yield* SubscriptionRef.get(supervisor.session);
  if (Option.isNone(session)) return NOTHING_PENDING;
  const config = yield* Effect.option(session.value.initialConfig);
  if (Option.isNone(config)) return NOTHING_PENDING;
  if (config.value.environment.capabilities.pendingRequestsRead === true) {
    const listed = yield* request(ORCHESTRATION_V2_WS_METHODS.getPendingRequests, {
      threadId,
    }).pipe(Effect.retry(RETRY), Effect.option);
    if (Option.isNone(listed)) return lostRead(previous);
    let read: LoadedRequests = listed.value;
    // A request never changes its text, so one already whole is not cut again.
    if (Option.isSome(previous)) {
      const known = previous.value;
      const stillCut = new Set<string>(known.cut);
      for (const requestId of read.cut) {
        if (stillCut.has(requestId)) continue;
        if (!known.turnItems.some((item) => requestIdOf(item) === requestId)) continue;
        read = withWholeRequest(read, requestId, known);
      }
    }
    if (read.cut.length > 0) yield* emit(read);
    yield* Effect.forEach(
      read.cut,
      (requestId) =>
        request(ORCHESTRATION_V2_WS_METHODS.getPendingRequests, { threadId, requestId }).pipe(
          // Its card may still be on the way, and nothing else would ask for it again.
          Effect.filterOrFail(
            (whole) =>
              !whole.runtimeRequests.some((entry) => entry.id === requestId) ||
              whole.turnItems.some((item) => requestIdOf(item) === requestId),
            () => "awaiting-card" as const,
          ),
          Effect.retry(RETRY),
          Effect.map((whole) => {
            read = withWholeRequest(read, requestId, whole);
          }),
          // One that stays lost is marked, and the others still load.
          Effect.catch(() =>
            Effect.sync(() => {
              read = { ...read, failed: [...(read.failed ?? []), requestId] };
            }),
          ),
          Effect.andThen(Effect.suspend(() => (read.cut.length > 0 ? emit(read) : Effect.void))),
        ),
      { concurrency: 3, discard: true },
    );
    return read;
  }
  // A server that does not page snapshots would answer with the whole thread.
  if (config.value.threadSnapshotPagination !== true) {
    return { ...NOTHING_PENDING, unsupported: true as const };
  }
  const prepared = yield* SubscriptionRef.get(supervisor.prepared);
  if (Option.isNone(prepared)) return NOTHING_PENDING;
  const loader = yield* ThreadSnapshotLoader.ThreadSnapshotLoader;
  // One page at a time per environment; a read superseded while queued is interrupted unsent.
  const lock = pageLocks.get(supervisor) ?? Semaphore.makeUnsafe(1);
  pageLocks.set(supervisor, lock);
  // The last page had, which a later lost load must not replace.
  let latest = Option.none<LoadedRequests>();
  // Backing off outside the lock, so one thread's lost page does not hold up the others.
  yield* lock
    .withPermits(1)(loader.load(prepared.value, threadId))
    .pipe(
      Effect.flatMap((page) => {
        if (page._tag === "unavailable") return Effect.fail("unavailable" as const);
        const read =
          page._tag === "present"
            ? pendingRequestsInPage(page.snapshot.snapshotSequence, page.snapshot.projection)
            : NOTHING_PENDING;
        latest = Option.some(read);
        if (read.cut.length === 0) return Effect.void;
        // A card still on its way changes nothing that would ask for the page again.
        return emit(read).pipe(Effect.andThen(Effect.fail("awaiting-card" as const)));
      }),
      Effect.retry(RETRY),
      Effect.ignore,
    );
  if (Option.isNone(latest)) return lostRead(previous);
  const read = latest.value;
  return read.cut.length === 0 ? read : { ...read, failed: read.cut };
});

export function pendingRequestsFromRead(read: LoadedRequests): PendingThreadRequests {
  if (read.cut.length === 0) return derivePendingThreadRequests(read);
  const cut = new Set<string>(read.cut);
  // A question whose content the listing left out is not offered until it has loaded.
  const derived = derivePendingThreadRequests({
    ...read,
    turnItems: read.turnItems.filter(
      (item) =>
        item.type !== "user_input_request" || item.questions.length > 0 || !cut.has(item.requestId),
    ),
  });
  const failed = new Set<string>(read.failed);
  const mark = <T extends { readonly requestId: RuntimeRequestId }>(entry: T) =>
    cut.has(entry.requestId)
      ? {
          ...entry,
          cut: true as const,
          ...(failed.has(entry.requestId) ? { loadFailed: true as const } : {}),
        }
      : entry;
  return {
    approvals: derived.approvals.map(mark),
    userInputs: derived.userInputs.map(mark),
  };
}

/**
 * `shown`, with each request `read` still has only in part taken whole from the thread's older
 * copy where it has one: a request never changes its text.
 */
function withThreadCopies(
  shown: PendingThreadRequests,
  read: OrchestrationV2PendingRequests,
  own: PendingThreadRequests,
): PendingThreadRequests {
  const cut = new Set<string>(
    read.cut.filter((id) => read.runtimeRequests.some((request) => request.id === id)),
  );
  if (cut.size === 0) return shown;
  const merge = <
    T extends { readonly requestId: RuntimeRequestId; readonly cut?: true | undefined },
  >(
    entries: ReadonlyArray<T>,
    copies: ReadonlyArray<T>,
  ): ReadonlyArray<T> => {
    const whole = new Map(
      copies
        // A copy without its card is no more whole than the read's.
        .filter((copy) => cut.has(copy.requestId) && !copy.cut)
        .map((copy) => [copy.requestId, copy]),
    );
    const replaced = entries.map((entry) => {
      const copy = whole.get(entry.requestId);
      whole.delete(entry.requestId);
      return copy ?? entry;
    });
    return [...replaced, ...whole.values()];
  };
  return {
    approvals: merge(shown.approvals, own.approvals),
    userInputs: merge(shown.userInputs, own.userInputs),
  };
}

/** A cut approval takes only the decisions that refuse it: nobody approves what they cannot see. */
export function mayDecide(approval: Pick<ThreadPendingApproval, "cut">, decision: string): boolean {
  return !approval.cut || decision === "decline" || decision === "cancel";
}

export function approvalDecisionOptions<Choice extends { readonly decision: string }>(
  approval: Pick<ThreadPendingApproval, "cut">,
  options: ReadonlyArray<Choice>,
): ReadonlyArray<Choice> {
  return approval.cut ? options.filter((option) => mayDecide(approval, option.decision)) : options;
}

/** Secret and link cards in `read`, as the timeline rows their card components take. */
function waitingCardRows(
  read: OrchestrationV2PendingRequests,
): ReadonlyArray<OrchestrationV2ProjectedTurnItem> {
  const cut = new Set<string>(read.cut);
  return read.turnItems.flatMap((item, position) =>
    (item.type === "secret_request" || item.type === "link_request") && !cut.has(item.id)
      ? [
          {
            position,
            visibility: "local" as const,
            sourceThreadId: item.threadId,
            sourceItemId: item.id,
            item,
          },
        ]
      : [],
  );
}

const NO_CARDS: ReadonlyArray<OrchestrationV2ProjectedTurnItem> = [];

const answeredKey = (ref: ScopedThreadRef, requestId: string) =>
  `${threadKey(ref)}\u0000${requestId}`;

/** Whether an answer to `requestId` was accepted after the read at `readSequence` was made. */
const answeredSince = (
  answered: ReadonlyMap<string, number>,
  ref: ScopedThreadRef,
  requestId: string,
  readSequence: number,
) => readSequence < (answered.get(answeredKey(ref, requestId)) ?? 0);

/**
 * Requests this device has answered or dismissed, by the sequence that settled each. A read made
 * before it may still hold the request; one made after and listing it is asking again.
 */
const answeredRequestsAtom = Atom.make<ReadonlyMap<string, number>>(new Map<string, number>()).pipe(
  Atom.keepAlive,
  Atom.withLabel("environment-thread-answered-requests"),
);

/** Call once the server has accepted an answer to `requestId`, with the command's sequence. */
export function markRequestAnswered(
  registry: AtomRegistry.AtomRegistry,
  ref: ScopedThreadRef,
  requestId: RuntimeRequestId,
  sequence: number,
): void {
  registry.update(answeredRequestsAtom, (answered) =>
    new Map(answered).set(answeredKey(ref, requestId), sequence),
  );
}

/**
 * Pending requests that do not need their thread. The read follows the shell: it runs when the
 * shell first names a waiting request and again when `waitingRequestKey` changes.
 */
export function createPendingRequestAtoms<R, E>(input: {
  readonly runtime: Atom.AtomRuntime<
    EnvironmentRegistry.EnvironmentRegistry | ThreadSnapshotLoader.ThreadSnapshotLoader | R,
    E
  >;
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
  /** The atoms read from a thread's own stream. */
  readonly detail: {
    readonly pendingRequestsAtom: (ref: ScopedThreadRef) => Atom.Atom<PendingThreadRequests | null>;
    readonly sequenceAtom: (ref: ScopedThreadRef) => Atom.Atom<number>;
    readonly visibleTurnItemsAtom: (
      ref: ScopedThreadRef,
    ) => Atom.Atom<ReadonlyArray<OrchestrationV2ProjectedTurnItem>>;
  };
}) {
  const waitingKey = Atom.family((key: string) =>
    Atom.make((get) => get(input.threadShellAtom(parseThreadKey(key)))?.waitingRequestKey ?? null),
  );
  const query = createEnvironmentQueryAtomFamily(input.runtime, {
    label: "environment-data:thread:pending-requests",
    execute: (
      target: { readonly threadId: ThreadId },
      emit: (value: OrchestrationV2PendingRequests) => Effect.Effect<void>,
      previous: Option.Option<OrchestrationV2PendingRequests>,
    ) => fetchPendingRequests(target.threadId, emit, previous),
    refreshTrigger: (target, read) => {
      const shellAtom = input.threadShellAtom({
        environmentId: target.environmentId,
        threadId: target.input.threadId,
      });
      return Atom.make((get): string | null => {
        const shell = get(shellAtom);
        const next = shell?.waitingRequestKey ?? null;
        const held = Option.getOrNull(get.self<string | null>());
        // Without `openIds` the key also carries a time, which for a blocking request moves with every tool call. Re-reading on each would interrupt a slow read for ever, so for the same request the change waits for the read in flight and one more follows.
        const id = shell?.waitingRequestId;
        const onlyTimeChanged =
          shell?.waitingRequestIds === undefined &&
          id !== undefined &&
          held !== null &&
          held.startsWith(`${id} `) &&
          next?.startsWith(`${id} `) === true;
        return onlyTimeChanged && get(read).waiting ? held : next;
      });
    },
  });

  const queryFor = (ref: ScopedThreadRef) =>
    query({ environmentId: ref.environmentId, input: { threadId: ref.threadId } });

  const readingAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make(
      (get) => get(waitingKey(key)) !== null && isAwaitingAnswer(get(queryFor(ref))),
    );
  });

  /** The last answer for a waiting thread, which may be older than what the shell now says. */
  const answerAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get): LoadedRequests | null => {
      if (get(waitingKey(key)) === null) return null;
      return Option.getOrNull(AsyncResult.value(get(queryFor(ref))));
    });
  });

  /** The last answer while it is still true of the thread; null otherwise. */
  const readAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get): OrchestrationV2PendingRequests | null => {
      const read = get(answerAtomFamily(key));
      if (read === null) return null;
      const shell = get(input.threadShellAtom(ref));
      const named = shell?.waitingRequestId;
      const listed = shell?.waitingRequestIds;
      const holdsNamed =
        read.runtimeRequests.some((request) => request.id === named) ||
        read.turnItems.some((item) => item.id === named);
      const result = get(queryFor(ref));
      // An answer without the request the shell names is out of date, unless loading has ended and what it holds is known to be open: the shell lists it, or the page is new and need not hold the named card. A query that failed, as when the connection drops, still carries the page from before it.
      if (
        !holdsNamed &&
        (result.waiting ||
          (listed === undefined && (!read.paged || read.unread || AsyncResult.isFailure(result))))
      )
        return null;
      // Settled here, or no longer listed by the shell: gone before the next read lands.
      const answered = get(answeredRequestsAtom);
      const open = (requestId: string) =>
        !answeredSince(answered, ref, requestId, read.snapshotSequence) &&
        (listed === undefined || listed.includes(requestId));
      const runtimeRequests = read.runtimeRequests.filter((request) => open(request.id));
      const turnItems = read.turnItems.filter((item) => open(requestIdOf(item)));
      // Empty would say that all is answered, though the named request is still to load.
      if (!holdsNamed && runtimeRequests.length + turnItems.length === 0) return null;
      return runtimeRequests.length === read.runtimeRequests.length &&
        turnItems.length === read.turnItems.length
        ? read
        : { ...read, runtimeRequests, turnItems };
    }).pipe(Atom.withLabel(`environment-thread-pending-read:${key}`));
  });

  /** From the read alone, so reading it never subscribes to the thread. */
  const waitingRequestsAtomFamily = Atom.family((key: string) =>
    Atom.make((get) => {
      if (get(answerAtomFamily(key))?.unsupported) {
        return get(input.detail.pendingRequestsAtom(parseThreadKey(key)));
      }
      const read = get(readAtomFamily(key));
      return read === null ? null : pendingRequestsFromRead(read);
    }),
  );

  /** Whether a request of the thread was answered on this device since the last read. */
  const answeredAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) => {
      const answered = get(answeredRequestsAtom);
      const readSequence = get(answerAtomFamily(key))?.snapshotSequence ?? 0;
      return (requestId: string) => answeredSince(answered, ref, requestId, readSequence);
    });
  });

  // The thread's stream wins once it has applied everything the read saw.
  const pendingRequestsAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) => {
      const fromThread = get(input.detail.pendingRequestsAtom(ref));
      const last = get(answerAtomFamily(key));
      if (last === null) return fromThread;
      if (fromThread !== null && get(input.detail.sequenceAtom(ref)) >= last.snapshotSequence)
        return fromThread;
      // Null while the next read loads: an older copy of the thread would pass for "all answered", which drops drafts.
      const shown = get(waitingRequestsAtomFamily(key));
      const read = get(readAtomFamily(key));
      return shown === null || read === null || fromThread === null
        ? shown
        : withThreadCopies(shown, read, fromThread);
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-pending-requests:${key}`));
  });

  /** Secret and link cards to show while the thread's own rows have not caught up with the read. */
  const waitingCardsAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) => {
      const read = get(readAtomFamily(key));
      if (read === null) return NO_CARDS;
      if (get(input.detail.sequenceAtom(ref)) >= read.snapshotSequence) return NO_CARDS;
      const rows = waitingCardRows(read);
      if (rows.length === 0) return NO_CARDS;
      // A card the timeline already has, from its cache, never shows twice.
      const shown = new Set(
        get(input.detail.visibleTurnItemsAtom(ref)).map((row) => row.sourceItemId),
      );
      const cards = rows.filter((row) => !shown.has(row.sourceItemId));
      return cards.length === 0 ? NO_CARDS : cards;
    });
  });

  const cardOpenAtomFamily = Atom.family((key: string) =>
    Atom.make((get) => {
      const read = get(readAtomFamily(key));
      return read !== null && waitingCardRows(read).length > 0;
    }),
  );

  /** The requests that could not be loaded; a plain disconnect loses none. */
  const lostAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get): ReadonlyArray<string> => {
      const answer = get(answerAtomFamily(key));
      // Getting the query starts it, so only for a thread that waits on something.
      if (answer === null) return [];
      const result = get(queryFor(ref));
      if (result.waiting) return [];
      const named = get(input.threadShellAtom(ref))?.waitingRequestId;
      if (answer.unread) return named === undefined ? [] : [named];
      if (
        answer.paged &&
        !AsyncResult.isFailure(result) &&
        named !== undefined &&
        !answer.runtimeRequests.some((request) => request.id === named) &&
        !answer.turnItems.some((item) => item.id === named) &&
        !answer.passed?.includes(named) &&
        !answeredSince(get(answeredRequestsAtom), ref, named, answer.snapshotSequence)
      )
        return [named];
      const read: LoadedRequests | null = get(readAtomFamily(key));
      // A card is named by its item, and has no runtime request.
      return (read?.failed ?? []).filter(
        (id) =>
          read?.runtimeRequests.some((request) => request.id === id) ||
          read?.turnItems.some((item) => requestIdOf(item) === id),
      );
    });
  });

  const childLoadFailedAtomFamily = Atom.family((key: string) =>
    Atom.make((get) => get(lostAtomFamily(key)).length > 0),
  );

  // The open thread's own stream may hold what the read lost.
  const loadFailedAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) => {
      const lost = get(lostAtomFamily(key));
      if (lost.length === 0) return false;
      const own = get(input.detail.pendingRequestsAtom(ref));
      const held = new Set<string>([
        // One without its card holds nothing to show.
        ...(own?.approvals ?? []).filter((entry) => !entry.cut).map((entry) => entry.requestId),
        ...(own?.userInputs ?? []).map((entry) => entry.requestId),
        ...get(input.detail.visibleTurnItemsAtom(ref)).map((row) => row.sourceItemId),
      ]);
      return lost.some((id) => !held.has(id));
    });
  });

  return {
    loadFailedAtom: (ref: ScopedThreadRef) => loadFailedAtomFamily(threadKey(ref)),
    /** As `loadFailedAtom`, from the read alone, so it never subscribes to the thread. */
    childLoadFailedAtom: (ref: ScopedThreadRef) => childLoadFailedAtomFamily(threadKey(ref)),
    /** Loads again whatever failed, keeping what has already loaded. */
    retry: (registry: AtomRegistry.AtomRegistry, ref: ScopedThreadRef): void => {
      registry.refresh(queryFor(ref));
    },
    pendingReadAtom: (ref: ScopedThreadRef) => readAtomFamily(threadKey(ref)),
    /** Whether what the thread asks is being read. Only for a thread that waits on something. */
    readingAtom: (ref: ScopedThreadRef) => readingAtomFamily(threadKey(ref)),
    waitingRequestsAtom: (ref: ScopedThreadRef) => waitingRequestsAtomFamily(threadKey(ref)),
    answeredAtom: (ref: ScopedThreadRef) => answeredAtomFamily(threadKey(ref)),
    pendingRequestsAtom: (ref: ScopedThreadRef) => pendingRequestsAtomFamily(threadKey(ref)),
    waitingCardsAtom: (ref: ScopedThreadRef) => waitingCardsAtomFamily(threadKey(ref)),
    /**
     * Whether a secret or link card waits on the person. Unlike `waitingCardsAtom`, it stays true
     * when the card moves from above the composer into the thread's own rows.
     */
    cardOpenAtom: (ref: ScopedThreadRef) => cardOpenAtomFamily(threadKey(ref)),
  };
}

/**
 * Holds the read of every listed thread that waits on the person, so the request is on the device
 * before the thread is opened. Returns the stop.
 */
export function startPendingRequestLoader(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly threadsAtom: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  readonly readAtom: (ref: ScopedThreadRef) => Atom.Atom<unknown>;
}): () => void {
  const held = new Map<string, () => void>();
  const update = (threads: ReadonlyArray<EnvironmentThreadShell>) => {
    const waiting = new Set<string>();
    for (const thread of threads) {
      if (thread.waitingRequestKey === undefined) continue;
      const ref = { environmentId: thread.environmentId, threadId: thread.id };
      const key = threadKey(ref);
      waiting.add(key);
      if (!held.has(key)) held.set(key, input.registry.mount(input.readAtom(ref)));
    }
    for (const [key, release] of held) {
      if (waiting.has(key)) continue;
      release();
      held.delete(key);
    }
  };
  const unsubscribe = input.registry.subscribe(input.threadsAtom, update, { immediate: true });
  return () => {
    unsubscribe();
    for (const release of held.values()) release();
    held.clear();
  };
}
