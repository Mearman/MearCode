import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import { RemoteEnvironmentAuthorization } from "../authorization/service.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import { RemoteEnvironmentAuthTimeoutError } from "../rpc/http.ts";
import * as RpcSession from "../rpc/session.ts";
import {
  BearerConnectionProfile,
  type ConnectionCatalogEntry,
  type ConnectionRoute,
} from "./catalog.ts";
import * as Connectivity from "./connectivity.ts";
import * as ConnectionDriver from "./driver.ts";
import {
  BearerConnectionTarget,
  ConnectionBlockedError,
  ConnectionTransientError,
  SshConnectionTarget,
  type ConnectionAttemptError,
} from "./model.ts";
import { mapRemoteEnvironmentError } from "./errors.ts";
import * as ConnectionResolver from "./resolver.ts";
import { connectionRouteId, entryWithRoutes } from "./routes.ts";
import * as ConnectionWakeups from "./wakeups.ts";

const environmentId = EnvironmentId.make("environment-1");
const MAX_DIALS = 3;

interface FakeRoute {
  readonly host: string;
  /** Milliseconds until its description arrives; never when absent. */
  readonly answersAfter?: number;
  /** Milliseconds from the start of a dial until its session is usable; never when absent. */
  readonly readyAfter?: number;
  /** Its socket opens and then fails each time, before the session is usable. */
  readonly dropsSocket?: boolean;
  /** Fails sign-in once the route has answered. */
  readonly refusal?: ConnectionAttemptError;
  /** Has no address to check, so it is dialled unasked. */
  readonly ssh?: boolean;
  /** Milliseconds during which its machine is still starting, and a proxy answers 502 for it. */
  readonly startsAt?: number;
  /** Milliseconds that preparing its connection takes. */
  readonly preparesFor?: number;
  /** Another machine that answers at a saved address. */
  readonly answersAs?: string;
}

const savedRoute = ({ host, ssh }: FakeRoute): ConnectionRoute => {
  if (ssh === true) {
    return {
      target: new SshConnectionTarget({ environmentId, label: "Host", connectionId: host }),
      profile: Option.none(),
    };
  }
  const target = new BearerConnectionTarget({ environmentId, label: "Host", connectionId: host });
  return {
    target,
    profile: Option.some(
      new BearerConnectionProfile({
        connectionId: host,
        environmentId,
        label: "Host",
        httpBaseUrl: `http://${host}:3773/`,
        wsBaseUrl: `ws://${host}:3773/`,
      }),
    ),
  };
};

const setup = Effect.fnUntraced(function* (fakes: ReadonlyArray<FakeRoute>) {
  const byHost = new Map(fakes.map((fake) => [fake.host, fake]));
  const fakeFor = (url: string) => byHost.get(new URL(url).hostname)!;
  const open = new Set<string>();
  const dialled: Array<string> = [];
  let mostOpen = 0;

  const http = HttpClient.make((request) =>
    Effect.gen(function* () {
      const { answersAfter, answersAs, startsAt = 0 } = fakeFor(request.url);
      if ((yield* Clock.currentTimeMillis) < startsAt) {
        return HttpClientResponse.fromWeb(request, new Response("", { status: 502 }));
      }
      if (answersAfter === undefined) return yield* Effect.never;
      yield* Effect.sleep(answersAfter);
      return HttpClientResponse.fromWeb(
        request,
        Response.json({
          environmentId: answersAs ?? environmentId,
          label: "Host",
          platform: { os: "linux", arch: "x64" },
          serverVersion: "0.0.0-test",
          capabilities: { repositoryIdentity: true },
        }),
      );
    }),
  );
  const driver = yield* ConnectionDriver.make.pipe(
    Effect.provideService(HttpClient.HttpClient, http),
    Effect.provideService(
      Connectivity.Connectivity,
      Connectivity.Connectivity.of({ status: Effect.succeed("online"), changes: Stream.never }),
    ),
    Effect.provideService(
      ConnectionWakeups.ConnectionWakeups,
      ConnectionWakeups.ConnectionWakeups.of({ changes: Stream.never }),
    ),
    Effect.provideService(RemoteEnvironmentAuthorization, {
      ...({} as RemoteEnvironmentAuthorization["Service"]),
      rememberCheckedDescriptor: () => Effect.void,
    }),
    Effect.provideService(ConnectionResolver.ConnectionResolver, {
      prepareForUpdate: () => Effect.die("not used"),
      prepare: Effect.fnUntraced(function* (entry: ConnectionCatalogEntry) {
        const host = connectionRouteId(entry.target);
        const fake = byHost.get(host)!;
        dialled.push(host);
        if (fake.answersAfter === undefined) {
          yield* Effect.sleep("10 seconds");
          return yield* new ConnectionTransientError({ reason: "timeout", detail: "silent" });
        }
        if (fake.preparesFor !== undefined) yield* Effect.sleep(fake.preparesFor);
        if (fake.refusal !== undefined) return yield* fake.refusal;
        return {
          environmentId,
          label: "Host",
          httpBaseUrl: `http://${host}:3773/`,
          socketUrl: `ws://${host}:3773/ws`,
          httpAuthorization: null,
          target: entry.target,
          descriptor: {} as never,
        };
      }),
    }),
    Effect.provideService(RpcSession.RpcSessionFactory, {
      connect: Effect.fnUntraced(function* (prepared) {
        const { host, readyAfter, dropsSocket } = fakeFor(prepared.httpBaseUrl);
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            open.add(host);
            mostOpen = Math.max(mostOpen, open.size);
          }),
          () => Effect.sync(() => open.delete(host)),
        );
        return {
          client: {} as WsRpcProtocolClient,
          initialConfig: Effect.never,
          subscribeServerConfig: () => Stream.never,
          socketOpened: Effect.void,
          ready:
            dropsSocket === true
              ? Effect.fail(
                  new ConnectionTransientError({ reason: "transport", detail: "dropped" }),
                )
              : readyAfter === undefined
                ? Effect.never
                : Effect.sleep(readyAfter),
          probe: Effect.never,
          inboundFrames: Effect.succeed(0),
          awaitingReply: Effect.succeed(false),
          closed: Effect.never,
        };
      }),
    }),
  );

  const entry = entryWithRoutes({ ...savedRoute(fakes[0]!), enabled: true }, fakes.map(savedRoute));
  const published: Array<string> = [];
  const failures = new Map<string, ConnectionAttemptError>();
  const attemptScope = yield* Scope.make();
  yield* Effect.addFinalizer(() => Scope.close(attemptScope, Exit.void));
  /** One attempt, given `durations` of simulated time: a response body is read between two. */
  const attempt = Effect.fnUntraced(function* (
    durations: ReadonlyArray<number>,
    options?: ConnectionDriver.ConnectionConnectOptions,
  ) {
    const fiber = yield* driver
      .connect(
        entry,
        (progress) =>
          Effect.sync(() => {
            if ("prepared" in progress)
              published.push(new URL(progress.prepared.httpBaseUrl).hostname);
          }),
        {
          ...options,
          onRouteFailure: ({ routeId, error }) =>
            Effect.sync(() => void failures.set(routeId, error)),
        },
      )
      .pipe(
        Scope.provide(attemptScope),
        Effect.result,
        Effect.forkScoped({ startImmediately: true }),
      );
    yield* Effect.forEach(durations, (duration) => TestClock.adjust(duration));
    const result = fiber.pollUnsafe();
    if (result === undefined) return "still trying" as const;
    const settled = yield* Fiber.join(fiber);
    return settled._tag === "Success"
      ? connectionRouteId(settled.success.prepared.target)
      : settled.failure;
  });
  return { attempt, attemptScope, dialled, failures, open, published, mostOpen: () => mostOpen };
});

const silentHosts = Array.from({ length: 12 }, (_, index) => ({ host: `192.168.${index}.10` }));

describe("ConnectionDriver", () => {
  it.effect("reaches a slow machine on its last route past many silent ones in one attempt", () =>
    Effect.gen(function* () {
      const live = { host: "192.168.99.10", answersAfter: 4_000, readyAfter: 4_000 };
      const { attempt, dialled } = yield* setup([...silentHosts, live]);
      expect(yield* attempt([4_000, 4_000])).toBe(live.host);
      // Only a route that answered is signed in to.
      expect(dialled).toEqual([live.host]);
    }),
  );

  it.effect("waits longer for a silent machine when it is given more patience", () =>
    Effect.gen(function* () {
      const live = { host: "192.168.99.10", answersAfter: 9_000, readyAfter: 0 };
      const { attempt } = yield* setup([...silentHosts, live]);
      expect(yield* attempt([6_000])).toMatchObject({ reason: "timeout" });
      expect(yield* attempt([9_000, 100, 100], { patience: 2 })).toBe(live.host);
    }),
  );

  it.effect("prefers an earlier route that answers in time over one that answers sooner", () =>
    Effect.gen(function* () {
      const tailnet = { host: "100.101.102.10", answersAfter: 300, readyAfter: 100 };
      const publicRoute = { host: "203.0.113.10", answersAfter: 10, readyAfter: 0 };
      const { attempt, dialled } = yield* setup([tailnet, publicRoute]);
      expect(yield* attempt([1_000])).toBe(tailnet.host);
      expect(dialled).toEqual([tailnet.host]);
    }),
  );

  it.effect("gets past routes that answer and never connect, a few sockets at a time", () =>
    Effect.gen(function* () {
      const stuck = silentHosts.slice(0, MAX_DIALS - 1).map((route) => ({
        ...route,
        answersAfter: 0,
      }));
      const live = { host: "192.168.99.10", answersAfter: 0, readyAfter: 100 };
      const never = { host: "192.168.100.10", answersAfter: 0 };
      const { attempt, attemptScope, open, mostOpen, published } = yield* setup([
        ...stuck,
        live,
        never,
      ]);
      expect(yield* attempt([10_000])).toBe(live.host);
      expect(mostOpen()).toBe(MAX_DIALS);
      expect([...open]).toEqual([live.host]);
      // Clients read what is published, so a second dial never takes the first one's place.
      expect(new Set(published)).toEqual(new Set([stuck[0]!.host]));
      yield* Scope.close(attemptScope, Exit.void);
      expect([...open]).toEqual([]);
    }),
  );

  it.effect("opens no more sockets than the limit while further routes wait their turn", () =>
    Effect.gen(function* () {
      const stuck = silentHosts.slice(0, 2 * MAX_DIALS).map((route) => ({
        ...route,
        answersAfter: 0,
      }));
      const { attempt, open, mostOpen } = yield* setup(stuck);
      expect(yield* attempt(stuck.map(() => 2_500))).toBe("still trying");
      expect([open.size, mostOpen()]).toEqual([MAX_DIALS, MAX_DIALS]);
    }),
  );

  it.effect("prepares SSH alone, and then dials the next route beside it", () =>
    Effect.gen(function* () {
      const ssh = { host: "devbox", ssh: true, answersAfter: 0, preparesFor: 6_000 };
      const lan = { host: "192.168.1.10", answersAfter: 0, readyAfter: 100 };
      const { attempt, dialled } = yield* setup([ssh, lan]);
      expect(yield* attempt([5_900])).toBe("still trying");
      expect(dialled).toEqual([ssh.host]);
      yield* TestClock.adjust(100);
      expect(dialled).toEqual([ssh.host, lan.host]);
    }),
  );

  it.effect("does not prepare SSH beside another dial", () =>
    Effect.gen(function* () {
      const lan = { host: "192.168.1.10", answersAfter: 0 };
      const ssh = { host: "devbox", ssh: true, answersAfter: 0 };
      const { attempt, dialled } = yield* setup([lan, ssh]);
      expect(yield* attempt([2_500, 2_500, 2_500])).toBe("still trying");
      expect(dialled).toEqual([lan.host]);
    }),
  );

  it.effect("closes a second route that connects at the same moment", () =>
    Effect.gen(function* () {
      const first = { host: "192.168.1.10", answersAfter: 0, readyAfter: 5_000 };
      const second = { host: "192.168.2.10", answersAfter: 0, readyAfter: 2_500 };
      const { attempt, open, mostOpen } = yield* setup([first, second]);
      const connected = yield* attempt([6_000]);
      expect(mostOpen()).toBe(2);
      expect([...open]).toEqual([connected]);
    }),
  );

  it.effect("still connects over a slow route after another one was refused", () =>
    Effect.gen(function* () {
      const refusal = new ConnectionBlockedError({
        reason: "authentication",
        detail: "refused",
        hop: "server",
      });
      const live = { host: "192.168.2.10", answersAfter: 4_000, readyAfter: 100 };
      const { attempt } = yield* setup([{ host: "192.168.1.10", answersAfter: 0, refusal }, live]);
      expect(yield* attempt([4_000, 200])).toBe(live.host);
    }),
  );

  it.effect(
    "lets a silent route end the attempt after a refusal while more patience is to come",
    () =>
      Effect.gen(function* () {
        const refusal = new ConnectionBlockedError({
          reason: "authentication",
          detail: "refused",
          hop: "server",
        });
        const { attempt } = yield* setup([
          { host: "192.168.1.10", answersAfter: 0, refusal },
          { host: "192.168.2.10" },
        ]);
        expect(yield* attempt([6_000], { morePatienceLeft: true })).toMatchObject({
          reason: "timeout",
        });
      }),
  );

  it.effect("asks a route that failed again while another one is still silent", () =>
    Effect.gen(function* () {
      const starting = { host: "192.168.2.10", answersAfter: 0, startsAt: 6_000, readyAfter: 0 };
      const { attempt } = yield* setup([{ host: "192.168.1.10" }, starting]);
      expect(yield* attempt([2_500, 5_000, 100], { patience: 2 })).toBe(starting.host);
    }),
  );

  it.effect("asks for approval every 4s beside a slow route", () =>
    Effect.gen(function* () {
      const refusal = new ConnectionTransientError({
        reason: "approval-pending",
        detail: "waiting",
        hop: "server",
        traceId: "trace-approval",
      });
      const waiting = { host: "192.168.1.10", answersAfter: 0, refusal };
      const slow = { host: "192.168.2.10", answersAfter: 9_000, readyAfter: 0 };
      const { attempt, dialled } = yield* setup([waiting, slow]);
      expect(yield* attempt([4_000, 4_000, 1_000, 100], { patience: 2 })).toBe(slow.host);
      expect(dialled).toEqual([waiting.host, waiting.host, waiting.host, slow.host]);
    }),
  );

  it.effect("asks for approval ever less often once its fast phase is over", () =>
    Effect.gen(function* () {
      const refusal = new ConnectionTransientError({
        reason: "approval-pending",
        detail: "waiting",
        hop: "server",
        traceId: "trace-approval",
      });
      const waiting = { host: "192.168.1.10", answersAfter: 0, refusal };
      const { attempt, dialled } = yield* setup([waiting, { host: "192.168.2.10" }]);
      const steps = Array.from({ length: 39 }, () => 500);
      yield* attempt(steps, { patience: 4, approvalFastUntil: 0n });
      expect(dialled).toHaveLength(4);
    }),
  );

  it.effect("counts a route that opens its socket again once", () =>
    Effect.gen(function* () {
      let opening = 0;
      const dropping = { host: "192.168.1.10", answersAfter: 0, dropsSocket: true };
      const { attempt, dialled } = yield* setup([dropping, { host: "192.168.2.10" }]);
      const onSynchronizing = Effect.sync(() => void (opening += 1));
      yield* attempt([2_500, 100, 5_000, 100], { patience: 2, onSynchronizing });
      expect(dialled).toEqual([dropping.host, dropping.host, dropping.host]);
      expect(opening).toBe(1);
    }),
  );

  it.effect("waits for a slow route after a dial that nothing answered", () =>
    Effect.gen(function* () {
      const refusal = mapRemoteEnvironmentError(
        new RemoteEnvironmentAuthTimeoutError({ requestUrl: "http://127.0.0.1", timeoutMs: 1 }),
        "ssh",
      );
      const live = { host: "192.168.2.10", answersAfter: 4_000, readyAfter: 100 };
      const { attempt } = yield* setup([
        { host: "devbox", ssh: true, answersAfter: 0, refusal },
        live,
      ]);
      expect(yield* attempt([4_000, 200])).toBe(live.host);
    }),
  );

  it.effect("says so for each route that opens a socket, not only the published one", () =>
    Effect.gen(function* () {
      let opening = 0;
      const { attempt } = yield* setup([
        { host: "192.168.1.10", answersAfter: 0 },
        { host: "192.168.2.10", answersAfter: 0 },
      ]);
      const onSynchronizing = Effect.sync(() => void (opening += 1));
      expect(yield* attempt([2_600], { onSynchronizing })).toBe("still trying");
      expect(opening).toBe(2);
    }),
  );

  it.effect("goes on retrying when another machine answers at one of the addresses", () =>
    Effect.gen(function* () {
      const { attempt, dialled } = yield* setup([
        { host: "192.168.1.10", answersAfter: 0, answersAs: "environment-2" },
        { host: "100.101.102.10" },
      ]);
      expect(yield* attempt([6_000])).toMatchObject({ _tag: "ConnectionTransientError" });
      expect(dialled).toEqual([]);
    }),
  );

  it.effect.each([
    ["the refusing route first", false],
    ["the silent route first", true],
  ] as const)("ends in the host's refusal beside a silent route, %s", ([, silentFirst]) =>
    Effect.gen(function* () {
      const refusal = new ConnectionBlockedError({
        reason: "authentication",
        detail: "refused",
        hop: "server",
      });
      const refusing = { host: "192.168.1.10", answersAfter: 0, refusal };
      const silent = { host: "192.168.2.10" };
      const { attempt, failures } = yield* setup(
        silentFirst ? [silent, refusing] : [refusing, silent],
      );
      expect(yield* attempt([6_000])).toBe(refusal);
      expect(failures.get(silent.host)?.reason).toBe("timeout");
    }),
  );
});
