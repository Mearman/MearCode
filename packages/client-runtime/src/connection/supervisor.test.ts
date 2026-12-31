import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import { BearerConnectionProfile, type ConnectionCatalogEntry } from "./catalog.ts";
import * as Connectivity from "./connectivity.ts";
import * as ConnectionDriver from "./driver.ts";
import {
  BearerConnectionTarget,
  ConnectionTransientError,
  RelayConnectionTarget,
} from "./model.ts";
import { connectionRouteId } from "./routes.ts";
import * as EnvironmentSupervisor from "./supervisor.ts";
import * as ConnectionWakeups from "./wakeups.ts";

const environmentId = EnvironmentId.make("environment-1");
const RELAY = new RelayConnectionTarget({ environmentId, label: "Host" });
const LEARNED = new BearerConnectionTarget({
  environmentId,
  label: "Host",
  connectionId: "learned:environment-1:https://old.example.test",
});
const RELAY_ENTRY: ConnectionCatalogEntry = {
  target: RELAY,
  profile: Option.none(),
  enabled: true,
};
const LEARNED_THEN_RELAY_ENTRY: ConnectionCatalogEntry = {
  target: LEARNED,
  profile: Option.some(
    new BearerConnectionProfile({
      connectionId: LEARNED.connectionId,
      environmentId,
      label: "Host",
      httpBaseUrl: "https://old.example.test/",
      wsBaseUrl: "wss://old.example.test/",
      learned: true,
      authorization: "t3-connect",
    }),
  ),
  alternateRoutes: [{ target: RELAY, profile: Option.none() }],
  enabled: true,
};

it.effect("a resume does not adopt a route withdrawn while its replacement connected", () =>
  Effect.gen(function* () {
    const wakeups = yield* Queue.unbounded<ConnectionWakeups.ConnectionWakeup>();
    const probed = yield* Deferred.make<void>();
    const replacementDialing = yield* Deferred.make<void>();
    const finishReplacement = yield* Deferred.make<void>();
    let dials = 0;

    const dependencies = Layer.mergeAll(
      Layer.succeed(
        Connectivity.Connectivity,
        Connectivity.Connectivity.of({ status: Effect.succeed("online"), changes: Stream.never }),
      ),
      Layer.succeed(
        ConnectionWakeups.ConnectionWakeups,
        ConnectionWakeups.ConnectionWakeups.of({ changes: Stream.fromQueue(wakeups) }),
      ),
      Layer.succeed(
        ConnectionDriver.ConnectionDriver,
        ConnectionDriver.ConnectionDriver.of({
          connect: () =>
            Effect.gen(function* () {
              dials += 1;
              const dial = dials;
              // The relay stops answering, so the resume's replacement falls back to the other route.
              const target = dial === 2 ? LEARNED : RELAY;
              if (dial === 2) {
                yield* Deferred.succeed(replacementDialing, undefined);
                yield* Deferred.await(finishReplacement);
              }
              return {
                prepared: {
                  environmentId,
                  label: "Host",
                  httpBaseUrl: "https://host.example.test",
                  socketUrl: "wss://host.example.test/ws",
                  httpAuthorization: null,
                  target,
                },
                session: {
                  client: {} as WsRpcProtocolClient,
                  initialConfig: Effect.never,
                  subscribeServerConfig: () => Stream.never,
                  ready: Effect.void,
                  probe: Deferred.succeed(probed, undefined).pipe(Effect.andThen(Effect.never)),
                  socketOpened: Effect.void,
                  inboundFrames: Effect.succeed(0),
                  awaitingReply: Effect.succeed(false),
                  closed: Effect.never,
                },
                refusedRouteIds: [],
              };
            }),
          preflight: () => Effect.succeed("silent"),
          checkHost: () => Effect.succeed("unchecked"),
        }),
      ),
    );

    const supervisor = yield* EnvironmentSupervisor.make(LEARNED_THEN_RELAY_ENTRY, {
      initiallyDesired: true,
      initialPreferredRouteId: Option.some(connectionRouteId(RELAY)),
    }).pipe(Effect.provide(dependencies));
    const connected = (generation: number) =>
      SubscriptionRef.changes(supervisor.state).pipe(
        Stream.filter((state) => state.phase === "connected" && state.generation === generation),
        Stream.runHead,
      );

    yield* connected(1);
    yield* Queue.offer(wakeups, "application-active-probe");
    yield* Deferred.await(probed);
    yield* TestClock.adjust("150 millis");
    yield* Deferred.await(replacementDialing);

    yield* supervisor.updateEntry!(RELAY_ENTRY);
    yield* Deferred.succeed(finishReplacement, undefined);
    yield* connected(2);

    const active = Option.getOrThrow(yield* SubscriptionRef.get(supervisor.prepared));
    expect(connectionRouteId(active.target)).toBe(connectionRouteId(RELAY));
  }),
);

it.effect(
  "each attempt leads with the route that worked last and is more patient than the one before",
  () =>
    Effect.gen(function* () {
      const attempts: Array<{ readonly first: string; readonly patience: number | undefined }> = [];
      const attempted = yield* Queue.unbounded<void>();
      const saved = "bearer:first";
      const target = new BearerConnectionTarget({
        environmentId,
        label: "Host",
        connectionId: saved,
      });
      const entry: ConnectionCatalogEntry = {
        target,
        profile: Option.some(
          new BearerConnectionProfile({
            connectionId: saved,
            environmentId,
            label: "Host",
            httpBaseUrl: "http://192.168.1.10:3773/",
            wsBaseUrl: "ws://192.168.1.10:3773/",
          }),
        ),
        alternateRoutes: [{ target: RELAY, profile: Option.none() }],
        enabled: true,
      };
      const dependencies = Layer.mergeAll(
        Layer.succeed(
          Connectivity.Connectivity,
          Connectivity.Connectivity.of({ status: Effect.succeed("online"), changes: Stream.never }),
        ),
        Layer.succeed(
          ConnectionWakeups.ConnectionWakeups,
          ConnectionWakeups.ConnectionWakeups.of({ changes: Stream.never }),
        ),
        Layer.succeed(
          ConnectionDriver.ConnectionDriver,
          ConnectionDriver.ConnectionDriver.of({
            connect: Effect.fnUntraced(function* (dialled, _report, options) {
              attempts.push({
                first: connectionRouteId(dialled.target),
                patience: options?.patience,
              });
              yield* Queue.offer(attempted, undefined);
              return yield* new ConnectionTransientError({ reason: "timeout", detail: "silent" });
            }),
            preflight: () => Effect.succeed("silent"),
            checkHost: () => Effect.succeed("unchecked"),
          }),
        ),
      );
      const supervisor = yield* EnvironmentSupervisor.make(entry, {
        initiallyDesired: true,
        initialPreferredRouteId: Option.some(connectionRouteId(RELAY)),
      }).pipe(Effect.provide(dependencies));

      yield* Queue.take(attempted);
      yield* TestClock.adjust("2 seconds");
      yield* Queue.take(attempted);
      // Asking for a retry skips the wait, and says nothing about how busy the machine is.
      yield* supervisor.retryNow;
      yield* Queue.take(attempted);
      yield* TestClock.adjust("2 seconds");
      yield* Queue.take(attempted);
      const first = connectionRouteId(RELAY);
      expect(attempts).toEqual([1, 2, 4, 4].map((patience) => ({ first, patience })));
    }),
);

it.effect("gives up on a stuck route by its own share of time once the others failed", () =>
  Effect.gen(function* () {
    const dialled = yield* Deferred.make<void>();
    const route = (index: number) => {
      const connectionId = `bearer:${index}`;
      const target = new BearerConnectionTarget({ environmentId, label: "Host", connectionId });
      const profile = new BearerConnectionProfile({
        connectionId,
        environmentId,
        label: "Host",
        httpBaseUrl: `http://192.168.${index}.10:3773/`,
        wsBaseUrl: `ws://192.168.${index}.10:3773/`,
      });
      return { target, profile: Option.some(profile) };
    };
    const alternateRoutes = Array.from({ length: 11 }, (_, index) => route(index + 1));
    const dependencies = Layer.mergeAll(
      Layer.succeed(
        Connectivity.Connectivity,
        Connectivity.Connectivity.of({ status: Effect.succeed("online"), changes: Stream.never }),
      ),
      Layer.succeed(
        ConnectionWakeups.ConnectionWakeups,
        ConnectionWakeups.ConnectionWakeups.of({ changes: Stream.never }),
      ),
      Layer.succeed(
        ConnectionDriver.ConnectionDriver,
        ConnectionDriver.ConnectionDriver.of({
          connect: Effect.fnUntraced(function* (_entry, _report, options) {
            yield* Effect.sleep("5 seconds");
            const error = new ConnectionTransientError({ reason: "network", detail: "refused" });
            for (const { target } of alternateRoutes) {
              yield* options!.onRouteFailure!({
                routeId: connectionRouteId(target),
                error,
                answered: false,
              });
            }
            yield* Deferred.succeed(dialled, undefined);
            return yield* Effect.never;
          }),
          preflight: () => Effect.succeed("silent"),
          checkHost: () => Effect.succeed("unchecked"),
        }),
      ),
    );
    const supervisor = yield* EnvironmentSupervisor.make(
      { ...route(0), alternateRoutes, enabled: true },
      { initiallyDesired: true },
    ).pipe(Effect.provide(dependencies));
    const phase = SubscriptionRef.get(supervisor.state).pipe(Effect.map((state) => state.phase));

    yield* TestClock.adjust("5 seconds");
    yield* Deferred.await(dialled);
    yield* TestClock.adjust("14 seconds");
    expect(yield* phase).toBe("connecting");
    yield* TestClock.adjust("1 second");
    expect(yield* phase).toBe("backoff");
  }),
);

it.effect(
  "ends the steady approval pace ten minutes after the first ask, however long attempts last",
  () =>
    Effect.gen(function* () {
      const minute = 60_000;
      const startedAt: Array<number> = [];
      const fastUntil: Array<bigint | undefined> = [];
      const dependencies = Layer.mergeAll(
        Layer.succeed(
          Connectivity.Connectivity,
          Connectivity.Connectivity.of({ status: Effect.succeed("online"), changes: Stream.never }),
        ),
        Layer.succeed(
          ConnectionWakeups.ConnectionWakeups,
          ConnectionWakeups.ConnectionWakeups.of({ changes: Stream.never }),
        ),
        Layer.succeed(
          ConnectionDriver.ConnectionDriver,
          ConnectionDriver.ConnectionDriver.of({
            connect: Effect.fnUntraced(function* (_entry, _report, options) {
              startedAt.push(yield* Clock.currentTimeMillis);
              fastUntil.push(options?.approvalFastUntil);
              const error = new ConnectionTransientError({
                reason: "approval-pending",
                detail: "waiting",
              });
              const routeId = connectionRouteId(RELAY);
              yield* options!.onRouteFailure!({ routeId, error, answered: false });
              yield* Effect.sleep("10 seconds");
              return yield* error;
            }),
            preflight: () => Effect.succeed("silent"),
            checkHost: () => Effect.succeed("unchecked"),
          }),
        ),
      );
      yield* EnvironmentSupervisor.make(LEARNED_THEN_RELAY_ENTRY, { initiallyDesired: true }).pipe(
        Effect.provide(dependencies),
      );
      yield* Effect.forEach(Array.from({ length: 20 * 30 }), () => TestClock.adjust("2 seconds"));

      const steady = startedAt.filter((at) => at < 10 * minute);
      expect(steady).toHaveLength(43);
      expect(startedAt.length - steady.length).toBeLessThan(12);
      expect(new Set(fastUntil)).toEqual(new Set([BigInt(10 * minute) * 1_000_000n]));
    }),
);

it.effect.each([
  ["the machine", false],
  ["this device", true],
] as const)("asks for approval at the steady pace again after an outage of %s", ([, isDevice]) =>
  Effect.gen(function* () {
    const minute = 60_000;
    const outageEndsAt = 15 * minute;
    const askedAt: Array<number> = [];
    const network = yield* Queue.unbounded<"online" | "offline">();
    const dependencies = Layer.mergeAll(
      Layer.succeed(
        Connectivity.Connectivity,
        Connectivity.Connectivity.of({
          status: Effect.succeed("online"),
          changes: Stream.fromQueue(network),
        }),
      ),
      Layer.succeed(
        ConnectionWakeups.ConnectionWakeups,
        ConnectionWakeups.ConnectionWakeups.of({ changes: Stream.never }),
      ),
      Layer.succeed(
        ConnectionDriver.ConnectionDriver,
        ConnectionDriver.ConnectionDriver.of({
          connect: Effect.fnUntraced(function* (_entry, _report, options) {
            const now = yield* Clock.currentTimeMillis;
            const isReachable = isDevice || now < 10_000 || now >= outageEndsAt;
            if (isReachable) askedAt.push(now);
            const error = new ConnectionTransientError({
              reason: isReachable ? "approval-pending" : "network",
              detail: isReachable ? "waiting" : "unreachable",
            });
            const routeId = connectionRouteId(RELAY);
            yield* options!.onRouteFailure!({ routeId, error, answered: false });
            return yield* error;
          }),
          preflight: () => Effect.succeed("silent"),
          checkHost: () => Effect.succeed("unchecked"),
        }),
      ),
    );
    yield* EnvironmentSupervisor.make(LEARNED_THEN_RELAY_ENTRY, { initiallyDesired: true }).pipe(
      Effect.provide(dependencies),
    );
    const minutes = (count: number) =>
      Effect.forEach(Array.from({ length: count * 30 }), () => TestClock.adjust("2 seconds"));
    yield* TestClock.adjust("10 seconds");
    if (isDevice) yield* Queue.offer(network, "offline");
    yield* minutes(15);
    if (isDevice) yield* Queue.offer(network, "online");
    yield* minutes(6);

    const afterOutage = askedAt.filter((at) => at >= outageEndsAt);
    expect(afterOutage.length).toBeGreaterThan(10);
    expect(new Set(afterOutage.slice(1).map((at, index) => at - afterOutage[index]!))).toEqual(
      new Set([4_000]),
    );
  }),
);

it.effect("a direct route that stalls during setup is not blamed on T3 Connect", () =>
  Effect.gen(function* () {
    const synchronizing = yield* Deferred.make<void>();
    const dependencies = Layer.mergeAll(
      Layer.succeed(
        Connectivity.Connectivity,
        Connectivity.Connectivity.of({ status: Effect.succeed("online"), changes: Stream.never }),
      ),
      Layer.succeed(
        ConnectionWakeups.ConnectionWakeups,
        ConnectionWakeups.ConnectionWakeups.of({ changes: Stream.never }),
      ),
      Layer.succeed(
        ConnectionDriver.ConnectionDriver,
        ConnectionDriver.ConnectionDriver.of({
          connect: (_entry, reportProgress) =>
            Effect.gen(function* () {
              const prepared = {
                environmentId,
                label: "Host",
                httpBaseUrl: "https://old.example.test",
                socketUrl: "wss://old.example.test/ws",
                httpAuthorization: null,
                target: LEARNED,
              };
              yield* reportProgress({ stage: "preparing", target: LEARNED });
              yield* reportProgress({ stage: "opening", prepared });
              yield* reportProgress({
                stage: "synchronizing",
                prepared,
                session: {
                  client: {} as WsRpcProtocolClient,
                  initialConfig: Effect.never,
                  subscribeServerConfig: () => Stream.never,
                  ready: Effect.never,
                  probe: Effect.never,
                  socketOpened: Effect.void,
                  inboundFrames: Effect.succeed(0),
                  awaitingReply: Effect.succeed(false),
                  closed: Effect.never,
                },
              });
              yield* Deferred.succeed(synchronizing, undefined);
              return yield* Effect.never;
            }),
          preflight: () => Effect.succeed("silent"),
          checkHost: () => Effect.succeed("unchecked"),
        }),
      ),
    );

    const supervisor = yield* EnvironmentSupervisor.make(LEARNED_THEN_RELAY_ENTRY, {
      initiallyDesired: true,
    }).pipe(Effect.provide(dependencies));

    yield* Deferred.await(synchronizing);
    yield* TestClock.adjust("3 minutes");
    const failed = yield* SubscriptionRef.changes(supervisor.state).pipe(
      Stream.filter((state) => state.lastFailure !== null),
      Stream.runHead,
    );

    expect(Option.getOrThrow(failed).lastFailure?.message).toBe(
      "Host did not respond during connection setup.",
    );
  }),
);
