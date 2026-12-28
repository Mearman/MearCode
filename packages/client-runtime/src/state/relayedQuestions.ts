import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  OrchestrationV2ShellSnapshot,
  ThreadRelayedQuestion,
} from "@t3tools/contracts/orchestrationV2";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import { isLinkedThreadGone, type LinkedThreadView } from "../linkedThread.ts";
import type { EnvironmentCatalogState } from "./connections.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import type { LinkedThreadViewTarget } from "./peerLinks.ts";
import type { PendingThreadRequests, ThreadPendingUserInput } from "./threadRequests.ts";

/** Another thread's question as the thread it was relayed to shows it. */
export interface RelayedQuestion {
  readonly relay: ThreadRelayedQuestion;
  /** The thread that asked, where the answer goes. */
  readonly thread: ScopedThreadRef;
  readonly title: string;
  readonly state:
    | { readonly type: "ready"; readonly request: ThreadPendingUserInput }
    | { readonly type: "loading" }
    | { readonly type: "failed" }
    /** This client has no connection to the asking thread's environment, or has lost it. */
    | { readonly type: "unreachable" };
}

export const relayedQuestionKey = ({ environmentId, threadId, requestId }: ThreadRelayedQuestion) =>
  JSON.stringify([environmentId, threadId, requestId]);

const NONE: ReadonlyArray<RelayedQuestion> = [];

const requestIn = (state: RelayedQuestion["state"]) =>
  state.type === "ready" ? state.request : undefined;

const sameQuestion = (a: RelayedQuestion, b: RelayedQuestion) =>
  a.title === b.title &&
  a.state.type === b.state.type &&
  requestIn(a.state) === requestIn(b.state) &&
  relayedQuestionKey(a.relay) === relayedQuestionKey(b.relay);

/**
 * The questions relayed to a thread that still wait on the user. Each is read from the thread that
 * asked, so one that is answered, dismissed or stopped anywhere leaves by itself. Without a
 * connection to that thread's environment, the environment that links to it says when it closes.
 */
export function createRelayedQuestionsAtom(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly connectionPhaseAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<EnvironmentConnectionPhase | undefined>;
  readonly snapshotAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<OrchestrationV2ShellSnapshot | null>;
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
  /** Reads pending requests without subscribing to their thread. */
  readonly pendingRequestsAtom: (ref: ScopedThreadRef) => Atom.Atom<PendingThreadRequests | null>;
  readonly loadFailedAtom: (ref: ScopedThreadRef) => Atom.Atom<boolean>;
  /** Whether a request of the thread was answered on this device since the last read. */
  readonly answeredAtom: (ref: ScopedThreadRef) => Atom.Atom<(requestId: string) => boolean>;
  /** Streams a linked environment's thread through the environment that holds the link. */
  readonly linkedThreadViewAtom: (
    target: LinkedThreadViewTarget,
  ) => Atom.Atom<AsyncResult.AsyncResult<LinkedThreadView, unknown>>;
}) {
  // A closed question never opens again, so its thread's stream is not kept open for it.
  const closed = new Set<string>();
  const readElsewhere = (
    get: Atom.AtomContext,
    viaEnvironmentId: EnvironmentId,
    relay: ThreadRelayedQuestion,
  ): "open" | "closed" | "unknown" => {
    const key = relayedQuestionKey(relay);
    if (closed.has(key)) return "closed";
    const { environmentId, threadId, requestId } = relay;
    const read = get(
      input.linkedThreadViewAtom({
        environmentId: viaEnvironmentId,
        input: { environmentId, threadId },
      }),
    );
    if (AsyncResult.isFailure(read)) {
      return isLinkedThreadGone(Cause.squash(read.cause)) ? "closed" : "unknown";
    }
    if (!AsyncResult.isSuccess(read)) return "unknown";
    const { error, thread } = read.value;
    const request = thread.projection?.runtimeRequests.find(({ id }) => id === requestId);
    if (request === undefined) {
      // A page holds every pending request, but a lost stream's is from before it was lost. Not
      // remembered, because the relay can arrive before the question does.
      return thread.projection === null || error !== null ? "unknown" : "closed";
    }
    if (request.status === "pending") return "open";
    closed.add(key);
    return "closed";
  };
  const family = Atom.family((key: string) => {
    let previous = NONE;
    return Atom.make((get) => {
      const ref = parseThreadKey(key);
      const relays = get(input.threadShellAtom(ref))?.source.relayedQuestions;
      if (relays === undefined || relays.length === 0) return (previous = NONE);
      const next = relays.flatMap((relay): ReadonlyArray<RelayedQuestion> => {
        const { environmentId, threadId, requestId } = relay;
        const thread = { environmentId, threadId };
        const unreachable = (title: string): ReadonlyArray<RelayedQuestion> => [
          { relay, thread, title, state: { type: "unreachable" } },
        ];
        const catalog = get(input.catalogValueAtom);
        if (catalog.entries.get(environmentId)?.enabled !== true) {
          return catalog.isReady && readElsewhere(get, ref.environmentId, relay) !== "closed"
            ? unreachable(relay.title)
            : [];
        }
        const phase = get(input.connectionPhaseAtom(environmentId));
        const shell = get(input.threadShellAtom(thread));
        // Older servers name only one of the thread's requests, so the read decides for those.
        const waits =
          shell?.waitingRequestKey !== undefined &&
          shell.waitingRequestIds?.includes(requestId) !== false;
        if (phase !== "connected" && phase !== "connecting") {
          const elsewhere = readElsewhere(get, ref.environmentId, relay);
          // When the linking environment cannot say, what was read before the connection was lost does.
          const isOpen =
            elsewhere === "unknown"
              ? waits || (shell === null && get(input.snapshotAtom(environmentId)) === null)
              : elsewhere === "open";
          return isOpen ? unreachable(shell?.title ?? relay.title) : [];
        }
        if (shell === null) {
          return get(input.snapshotAtom(environmentId)) === null
            ? [{ relay, thread, title: relay.title, state: { type: "loading" } }]
            : [];
        }
        if (!waits) return [];
        const entry = { relay, thread, title: shell.title };
        const pending = get(input.pendingRequestsAtom(thread));
        const request = pending?.userInputs.find((candidate) => candidate.requestId === requestId);
        // Shown in part while the rest loads. If that is lost, only a retry can make it answerable.
        if (request !== undefined && !request.loadFailed)
          return [{ ...entry, state: { type: "ready", request } }];
        // Answered here before the shell has said so; what failed to load is another request.
        if (get(input.answeredAtom(thread))(requestId)) return [];
        if (get(input.loadFailedAtom(thread))) return [{ ...entry, state: { type: "failed" } }];
        // Read, and not there: no longer asked, before the shell has said so.
        return pending === null ? [{ ...entry, state: { type: "loading" } }] : [];
      });
      if (
        next.length === previous.length &&
        next.every((question, index) => sameQuestion(question, previous[index]!))
      ) {
        return previous;
      }
      return (previous = next);
    }).pipe(Atom.withLabel(`environment-relayed-questions:${key}`));
  });
  const none = Atom.make(NONE);
  return (ref: ScopedThreadRef | null) => (ref === null ? none : family(threadKey(ref)));
}

/** The children to announce in a thread, without those whose every request it already shows. */
export function childrenNotRelayed(
  children: ReadonlyArray<EnvironmentThreadShell>,
  relayed: ReadonlyArray<RelayedQuestion>,
): ReadonlyArray<EnvironmentThreadShell> {
  if (relayed.length === 0) return children;
  const shown = new Set(relayed.map(({ relay }) => relayedQuestionKey(relay)));
  const next = children.filter((child) => {
    const waiting =
      child.waitingRequestIds ??
      (child.waitingRequestId === undefined ? [] : [child.waitingRequestId]);
    return (
      child.hasPendingApprovals ||
      waiting.length === 0 ||
      !waiting.every((requestId) =>
        shown.has(JSON.stringify([child.environmentId, child.id, requestId])),
      )
    );
  });
  return next.length === children.length ? children : next;
}
