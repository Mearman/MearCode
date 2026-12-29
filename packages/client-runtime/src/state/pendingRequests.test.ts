import {
  CommandId,
  EnvironmentId,
  NodeId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  type OrchestrationV2GetPendingRequestsInput,
  type OrchestrationV2PendingRequests,
} from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { respondToThreadUserInput } from "../operations/commands.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type * as RpcSession from "../rpc/session.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import {
  approvalDecisionOptions,
  createPendingRequestAtoms,
  fetchPendingRequests,
  markRequestAnswered,
  pendingRequestsFromRead,
  startPendingRequestLoader,
} from "./pendingRequests.ts";
import type { PendingThreadRequests } from "./threadRequests.ts";
import * as ThreadSnapshotLoader from "./threadSnapshotHttp.ts";

const threadId = ThreadId.make("thread-waiting");
const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");

const request = (id: string, kind: "command" | "user_input") => ({
  id: RuntimeRequestId.make(id),
  nodeId: NodeId.make(`node-${id}`),
  providerTurnId: null,
  nativeRequestRef: null,
  kind,
  status: "pending" as const,
  responseCapability: { type: "message" as const },
  createdAt: now,
  resolvedAt: null,
});

const base = (id: string) => ({
  id: TurnItemId.make(`item-${id}`),
  threadId,
  runId: null,
  nodeId: NodeId.make(`node-${id}`),
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "waiting" as const,
  title: null,
  startedAt: now,
  completedAt: null,
  updatedAt: now,
});

const question = {
  ...base("question"),
  type: "user_input_request" as const,
  requestId: RuntimeRequestId.make("question"),
  questions: [
    {
      id: "choice",
      header: "Choice",
      question: "Which one?",
      options: [{ label: "First", description: "The first one" }],
    },
  ],
};

const approval = (prompt: string) => ({
  ...base("approval"),
  type: "approval_request" as const,
  requestId: RuntimeRequestId.make("approval"),
  requestKind: "command" as const,
  prompt,
});

const read = (prompt: string, cut: boolean): OrchestrationV2PendingRequests => ({
  snapshotSequence: 1,
  runtimeRequests: [request("question", "user_input"), request("approval", "command")],
  turnItems: [question, approval(prompt)],
  cut: cut ? [RuntimeRequestId.make("approval")] : [],
});

/** A server that offers no thread stream: whatever is answered came from the request read. */
const makeSupervisor = Effect.fn("TestPendingRequests.makeSupervisor")(function* (input: {
  readonly reads: OrchestrationV2GetPendingRequestsInput[];
  readonly commands: OrchestrationV2Command[];
  readonly capability: boolean;
  readonly paging?: boolean;
  readonly phase?: SupervisorConnectionState["phase"];
  readonly serve?: (
    requested: OrchestrationV2GetPendingRequestsInput,
  ) =>
    | OrchestrationV2PendingRequests
    | Effect.Effect<OrchestrationV2PendingRequests, { readonly _tag: string }>;
}) {
  const client = {
    [ORCHESTRATION_V2_WS_METHODS.getPendingRequests]: (
      requested: OrchestrationV2GetPendingRequestsInput,
    ) =>
      Effect.suspend(() => {
        input.reads.push(requested);
        const served = input.serve
          ? input.serve(requested)
          : requested.requestId === undefined
            ? read("rm", true)
            : read("rm -r build", false);
        return Effect.isEffect(served) ? served : Effect.succeed(served);
      }),
    [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
      Effect.sync(() => {
        input.commands.push(command);
        return { sequence: input.commands.length };
      }),
  } as unknown as WsRpcProtocolClient;
  const session = {
    client,
    initialConfig: Effect.succeed({
      environment: {
        capabilities: input.capability ? { pendingRequestsRead: true } : {},
      },
      threadSnapshotPagination: input.paging ?? true,
    } as never),
  } as unknown as RpcSession.RpcSession;
  const connected: SupervisorConnectionState = {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    phase: input.phase ?? "connected",
  };
  return EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: new PrimaryConnectionTarget({
      environmentId: EnvironmentId.make("environment-1"),
      label: "Test environment",
      httpBaseUrl: "https://environment.example.test",
      wsBaseUrl: "wss://environment.example.test",
    }),
    state: yield* SubscriptionRef.make(connected),
    session: yield* SubscriptionRef.make(Option.some(session)),
    prepared: yield* SubscriptionRef.make(Option.some({} as PreparedConnection)),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  });
});

/** The newest page of a stock server, holding the same two requests. */
const pageLoader = (loads: ThreadId[]) =>
  Layer.succeed(ThreadSnapshotLoader.ThreadSnapshotLoader, {
    load: (_prepared, requested) =>
      Effect.sync(() => {
        loads.push(requested);
        const page = read("rm -r build", false);
        return {
          _tag: "present" as const,
          snapshot: {
            snapshotSequence: page.snapshotSequence,
            projection: {
              runtimeRequests: page.runtimeRequests,
              turnItems: page.turnItems,
              runs: [],
              messages: [],
            },
          } as never,
        };
      }),
  });

const random = Layer.succeed(
  SecureRandom.SecureRandom,
  SecureRandom.make((size) => new Uint8Array(size)),
);

const waiting = (requestId: string, version: number) =>
  ({
    environmentId: EnvironmentId.make("environment-1"),
    id: threadId,
    waitingRequestId: requestId,
    waitingRequestKey: `${requestId} ${version}`,
  }) as EnvironmentThreadShell;

/** The atoms over one waiting thread whose own stream has delivered nothing. */
const mountAtoms = Effect.fn("TestPendingRequests.mountAtoms")(function* (
  supervisor: EnvironmentSupervisor.EnvironmentSupervisor["Service"],
  initial: EnvironmentThreadShell,
  pages: ReturnType<typeof pageLoader> = pageLoader([]),
) {
  const clock = yield* Clock.Clock;
  const runtime = Atom.runtime(
    Layer.mergeAll(
      Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, {
        run: <A, E, R>(_id: EnvironmentId, effect: Effect.Effect<A, E, R>) =>
          Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        followStream: <A, E, R>(_id: EnvironmentId, stream: Stream.Stream<A, E, R>) =>
          Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        stateChanges: () => SubscriptionRef.changes(supervisor.state),
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]),
      pages,
      // Retries wait on the test clock.
      Layer.succeed(Clock.Clock, clock),
    ),
  );
  const shell = Atom.make(initial).pipe(Atom.keepAlive);
  const fromThread = Atom.make<PendingThreadRequests | null>(null).pipe(Atom.keepAlive);
  const sequence = Atom.make(0).pipe(Atom.keepAlive);
  const noRows = Atom.make([]);
  const atoms = createPendingRequestAtoms({
    runtime,
    threadShellAtom: () => shell,
    detail: {
      pendingRequestsAtom: () => fromThread,
      sequenceAtom: () => sequence,
      visibleTurnItemsAtom: () => noRows,
    },
  });
  const registry = AtomRegistry.make();
  const stop = startPendingRequestLoader({
    registry,
    threadsAtom: Atom.make((get) => [get(shell)]),
    readAtom: atoms.pendingReadAtom,
  });
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      stop();
      registry.dispose();
    }),
  );
  return { atoms, registry, shell, fromThread, sequence };
});

describe("pending requests without their thread", () => {
  it.effect("answers a question before any thread frame arrives", () => {
    const reads: OrchestrationV2GetPendingRequestsInput[] = [];
    const commands: OrchestrationV2Command[] = [];
    const emitted: OrchestrationV2PendingRequests[] = [];
    return Effect.gen(function* () {
      const supervisor = yield* makeSupervisor({ reads, commands, capability: true });
      const provide = Effect.provideService(
        EnvironmentSupervisor.EnvironmentSupervisor,
        supervisor,
      );
      const whole = yield* fetchPendingRequests(threadId, (value) =>
        Effect.sync(() => {
          emitted.push(value);
        }),
      ).pipe(provide);
      const requests = pendingRequestsFromRead(whole);
      yield* respondToThreadUserInput({
        commandId: CommandId.make("answer"),
        threadId,
        requestId: requests.userInputs[0]!.requestId,
        answers: { choice: "First" },
      }).pipe(provide);

      expect(commands).toEqual([
        {
          type: "runtime-request.respond",
          commandId: "answer",
          threadId,
          requestId: "question",
          answers: { choice: "First" },
        },
      ]);
      // Both requests show, and the cut approval cannot be accepted until it has loaded.
      const [cut] = pendingRequestsFromRead(emitted[0]!).approvals;
      const options = [{ decision: "accept" }, { decision: "decline" }];
      expect(approvalDecisionOptions(cut!, options)).toEqual([{ decision: "decline" }]);
      expect(requests.approvals).toHaveLength(1);
      expect(requests.userInputs).toHaveLength(1);
      expect(approvalDecisionOptions(requests.approvals[0]!, options)).toEqual(options);
      expect(requests.approvals[0]?.detail).toBe("rm -r build");
      expect(reads).toEqual([{ threadId }, { threadId, requestId: "approval" }]);
    }).pipe(Effect.provide(Layer.merge(random, pageLoader([]))));
  });

  it.effect("takes the newest page from a server without the read", () => {
    const reads: OrchestrationV2GetPendingRequestsInput[] = [];
    const loads: ThreadId[] = [];
    return Effect.gen(function* () {
      const supervisor = yield* makeSupervisor({ reads, commands: [], capability: false });
      const value = yield* fetchPendingRequests(threadId, () => Effect.void).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      );
      expect(reads).toEqual([]);
      expect(loads).toEqual([threadId]);
      expect(pendingRequestsFromRead(value).userInputs).toHaveLength(1);
      expect(pendingRequestsFromRead(value).approvals).toHaveLength(1);
    }).pipe(Effect.provide(pageLoader(loads)));
  });

  it.effect("drops a request resolved before its cut text loaded", () =>
    Effect.gen(function* () {
      const supervisor = yield* makeSupervisor({
        reads: [],
        commands: [],
        capability: true,
        serve: (requested) =>
          requested.requestId === undefined
            ? read("rm", true)
            : { snapshotSequence: 2, runtimeRequests: [], turnItems: [], cut: [] },
      });
      const value = yield* fetchPendingRequests(threadId, () => Effect.void).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      );
      expect(pendingRequestsFromRead(value).approvals).toEqual([]);
      expect(pendingRequestsFromRead(value).userInputs).toHaveLength(1);
    }).pipe(Effect.provide(pageLoader([]))),
  );

  it.effect("loads the other cut requests when one fails, then recovers it", () =>
    Effect.gen(function* () {
      const listing: OrchestrationV2PendingRequests = {
        ...read("rm", true),
        cut: [RuntimeRequestId.make("approval"), RuntimeRequestId.make("question")],
      };
      const reads: OrchestrationV2GetPendingRequestsInput[] = [];
      const emitted: OrchestrationV2PendingRequests[] = [];
      let failures = 1;
      const supervisor = yield* makeSupervisor({
        reads,
        commands: [],
        capability: true,
        serve: (requested) => {
          if (requested.requestId === undefined) return listing;
          if (requested.requestId === "approval" && failures-- > 0)
            return Effect.fail({ _tag: "Lost" });
          return read("rm -r build", false);
        },
      });
      const load = (previous?: OrchestrationV2PendingRequests) =>
        fetchPendingRequests(
          threadId,
          (value) =>
            Effect.sync(() => {
              emitted.push(value);
            }),
          Option.fromUndefinedOr(previous),
        ).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));
      const loading = yield* Effect.forkChild(load());
      yield* TestClock.adjust("1 minute");
      const value = yield* Fiber.join(loading);

      expect(value.cut).toEqual([]);
      expect(pendingRequestsFromRead(value).approvals[0]?.detail).toBe("rm -r build");
      expect(emitted.map((entry) => entry.cut)).toContainEqual(["approval"]);
      // One that stays lost is marked, the rest still loads, and asking again recovers it.
      failures = Number.POSITIVE_INFINITY;
      const failing = yield* Effect.forkChild(load());
      yield* TestClock.adjust("1 minute");
      const lost = yield* Fiber.join(failing);
      expect(lost.cut).toEqual(["approval"]);
      expect(pendingRequestsFromRead(lost).approvals[0]).toMatchObject({
        cut: true,
        loadFailed: true,
      });
      failures = 0;
      expect((yield* load(lost)).cut).toEqual([]);
      // A later read keeps what is already whole instead of showing it cut again.
      const before = reads.length;
      const again = yield* load(value);
      expect(again.cut).toEqual([]);
      expect(reads.slice(before)).toEqual([{ threadId }]);
    }).pipe(Effect.provide(pageLoader([]))),
  );

  it.effect("offers no question or card whose content the listing left out", () =>
    Effect.sync(() => {
      const listing = read("rm -r build", false);
      const stubbed = pendingRequestsFromRead({
        ...listing,
        turnItems: [{ ...question, questions: [] }, approval("rm")],
        cut: [RuntimeRequestId.make("question")],
      });
      expect(stubbed.userInputs).toEqual([]);
      expect(stubbed.approvals).toHaveLength(1);
    }),
  );

  it.effect("asks nothing of a thread that waits on nothing, such as a draft's reserved one", () =>
    Effect.gen(function* () {
      const environmentId = EnvironmentId.make("environment-1");
      const ref = { environmentId, threadId };
      const loads: ThreadId[] = [];
      const supervisor = yield* makeSupervisor({ reads: [], commands: [], capability: false });
      const { atoms, registry, shell } = yield* mountAtoms(
        supervisor,
        { environmentId, id: threadId } as EnvironmentThreadShell,
        pageLoader(loads),
      );
      // What an open chat mounts for its thread, listed or not.
      registry.mount(atoms.pendingRequestsAtom(ref));
      registry.mount(atoms.waitingCardsAtom(ref));
      registry.mount(atoms.loadFailedAtom(ref));
      registry.mount(atoms.childLoadFailedAtom(ref));
      yield* TestClock.adjust("1 minute");
      expect(loads).toEqual([]);

      registry.set(shell, waiting("question", 1));
      yield* AtomRegistry.toStream(registry, atoms.waitingRequestsAtom(ref)).pipe(
        Stream.filter((value) => value?.userInputs.length === 1),
        Stream.runHead,
      );
      expect(loads).toEqual([threadId]);
    }),
  );

  it.effect("follows the shell without subscribing to the thread", () =>
    Effect.gen(function* () {
      const environmentId = EnvironmentId.make("environment-1");
      const ref = { environmentId, threadId };
      const both = read("rm -r build", false);
      const only = (id: "question" | "approval", sequence: number) => ({
        snapshotSequence: sequence,
        runtimeRequests: both.runtimeRequests.filter((entry) => entry.id === id),
        turnItems: both.turnItems.filter((item) => "requestId" in item && item.requestId === id),
        cut: [],
      });
      let served: OrchestrationV2PendingRequests = only("question", 1);
      const supervisor = yield* makeSupervisor({
        reads: [],
        commands: [],
        capability: true,
        serve: () => served,
      });
      const { atoms, registry, shell, fromThread, sequence } = yield* mountAtoms(
        supervisor,
        waiting("question", 1),
      );
      const shows = (ids: ReadonlyArray<string>) =>
        AtomRegistry.toStream(registry, atoms.pendingRequestsAtom(ref)).pipe(
          Stream.filter((value) => {
            const shown = [...(value?.approvals ?? []), ...(value?.userInputs ?? [])]
              .map((entry) => String(entry.requestId))
              .toSorted();
            return shown.join() === ids.join();
          }),
          Stream.runHead,
        );

      yield* shows(["question"]);
      // A cached copy of the thread from before the request: the shell names one the read lacks.
      registry.set(fromThread, { approvals: [], userInputs: [] });
      registry.set(shell, waiting("approval", 2));
      expect(registry.get(atoms.pendingRequestsAtom(ref))).toBeNull();
      served = { ...both, snapshotSequence: 2 };
      registry.set(shell, waiting("approval", 3));
      yield* shows(["approval", "question"]);
      // Another device settles a request: the shell still names the same one but lists fewer,
      // and the read in hand still holds both.
      registry.set(shell, {
        ...waiting("approval", 3),
        waitingRequestIds: ["approval"],
      });
      yield* shows(["approval"]);
      registry.set(shell, {
        ...waiting("approval", 3),
        waitingRequestIds: ["approval", "question"],
      });
      yield* shows(["approval", "question"]);
      // Answered here while the shell keeps naming the other, so nothing reads again.
      markRequestAnswered(registry, ref, RuntimeRequestId.make("question"), 3);
      yield* shows(["approval"]);

      // The thread's stream takes over once it has applied what the read saw.
      registry.set(sequence, 3);
      yield* shows([]);
    }),
  );

  it.effect("offers a retry for a request that did not load, and loads it", () =>
    Effect.gen(function* () {
      const ref = { environmentId: EnvironmentId.make("environment-1"), threadId };
      let lost = true;
      const supervisor = yield* makeSupervisor({
        reads: [],
        commands: [],
        capability: true,
        serve: (requested) => {
          if (requested.requestId === undefined) return read("rm", true);
          return lost ? Effect.fail({ _tag: "Lost" }) : read("rm -r build", false);
        },
      });
      const { atoms, registry, fromThread } = yield* mountAtoms(supervisor, waiting("approval", 1));
      const becomes = (atom: Atom.Atom<boolean>, value: boolean) =>
        AtomRegistry.toStream(registry, atom).pipe(
          Stream.filter((next) => next === value),
          Stream.runHead,
        );
      const failed = yield* Effect.forkChild(becomes(atoms.loadFailedAtom(ref), true));
      yield* TestClock.adjust("1 minute");
      yield* Fiber.join(failed);

      // An open thread that already holds the request says nothing; a child's line stays.
      const own = pendingRequestsFromRead(read("rm -r build", false));
      registry.set(fromThread, own);
      expect(registry.get(atoms.loadFailedAtom(ref))).toBe(false);
      expect(registry.get(atoms.childLoadFailedAtom(ref))).toBe(true);
      const [held] = registry.get(atoms.pendingRequestsAtom(ref))!.approvals;
      expect(held?.detail).toBe("rm -r build");
      expect(held?.cut).toBeUndefined();
      registry.set(fromThread, null);

      lost = false;
      atoms.retry(registry, ref);
      const whole = yield* AtomRegistry.toStream(registry, atoms.waitingRequestsAtom(ref)).pipe(
        Stream.filter((value) => value?.approvals[0]?.detail === "rm -r build"),
        Stream.runHead,
      );
      expect(Option.getOrThrow(whole)?.approvals[0]?.cut).toBeUndefined();
      expect(registry.get(atoms.loadFailedAtom(ref))).toBe(false);
    }),
  );

  it.effect("offers a retry for a secret card that did not load, then shows it", () =>
    Effect.gen(function* () {
      const ref = { environmentId: EnvironmentId.make("environment-1"), threadId };
      const secret = {
        ...base("secret"),
        type: "secret_request" as const,
        label: "Token",
        reason: "To publish",
        secretStatus: "pending" as const,
      };
      const card: OrchestrationV2PendingRequests = {
        snapshotSequence: 1,
        runtimeRequests: [],
        turnItems: [secret],
        cut: [],
      };
      let lost = true;
      const supervisor = yield* makeSupervisor({
        reads: [],
        commands: [],
        capability: true,
        serve: (requested) => {
          if (requested.requestId === undefined) {
            return {
              ...card,
              turnItems: [{ ...secret, reason: "" }],
              cut: [RuntimeRequestId.make(secret.id)],
            };
          }
          return lost ? Effect.fail({ _tag: "Lost" }) : card;
        },
      });
      const { atoms, registry, shell, sequence } = yield* mountAtoms(
        supervisor,
        waiting(secret.id, 1),
      );
      const failed = yield* Effect.forkChild(
        AtomRegistry.toStream(registry, atoms.loadFailedAtom(ref)).pipe(
          Stream.filter((value) => value),
          Stream.runHead,
        ),
      );
      yield* TestClock.adjust("1 minute");
      yield* Fiber.join(failed);

      lost = false;
      atoms.retry(registry, ref);
      const cards = yield* AtomRegistry.toStream(registry, atoms.waitingCardsAtom(ref)).pipe(
        Stream.filter((rows) => rows.length > 0),
        Stream.runHead,
      );
      expect(Option.getOrThrow(cards)[0]?.item).toMatchObject({ reason: "To publish" });

      // The thread's own rows have the card now, and it still waits.
      registry.set(sequence, 9);
      expect(registry.get(atoms.waitingCardsAtom(ref))).toEqual([]);
      expect(registry.get(atoms.cardOpenAtom(ref))).toBe(true);
      registry.set(shell, {
        environmentId: ref.environmentId,
        id: threadId,
      } as EnvironmentThreadShell);
      expect(registry.get(atoms.cardOpenAtom(ref))).toBe(false);
    }),
  );

  it.effect("says nothing is lost while the environment is merely disconnected", () =>
    Effect.gen(function* () {
      const ref = { environmentId: EnvironmentId.make("environment-1"), threadId };
      const supervisor = yield* makeSupervisor({
        reads: [],
        commands: [],
        capability: true,
        phase: "offline",
      });
      const { atoms, registry } = yield* mountAtoms(supervisor, waiting("approval", 1));
      yield* TestClock.adjust("1 minute");

      expect(registry.get(atoms.loadFailedAtom(ref))).toBe(false);
    }),
  );

  it.effect("reads a child's approvals from its stream where the server has no other way", () =>
    Effect.gen(function* () {
      const ref = { environmentId: EnvironmentId.make("environment-1"), threadId };
      const supervisor = yield* makeSupervisor({
        reads: [],
        commands: [],
        capability: false,
        paging: false,
      });
      const { atoms, registry, fromThread } = yield* mountAtoms(supervisor, waiting("approval", 1));
      const own = pendingRequestsFromRead(read("rm -r build", false));
      registry.set(fromThread, own);
      const value = yield* AtomRegistry.toStream(registry, atoms.waitingRequestsAtom(ref)).pipe(
        Stream.filter((next) => next !== null),
        Stream.runHead,
      );

      expect(Option.getOrThrow(value)).toBe(own);
    }),
  );

  /** A newest page with these items, and what the person wrote after them. */
  const pageOf = (
    turnItems: ReadonlyArray<unknown>,
    messages: ReadonlyArray<unknown> = [],
    lost: { count: number } = { count: 0 },
    loads: ThreadId[] = [],
  ) =>
    Layer.succeed(ThreadSnapshotLoader.ThreadSnapshotLoader, {
      load: (_prepared, requested) =>
        Effect.sync(() => {
          loads.push(requested);
          if (requested === threadId && lost.count-- > 0) return { _tag: "unavailable" as const };
          return {
            _tag: "present" as const,
            snapshot: {
              snapshotSequence: 1,
              projection: { runtimeRequests: [], turnItems, runs: [], messages },
            } as never,
          };
        }),
    });

  const linkCard = {
    ...base("link"),
    type: "link_request" as const,
    label: "Connect",
    reason: "To publish",
    url: "https://example.com/connect",
  };

  it.effect("asks for a lost page again without holding up another thread", () => {
    const loads: ThreadId[] = [];
    const other = ThreadId.make("thread-other");
    return Effect.gen(function* () {
      const supervisor = yield* makeSupervisor({ reads: [], commands: [], capability: false });
      const load = (id: ThreadId) =>
        fetchPendingRequests(id, () => Effect.void).pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        );
      const first = yield* Effect.forkChild(load(threadId));
      const second = yield* Effect.forkChild(load(other));
      // Within the first thread's backoff.
      yield* TestClock.adjust("1 millis");
      expect(loads).toEqual([threadId, other]);
      yield* Fiber.join(second);
      yield* TestClock.adjust("1 minute");
      expect((yield* Fiber.join(first)).turnItems).toHaveLength(1);
    }).pipe(Effect.provide(pageOf([linkCard], [], { count: 1 }, loads)));
  });

  it.effect("drops a link card the user has written past", () =>
    Effect.gen(function* () {
      const supervisor = yield* makeSupervisor({ reads: [], commands: [], capability: false });
      const value = yield* fetchPendingRequests(threadId, () => Effect.void).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      );
      expect(value.turnItems).toEqual([]);
    }).pipe(
      Effect.provide(
        pageOf(
          [linkCard],
          [
            {
              id: "message",
              role: "user",
              createdBy: "user",
              text: "Never mind",
              attachments: [],
              updatedAt: DateTime.makeUnsafe("2026-01-02T00:00:00.000Z"),
            },
          ],
        ),
      ),
    ),
  );

  it.effect("offers a retry when the newest page lacks the card the shell names", () =>
    Effect.gen(function* () {
      const ref = { environmentId: EnvironmentId.make("environment-1"), threadId };
      const supervisor = yield* makeSupervisor({ reads: [], commands: [], capability: false });
      const { atoms, registry } = yield* mountAtoms(
        supervisor,
        waiting("item-secret", 1),
        pageOf([]),
      );
      yield* AtomRegistry.toStream(registry, atoms.loadFailedAtom(ref)).pipe(
        Stream.filter((value) => value),
        Stream.runHead,
      );
      expect(registry.get(atoms.childLoadFailedAtom(ref))).toBe(true);
      markRequestAnswered(registry, ref, RuntimeRequestId.make("item-secret"), 3);
      expect(registry.get(atoms.loadFailedAtom(ref))).toBe(false);
    }),
  );

  it.effect("says nothing is lost when the page holds the named request as settled", () =>
    Effect.gen(function* () {
      const ref = { environmentId: EnvironmentId.make("environment-1"), threadId };
      const supervisor = yield* makeSupervisor({ reads: [], commands: [], capability: false });
      const settled = { ...base("secret"), type: "secret_request" as const, status: "completed" };
      const { atoms, registry, shell } = yield* mountAtoms(
        supervisor,
        waiting("item-secret", 1),
        pageOf([settled]),
      );
      yield* TestClock.adjust("1 second");
      expect(registry.get(atoms.loadFailedAtom(ref))).toBe(false);
      registry.set(shell, waiting("item-gone", 2));
      yield* AtomRegistry.toStream(registry, atoms.loadFailedAtom(ref)).pipe(
        Stream.filter((value) => value),
        Stream.runHead,
      );
    }),
  );

  it.effect("lets a slow read finish while only the thread's time changes", () =>
    Effect.gen(function* () {
      const ref = { environmentId: EnvironmentId.make("environment-1"), threadId };
      const reads: OrchestrationV2GetPendingRequestsInput[] = [];
      const gate = yield* Deferred.make<void>();
      const supervisor = yield* makeSupervisor({
        reads,
        commands: [],
        capability: true,
        serve: () => Deferred.await(gate).pipe(Effect.as(read("rm -r build", false))),
      });
      const { atoms, registry, shell } = yield* mountAtoms(supervisor, waiting("approval", 1));
      yield* TestClock.adjust("1 second");
      expect(reads).toHaveLength(1);
      registry.set(shell, waiting("approval", 2));
      registry.set(shell, waiting("approval", 3));
      yield* TestClock.adjust("1 second");
      expect(reads).toHaveLength(1);

      yield* Deferred.succeed(gate, undefined);
      yield* TestClock.adjust("1 second");
      // One read follows, for whatever changed while the first was away.
      expect(reads).toHaveLength(2);
      expect(registry.get(atoms.waitingRequestsAtom(ref))?.approvals).toHaveLength(1);
    }),
  );

  it.effect("reads again at once when the shell names another request mid-read", () =>
    Effect.gen(function* () {
      const reads: OrchestrationV2GetPendingRequestsInput[] = [];
      const supervisor = yield* makeSupervisor({
        reads,
        commands: [],
        capability: true,
        serve: () => Effect.never,
      });
      const { registry, shell } = yield* mountAtoms(supervisor, waiting("approval", 1));
      yield* TestClock.adjust("1 second");
      registry.set(shell, waiting("question", 2));
      yield* TestClock.adjust("1 second");
      expect(reads).toHaveLength(2);
    }),
  );

  /** The listing as the server sends it between a request and its card. */
  const beforeCard: OrchestrationV2PendingRequests = {
    snapshotSequence: 1,
    runtimeRequests: [request("approval", "command")],
    turnItems: [],
    cut: [RuntimeRequestId.make("approval")],
  };
  const withCard: OrchestrationV2PendingRequests = {
    ...beforeCard,
    turnItems: [approval("rm -r build")],
    cut: [],
  };
  const decisions = [{ decision: "accept" }, { decision: "decline" }];

  it.effect("asks again for a request read before its card was stored", () =>
    Effect.gen(function* () {
      let early = 2;
      const emitted: OrchestrationV2PendingRequests[] = [];
      const supervisor = yield* makeSupervisor({
        reads: [],
        commands: [],
        capability: true,
        serve: (requested) =>
          requested.requestId === undefined || early-- > 0 ? beforeCard : withCard,
      });
      const loading = yield* Effect.forkChild(
        fetchPendingRequests(threadId, (value) =>
          Effect.sync(() => {
            emitted.push(value);
          }),
        ).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor)),
      );
      yield* TestClock.adjust("1 minute");
      const value = yield* Fiber.join(loading);

      const [first] = pendingRequestsFromRead(emitted[0]!).approvals;
      expect(approvalDecisionOptions(first!, decisions)).toEqual([{ decision: "decline" }]);
      const [whole] = pendingRequestsFromRead(value).approvals;
      expect(whole?.detail).toBe("rm -r build");
      expect(approvalDecisionOptions(whole!, decisions)).toEqual(decisions);
    }).pipe(Effect.provide(pageLoader([]))),
  );

  it.effect("keeps refusing what never gets a card, whatever the thread's copy says", () =>
    Effect.gen(function* () {
      const ref = { environmentId: EnvironmentId.make("environment-1"), threadId };
      const supervisor = yield* makeSupervisor({
        reads: [],
        commands: [],
        capability: true,
        serve: () => beforeCard,
      });
      const { atoms, registry, fromThread, sequence } = yield* mountAtoms(
        supervisor,
        waiting("approval", 1),
      );
      // An older copy of the thread, which has the request and not its card.
      registry.set(fromThread, pendingRequestsFromRead({ ...withCard, turnItems: [] }));
      const failed = yield* Effect.forkChild(
        AtomRegistry.toStream(registry, atoms.childLoadFailedAtom(ref)).pipe(
          Stream.filter((value) => value),
          Stream.runHead,
        ),
      );
      yield* TestClock.adjust("1 minute");
      yield* Fiber.join(failed);

      expect(registry.get(atoms.pendingRequestsAtom(ref))?.approvals).toMatchObject([
        { cut: true, loadFailed: true },
      ]);
      // The thread's copy has no more than the request, so the open thread still says so.
      expect(registry.get(atoms.loadFailedAtom(ref))).toBe(true);
      registry.set(sequence, 5);
      expect(registry.get(atoms.pendingRequestsAtom(ref))?.approvals).toMatchObject([
        { cut: true },
      ]);
    }),
  );

  /** A newest page per load, the last one repeating; `undefined` is a lost load. */
  const pagesInTurn = (pages: Array<OrchestrationV2PendingRequests | undefined>) => ({
    load: () =>
      Effect.sync(() => {
        const page = pages.length > 1 ? pages.shift() : pages[0];
        return page === undefined
          ? { _tag: "unavailable" as const }
          : {
              _tag: "present" as const,
              snapshot: {
                snapshotSequence: 1,
                projection: { ...page, runs: [], messages: [] },
              } as never,
            };
      }),
  });

  const loadStockPage = Effect.fnUntraced(function* (
    pages: Array<OrchestrationV2PendingRequests | undefined>,
    emitted: OrchestrationV2PendingRequests[] = [],
  ) {
    const supervisor = yield* makeSupervisor({ reads: [], commands: [], capability: false });
    const loading = yield* Effect.forkChild(
      fetchPendingRequests(threadId, (value) =>
        Effect.sync(() => {
          emitted.push(value);
        }),
      ).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.provideService(ThreadSnapshotLoader.ThreadSnapshotLoader, pagesInTurn(pages)),
      ),
    );
    yield* TestClock.adjust("1 minute");
    return yield* Fiber.join(loading);
  });

  it.effect("takes the newest page again until it has the card", () =>
    Effect.gen(function* () {
      const emitted: OrchestrationV2PendingRequests[] = [];
      const value = yield* loadStockPage([beforeCard, withCard], emitted);

      expect(pendingRequestsFromRead(emitted[0]!).approvals).toMatchObject([{ cut: true }]);
      expect(pendingRequestsFromRead(emitted[0]!).approvals[0]?.loadFailed).toBeUndefined();
      const [whole] = pendingRequestsFromRead(value).approvals;
      expect(whole?.detail).toBe("rm -r build");
      expect(whole?.cut).toBeUndefined();
    }),
  );

  it.effect("refuses an approval whose card never reaches the newest page", () =>
    Effect.gen(function* () {
      // The last load is lost, and what the one before held is kept.
      const value = yield* loadStockPage([beforeCard, undefined]);

      expect(pendingRequestsFromRead(value).approvals).toMatchObject([
        { cut: true, loadFailed: true },
      ]);
    }),
  );

  it.effect("shows the question a page holds when it lacks the card the shell names", () =>
    Effect.gen(function* () {
      const ref = { environmentId: EnvironmentId.make("environment-1"), threadId };
      const supervisor = yield* makeSupervisor({ reads: [], commands: [], capability: false });
      const page = read("rm -r build", false);
      const pages = pagesInTurn([
        {
          ...page,
          runtimeRequests: page.runtimeRequests.filter((entry) => entry.id === "question"),
          turnItems: [question],
        },
      ]);
      let slow = false;
      const { atoms, registry, shell } = yield* mountAtoms(
        supervisor,
        waiting("item-secret", 1),
        Layer.succeed(ThreadSnapshotLoader.ThreadSnapshotLoader, {
          load: () => Effect.suspend(() => (slow ? Effect.never : pages.load())),
        }),
      );
      yield* AtomRegistry.toStream(registry, atoms.loadFailedAtom(ref)).pipe(
        Stream.filter((value) => value),
        Stream.runHead,
      );

      expect(registry.get(atoms.pendingRequestsAtom(ref))?.userInputs).toMatchObject([
        { requestId: "question" },
      ]);

      // Until the page is read again, the last one says nothing about a newly named request.
      slow = true;
      registry.set(shell, waiting("approval", 2));
      expect(registry.get(atoms.pendingRequestsAtom(ref))).toBeNull();
      expect(registry.get(atoms.waitingRequestsAtom(ref))).toBeNull();
    }),
  );

  it.effect("does not show an old page again when the connection drops while it is read anew", () =>
    Effect.gen(function* () {
      const ref = { environmentId: EnvironmentId.make("environment-1"), threadId };
      const supervisor = yield* makeSupervisor({ reads: [], commands: [], capability: false });
      let slow = false;
      const { atoms, registry, shell } = yield* mountAtoms(
        supervisor,
        waiting("question", 1),
        Layer.succeed(ThreadSnapshotLoader.ThreadSnapshotLoader, {
          load: () =>
            Effect.suspend(() =>
              slow ? Effect.never : pagesInTurn([read("rm -r build", false)]).load(),
            ),
        }),
      );
      yield* AtomRegistry.toStream(registry, atoms.pendingRequestsAtom(ref)).pipe(
        Stream.filter((value) => value !== null),
        Stream.runHead,
      );

      // Both are settled elsewhere, a card is asked for, and the new page never lands.
      slow = true;
      registry.set(shell, waiting("item-secret", 2));
      yield* SubscriptionRef.update(supervisor.state, (state) => ({
        ...state,
        phase: "offline" as const,
      }));
      yield* TestClock.adjust("1 second");

      expect(registry.get(atoms.pendingRequestsAtom(ref))).toBeNull();
      expect(registry.get(atoms.waitingRequestsAtom(ref))).toBeNull();
      // Being offline is not a failure to load.
      expect(registry.get(atoms.loadFailedAtom(ref))).toBe(false);
    }),
  );

  it.effect("keeps a loaded question the server still lists when reading a second one fails", () =>
    Effect.gen(function* () {
      const ref = { environmentId: EnvironmentId.make("environment-1"), threadId };
      const both = read("rm -r build", false);
      let lost = false;
      const supervisor = yield* makeSupervisor({
        reads: [],
        commands: [],
        capability: true,
        serve: () =>
          lost
            ? Effect.fail({ _tag: "Lost" })
            : {
                ...both,
                runtimeRequests: both.runtimeRequests.filter((entry) => entry.id === "question"),
                turnItems: [question],
              },
      });
      const listing = (named: string, ids: ReadonlyArray<string>) => ({
        ...waiting(named, 1),
        waitingRequestIds: ids,
        waitingRequestKey: ids.join(" "),
      });
      const { atoms, registry, shell } = yield* mountAtoms(
        supervisor,
        listing("question", ["question"]),
      );
      const shown = () =>
        registry.get(atoms.pendingRequestsAtom(ref))?.userInputs.map((entry) => entry.requestId);
      yield* AtomRegistry.toStream(registry, atoms.pendingRequestsAtom(ref)).pipe(
        Stream.filter((value) => value !== null),
        Stream.runHead,
      );

      lost = true;
      const namesAnother = Effect.fnUntraced(function* (ids: ReadonlyArray<string>) {
        registry.set(shell, listing("approval", ids));
        // Not yet read, which must not pass for read and closed.
        expect(registry.get(atoms.pendingRequestsAtom(ref))).toBeNull();
        expect(registry.get(atoms.waitingRequestsAtom(ref))).toBeNull();
        const failed = yield* Effect.forkChild(
          AtomRegistry.toStream(registry, atoms.loadFailedAtom(ref)).pipe(
            Stream.filter((value) => value),
            Stream.runHead,
          ),
        );
        yield* TestClock.adjust("1 minute");
        yield* Fiber.join(failed);
      });
      yield* namesAnother(["question", "approval"]);
      expect(shown()).toEqual(["question"]);

      // Answered here, the thread's failure line stays for the other request alone.
      expect(registry.get(atoms.answeredAtom(ref))("question")).toBe(false);
      markRequestAnswered(registry, ref, RuntimeRequestId.make("question"), 2);
      expect(registry.get(atoms.waitingRequestsAtom(ref))).toBeNull();
      expect(registry.get(atoms.childLoadFailedAtom(ref))).toBe(true);
      expect(registry.get(atoms.answeredAtom(ref))("question")).toBe(true);
      expect(registry.get(atoms.answeredAtom(ref))("approval")).toBe(false);

      // Answered on another device since, so nothing that did load is still open.
      yield* namesAnother(["approval"]);
      expect(shown()).toBeUndefined();
    }),
  );

  it.effect("shows a request again when a read made after the answer still lists it", () =>
    Effect.gen(function* () {
      const ref = { environmentId: EnvironmentId.make("environment-1"), threadId };
      let sequence = 1;
      const supervisor = yield* makeSupervisor({
        reads: [],
        commands: [],
        capability: true,
        serve: () => ({ ...read("rm -r build", false), snapshotSequence: sequence }),
      });
      const { atoms, registry, shell } = yield* mountAtoms(supervisor, waiting("approval", 1));
      const shows = (approvals: number) =>
        AtomRegistry.toStream(registry, atoms.waitingRequestsAtom(ref)).pipe(
          Stream.filter((value) => value?.approvals.length === approvals),
          Stream.runHead,
        );
      yield* shows(1);
      markRequestAnswered(registry, ref, RuntimeRequestId.make("approval"), 2);
      yield* shows(0);

      // A server that reuses the id asks the next step under it.
      sequence = 3;
      registry.set(shell, waiting("approval", 2));
      yield* shows(1);
    }),
  );
});
