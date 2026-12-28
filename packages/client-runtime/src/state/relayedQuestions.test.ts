import { EnvironmentId, NodeId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2RuntimeRequest,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as Option from "effect/Option";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import type { LinkedThreadView } from "../linkedThread.ts";
import type { EnvironmentCatalogState } from "./connections.ts";
import { PrimaryConnectionTarget } from "../connection/model.ts";
import { threadKey } from "./entities.ts";
import { type EnvironmentThreadShell, presentThreadShell } from "./models.ts";
import { v2Now, v2Projection, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import type { LinkedThreadViewTarget } from "./peerLinks.ts";
import { childrenNotRelayed, createRelayedQuestionsAtom } from "./relayedQuestions.ts";
import type { PendingThreadRequests, ThreadPendingUserInput } from "./threadRequests.ts";
import { initialThreadStreamState } from "./threadStream.ts";

const here = EnvironmentId.make("here");
const there = EnvironmentId.make("there");
const requestId = RuntimeRequestId.make("question");
const orchestrator = { environmentId: here, threadId: ThreadId.make("orchestrator") };
const asker = { environmentId: there, threadId: ThreadId.make("asker") };
const relay = { ...asker, requestId, title: "Title when relayed" };

const request: ThreadPendingUserInput = {
  requestId,
  createdAt: "2026-12-01T00:00:00Z",
  questions: [],
  responseCapability: "live",
  dismissible: false,
};

/** The asking thread as the environment that links to it streams it. */
const linkedView = (
  status: OrchestrationV2RuntimeRequest["status"] | "absent",
  error: unknown = null,
) =>
  AsyncResult.success<LinkedThreadView>({
    thread: {
      ...initialThreadStreamState,
      projection: {
        ...v2Projection,
        runtimeRequests:
          status === "absent"
            ? []
            : [
                {
                  id: requestId,
                  nodeId: NodeId.make("node"),
                  providerTurnId: null,
                  nativeRequestRef: null,
                  kind: "user_input",
                  status,
                  responseCapability: { type: "message" },
                  createdAt: v2Now,
                  resolvedAt: null,
                },
              ],
      },
    },
    snapshot: null,
    error,
    history: { loading: false, failed: false },
    loadedHistory: null,
    loadEarlier: () => undefined,
  });

const askingShell = (openIds: ReadonlyArray<string> | null) =>
  presentThreadShell(there, {
    ...v2ThreadShell,
    id: asker.threadId,
    title: "Store migration",
    pendingRuntimeRequest:
      openIds === null
        ? null
        : { id: requestId, kind: "user_input", createdAt: v2Now, blocking: true, openIds },
  } satisfies OrchestrationV2ThreadShell);

function setup() {
  const registry = AtomRegistry.make();
  const catalog = Atom.make<EnvironmentCatalogState>({
    isReady: true,
    entries: new Map(
      [here, there].map((environmentId) => [
        environmentId,
        {
          target: new PrimaryConnectionTarget({
            environmentId,
            label: "Environment",
            httpBaseUrl: "https://example.test",
            wsBaseUrl: "wss://example.test",
          }),
          profile: Option.none(),
          enabled: true,
        },
      ]),
    ),
  });
  const snapshot = Atom.make<OrchestrationV2ShellSnapshot | null>({
    schemaVersion: 1,
    snapshotSequence: 1,
    projects: [],
    threads: [],
    archivedThreads: [],
  });
  const shells = Atom.family((_key: string) => Atom.make<EnvironmentThreadShell | null>(null));
  const pending = Atom.make<PendingThreadRequests | null>({ approvals: [], userInputs: [request] });
  const failed = Atom.make(false);
  const answered = Atom.make<ReadonlyArray<string>>([]);
  const phase = Atom.make<EnvironmentConnectionPhase | undefined>("connected");
  const linked = Atom.make<AsyncResult.AsyncResult<LinkedThreadView, unknown>>(
    AsyncResult.initial(),
  );
  const linkedReads: Array<LinkedThreadViewTarget> = [];
  const questionsAtom = createRelayedQuestionsAtom({
    catalogValueAtom: catalog,
    connectionPhaseAtom: () => phase,
    linkedThreadViewAtom: (target) => {
      linkedReads.push(target);
      return linked;
    },
    snapshotAtom: () => snapshot,
    threadShellAtom: (ref) => shells(threadKey(ref)),
    pendingRequestsAtom: () => pending,
    loadFailedAtom: () => failed,
    answeredAtom: () => Atom.make((get) => (id: string) => get(answered).includes(id)),
  })(orchestrator);
  registry.set(
    shells(threadKey(orchestrator)),
    presentThreadShell(here, {
      ...v2ThreadShell,
      id: orchestrator.threadId,
      relayedQuestions: [relay],
    }),
  );
  registry.set(shells(threadKey(asker)), askingShell([requestId]));
  registry.mount(questionsAtom);
  return {
    registry,
    catalog,
    snapshot,
    pending,
    failed,
    answered,
    phase,
    linked,
    linkedReads,
    askerShell: shells(threadKey(asker)),
    states: () => registry.get(questionsAtom).map(({ state }) => state.type),
    read: () => registry.get(questionsAtom),
  };
}

it("shows the asking thread's own question until that thread stops waiting on it", () => {
  const { registry, askerShell, read, states } = setup();
  expect(read()).toEqual([
    { relay, thread: asker, title: "Store migration", state: { type: "ready", request } },
  ]);

  // Another question there does not keep it; a stop, a dismissal or an answer all end here.
  registry.set(askerShell, askingShell(["another"]));
  expect(states()).toEqual([]);
  registry.set(askerShell, askingShell(null));
  expect(states()).toEqual([]);
  registry.set(askerShell, null);
  expect(states()).toEqual([]);
  registry.dispose();
});

it("drops a question this device answered before its thread's shell says so", () => {
  const { registry, pending, failed, answered, states } = setup();
  registry.set(pending, { approvals: [], userInputs: [] });
  expect(states()).toEqual([]);

  // Another question there failed to load, so nothing that did load is still open.
  registry.set(pending, null);
  registry.set(failed, true);
  registry.set(answered, [requestId]);
  expect(states()).toEqual([]);
  registry.dispose();
});

it("says why a question cannot be shown yet", () => {
  const { registry, catalog, snapshot, pending, failed, askerShell, read, states } = setup();
  registry.set(pending, null);
  expect(states()).toEqual(["loading"]);
  registry.set(failed, true);
  expect(states()).toEqual(["failed"]);

  registry.set(askerShell, null);
  registry.set(snapshot, null);
  expect(states()).toEqual(["loading"]);

  const { entries } = registry.get(catalog);
  registry.set(catalog, {
    ...registry.get(catalog),
    entries: new Map([...entries].filter(([id]) => id !== there)),
  });
  expect(read()).toMatchObject([{ title: "Title when relayed", state: { type: "unreachable" } }]);
  registry.dispose();
});

it("says that the asking machine is out of reach instead of loading without end", () => {
  const { registry, phase, snapshot, linked, askerShell, states } = setup();
  for (const lost of ["reconnecting", "offline", "error"] as const) {
    registry.set(phase, lost);
    registry.set(askerShell, askingShell([requestId]));
    expect(states()).toEqual(["unreachable"]);
    // Answered before the connection was lost.
    for (const shell of [askingShell(["another"]), askingShell(null), null]) {
      registry.set(linked, AsyncResult.initial());
      registry.set(askerShell, shell);
      expect(states()).toEqual([]);
      // Asked after it was lost, which the linking machine knows, also once it loses the thread too.
      for (const error of [null, new Error("did not answer")]) {
        registry.set(linked, linkedView("pending", error));
        expect(states()).toEqual(["unreachable"]);
      }
    }
    registry.set(linked, AsyncResult.initial());
  }
  registry.set(snapshot, null);
  expect(states()).toEqual(["unreachable"]);

  registry.set(askerShell, askingShell([requestId]));
  registry.set(phase, "connected");
  expect(states()).toEqual(["ready"]);
  registry.dispose();
});

it("drops a question closed on a machine this client only reaches through the linking one", () => {
  const { registry, phase, linked, linkedReads, states } = setup();
  registry.set(phase, "offline");
  expect(linkedReads.at(-1)).toEqual({
    environmentId: here,
    input: { environmentId: there, threadId: asker.threadId },
  });
  registry.set(linked, linkedView("absent"));
  expect(states()).toEqual([]);
  // The relay can arrive before the question does.
  registry.set(linked, linkedView("pending"));
  expect(states()).toEqual(["unreachable"]);
  // A lost stream keeps the thread as it was, which says nothing about a newer question.
  registry.set(linked, linkedView("absent", new Error("did not answer")));
  expect(states()).toEqual(["unreachable"]);
  const gone = { _tag: "PeerLinkThreadReadError", reason: "thread_not_found" };
  registry.set(linked, AsyncResult.failure(Cause.fail(gone)));
  expect(states()).toEqual([]);
  registry.set(linked, AsyncResult.failure(Cause.fail({ ...gone, reason: "unknown_link" })));
  expect(states()).toEqual(["unreachable"]);
  registry.set(linked, linkedView("resolved"));
  expect(states()).toEqual([]);

  // Closed for good, so nothing reads its thread again.
  linkedReads.length = 0;
  registry.set(phase, "reconnecting");
  expect(states()).toEqual([]);
  expect(linkedReads).toEqual([]);
  registry.dispose();
});

it("announces a child in the banner only for what the thread does not already show", () => {
  const { registry, read } = setup();
  const relayed = read();
  const child = askingShell([requestId]);
  expect(childrenNotRelayed([child], relayed)).toEqual([]);
  expect(childrenNotRelayed([child], [])).toEqual([child]);
  const asksMore = askingShell([requestId, "another"]);
  expect(childrenNotRelayed([asksMore], relayed)).toEqual([asksMore]);
  registry.dispose();
});
