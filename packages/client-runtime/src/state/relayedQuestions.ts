import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  OrchestrationV2ShellSnapshot,
  ThreadRelayedQuestion,
} from "@t3tools/contracts/orchestrationV2";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentCatalogState } from "./connections.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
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
    /** This client has no connection to the asking thread's environment, so it cannot say more. */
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
 * asked, so one that is answered, dismissed or stopped anywhere leaves by itself.
 */
export function createRelayedQuestionsAtom(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly snapshotAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<OrchestrationV2ShellSnapshot | null>;
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
  /** Reads pending requests without subscribing to their thread. */
  readonly pendingRequestsAtom: (ref: ScopedThreadRef) => Atom.Atom<PendingThreadRequests | null>;
  readonly loadFailedAtom: (ref: ScopedThreadRef) => Atom.Atom<boolean>;
}) {
  const family = Atom.family((key: string) => {
    let previous = NONE;
    return Atom.make((get) => {
      const relays = get(input.threadShellAtom(parseThreadKey(key)))?.source.relayedQuestions;
      if (relays === undefined || relays.length === 0) return (previous = NONE);
      const next = relays.flatMap((relay): ReadonlyArray<RelayedQuestion> => {
        const { environmentId, threadId, requestId } = relay;
        const thread = { environmentId, threadId };
        const catalog = get(input.catalogValueAtom);
        if (catalog.entries.get(environmentId)?.enabled !== true) {
          return catalog.isReady
            ? [{ relay, thread, title: relay.title, state: { type: "unreachable" } }]
            : [];
        }
        const shell = get(input.threadShellAtom(thread));
        if (shell === null) {
          return get(input.snapshotAtom(environmentId)) === null
            ? [{ relay, thread, title: relay.title, state: { type: "loading" } }]
            : [];
        }
        // Older servers name only one of the thread's requests, so the read decides for those.
        if (shell.waitingRequestKey === undefined) return [];
        const listed = shell.waitingRequestIds;
        if (listed !== undefined && !listed.includes(requestId)) return [];
        const entry = { relay, thread, title: shell.title };
        const pending = get(input.pendingRequestsAtom(thread));
        const request = pending?.userInputs.find((candidate) => candidate.requestId === requestId);
        // Shown in part while the rest loads. If that is lost, only a retry can make it answerable.
        if (request !== undefined && !request.loadFailed)
          return [{ ...entry, state: { type: "ready", request } }];
        if (get(input.loadFailedAtom(thread))) return [{ ...entry, state: { type: "failed" } }];
        // Read, and not there: just answered on this device, before the shell has said so.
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
