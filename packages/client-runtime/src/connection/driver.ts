import { msg } from "gt-i18n";
import { translatableDetail } from "../errors/translatable.ts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";

import type { ConnectionCatalogEntry, ConnectionRoute } from "./catalog.ts";
import type {
  ConnectionAttemptError,
  ConnectionAttemptStage,
  ConnectionTarget,
  PreparedConnection,
} from "./model.ts";
import { ConnectionTransientError } from "./model.ts";
import {
  environmentMismatchError,
  isHostCredentialRefusal,
  isHostReply,
  mapRemoteEnvironmentError,
} from "./errors.ts";
import * as ConnectionResolver from "./resolver.ts";
import {
  type ConnectionRouteKind,
  connectionRouteId,
  connectionRouteKind,
  connectionRoutes,
  routeEntry,
  routeHttpBaseUrl,
  routeKeepsItsHost,
  isUnusableRoute,
  usableRoutes,
} from "./routes.ts";
import { issueRemoteWebSocketTicket } from "../authorization/remote.ts";
import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import { RequestPatience } from "../rpc/http.ts";
import * as RpcSession from "../rpc/session.ts";
import * as Connectivity from "./connectivity.ts";
import * as ConnectionWakeups from "./wakeups.ts";
import { fetchRemoteEnvironmentDescriptor } from "../environment/descriptor.ts";

export type ConnectionDriverProgress =
  | {
      readonly stage: "preparing";
      readonly target?: ConnectionTarget;
    }
  | {
      readonly stage: Exclude<ConnectionAttemptStage, "preparing">;
      readonly prepared: PreparedConnection;
      readonly session?: RpcSession.RpcSession;
    };

export interface RouteConnection {
  readonly prepared: PreparedConnection;
  readonly session: RpcSession.RpcSession;
}

export interface EnvironmentConnectionLease extends RouteConnection {
  /** Saved routes whose host refused this device's credential before another route connected. */
  readonly refusedRouteIds: ReadonlyArray<string>;
}

export type RouteCheck = "answered" | "silent" | "unchecked";
/**
 * "unprepared" means the route answered its check but could not be prepared;
 * "refused" means its host refused this device's credential.
 */
export type RoutePreflight = "ready" | "refused" | "unprepared" | "silent" | "unchecked";

export type RouteOrder = "responsive" | "saved";

/**
 * "saved" waits for each route's check in saved order instead of giving direct
 * routes a shared head start, trading slower relay fallback for saved priority.
 */
export const ConnectionRouteOrder = Context.Reference<RouteOrder>(
  "@t3tools/client-runtime/connection/driver/ConnectionRouteOrder",
  { defaultValue: () => "responsive" },
);

/**
 * How long a route that stays silent is taken for a dead one while another can be used: checks
 * beside a live session end after it, and the next route is dialled beside one that takes longer.
 */
const ROUTE_CHECK_LIMIT_MS = 2_500;
// While no route has answered, the machine may only be slow, so its routes get this long. It is
// multiplied by the attempt's patience, which grows while attempts end in silence.
const SILENT_MACHINE_LIMIT_MS = 5_000;
/** The most routes signed in to, and so sockets open, at once in one attempt. */
const MAX_DIALS = 3;
// Preferred direct routes share one head start, so a relay connection does not
// wait the full probe timeout for a LAN the device has already left. A route
// that misses it connects over relay, then upgrades beside the live session.
const ROUTE_CHECK_HEAD_START_MS = 500;
// A reachable LAN answers about as soon as a farther route does, so once a
// farther direct route has answered, a LAN still silent gets only this long,
// even the one used last: a better-route check moves back to it if it answers.
const NEARBY_ROUTE_GRACE_MS = 100;
// A route that failed is asked again while another is still silent, since an attempt can last much
// longer than a restart. The wait doubles each time, as every try can cost T3 Connect a request.
const ASK_AGAIN_AFTER_MS = 2_500;
/** Someone is approving this device on the host, so it asks at a steady pace and does not back off. */
export const APPROVAL_PENDING_RETRY_DELAY_MS = 4_000;

const TICKET_ADDRESS_TTL_NANOS = Duration.toNanosUnsafe("1 hour");
// How long a socket with headers has to open, and then to become ready, before a socket with a
// ticket opens beside it. This is the most that a host which cannot handle one adds to a connect.
const HEADER_SOCKET_PATIENCE = "1 second";

export interface ConnectionConnectOptions {
  /** Routes dialled only while no other route has answered. */
  readonly cooledDownRouteIds?: ReadonlySet<string>;
  /** SSH routes whose preparation used up the last setup go last, even after cooled-down routes. */
  readonly stalledSshRouteIds?: ReadonlySet<string>;
  /** Multiplies how long a silent machine and each request to it are waited for. */
  readonly patience?: number;
  /** The next attempt waits longer, so a refusal does not end the retries while a route is silent. */
  readonly morePatienceLeft?: boolean;
  /** Remembered route that keeps its own head start ahead of same-kind peers. */
  readonly prioritizedRouteId?: string;
  /** Dials this route alone; the others stay in the entry for a credential it borrows. */
  readonly onlyRouteId?: string;
  /**
   * Monotonic time in nanoseconds until which approval is asked for at a steady pace, and after it
   * ever less often. Without one the pace stays steady.
   */
  readonly approvalFastUntil?: bigint;
  /**
   * Runs once for each route whose socket starts to synchronize, also one whose progress is not
   * reported.
   */
  readonly onSynchronizing?: Effect.Effect<void>;
  /** Hears each route that failed, whether or not another one then connects. */
  readonly onRouteFailure?: RouteFailureListener;
}

export type RouteFailureListener = (failure: {
  readonly routeId: string;
  readonly error: ConnectionAttemptError;
  /** The host answered this route's check before the route failed. */
  readonly answered: boolean;
}) => Effect.Effect<void>;

export class ConnectionDriver extends Context.Service<
  ConnectionDriver,
  {
    readonly connect: (
      entry: ConnectionCatalogEntry,
      reportProgress: (progress: ConnectionDriverProgress) => Effect.Effect<void>,
      options?: ConnectionConnectOptions,
    ) => Effect.Effect<EnvironmentConnectionLease, ConnectionAttemptError, Scope.Scope>;
    readonly preflight: (
      entry: ConnectionCatalogEntry,
      route: ConnectionRoute,
      onFailure?: RouteFailureListener,
    ) => Effect.Effect<RoutePreflight>;
    /** Asks the host behind a live session to answer a fresh request on the session's own origin. */
    readonly checkHost: (prepared: PreparedConnection) => Effect.Effect<RouteCheck>;
  }
>()("@t3tools/client-runtime/connection/driver/ConnectionDriver") {}

const silentRouteError = (entry: ConnectionCatalogEntry) =>
  new ConnectionTransientError({
    reason: "endpoint-unavailable",
    ...translatableDetail(msg`${{ host: entry.target.label }} did not answer at this address.`),
  });

type RouteState = "checking" | "ready" | "dialling" | "failed";

interface Candidate {
  readonly route: ConnectionRoute;
  readonly routeId: string;
  readonly kind: ConnectionRouteKind;
  /** Neighbours of one kind share a group: the first of them to answer is dialled first. */
  readonly group: number;
  /** Dialled only while no route with a lower rank has answered: 1 is cooled down, 2 stalled. */
  readonly rank: 0 | 1 | 2;
  state: RouteState;
  answered: boolean;
  /** Its latest failure, kept while it is asked again. */
  failure?: { readonly error: ConnectionAttemptError; readonly duringCheck: boolean };
  timesFailed: number;
  hasSynchronized: boolean;
  askAgainAt?: number | undefined;
}

interface Dial {
  readonly candidate: Candidate;
  readonly scope: Scope.Closeable;
  progress?: ConnectionDriverProgress;
  published?: ConnectionDriverProgress;
}

type RouteEvent =
  | {
      readonly _tag: "Checked";
      readonly candidate: Candidate;
      readonly exit: Exit.Exit<void, ConnectionAttemptError>;
    }
  | {
      readonly _tag: "Dialled";
      readonly dial: Dial;
      readonly exit: Exit.Exit<RouteConnection, ConnectionAttemptError>;
    }
  | { readonly _tag: "Prepared" };

function routeCandidates(
  routes: ReadonlyArray<ConnectionRoute>,
  routeOrder: RouteOrder,
  options: ConnectionConnectOptions,
): ReadonlyArray<Candidate> {
  const rankOf = (route: ConnectionRoute): Candidate["rank"] => {
    const id = connectionRouteId(route.target);
    if (options.stalledSshRouteIds?.has(id) === true) return 2;
    return options.cooledDownRouteIds?.has(id) === true ? 1 : 0;
  };
  const ordered = [...routes].sort((left, right) => rankOf(left) - rankOf(right));
  const candidates: Array<Candidate> = [];
  for (const route of ordered) {
    const previous = candidates.at(-1);
    const kind = connectionRouteKind(route);
    const rank = rankOf(route);
    const sharesGroup =
      routeOrder === "responsive" &&
      previous?.kind === kind &&
      previous.rank === rank &&
      previous.routeId !== options.prioritizedRouteId;
    candidates.push({
      route,
      routeId: connectionRouteId(route.target),
      kind,
      group: previous === undefined ? 0 : previous.group + (sharesGroup ? 0 : 1),
      rank,
      // A lone route has nothing to be ranked against, and only an address can be checked.
      state: routes.length === 1 || routeHttpBaseUrl(route) === null ? "ready" : "checking",
      answered: false,
      timesFailed: 0,
      hasSynchronized: false,
    });
  }
  return candidates;
}

const isNearby = ({ kind }: Candidate) => kind === "loopback" || kind === "lan";

// A T3 Connect refusal cannot explain why a direct route failed.
const isHostRefusal = (error: ConnectionAttemptError) =>
  error._tag === "ConnectionBlockedError" && error.hop !== "relay" && error.hop !== "tunnel";

/** Nothing answered in time, which a busy machine cannot be told apart from. */
export const isSilence = (error: ConnectionAttemptError) =>
  error.reason === "timeout" || error.reason === "endpoint-unavailable";

/** What an attempt with no connection ends in, whichever order the routes failed in. */
function attemptFailure(
  entry: ConnectionCatalogEntry,
  candidates: ReadonlyArray<Candidate>,
  morePatienceLeft: boolean,
): ConnectionAttemptError {
  const failures = candidates.flatMap(({ failure }) => (failure === undefined ? [] : [failure]));
  const isRetryable = (error: ConnectionAttemptError) => error._tag === "ConnectionTransientError";
  return (
    failures.find(({ error, duringCheck }) => isRetryable(error) && !duringCheck)?.error ??
    (morePatienceLeft ? failures.find(({ error }) => isSilence(error))?.error : undefined) ??
    // A route that never answered cannot explain why a host that answered refused. Another machine
    // at a saved address says nothing about this one, which may still be reached.
    failures.find(({ error, duringCheck }) => isHostRefusal(error) && !duringCheck)?.error ??
    failures.find(({ error }) => isRetryable(error))?.error ??
    failures.find(({ error }) => isHostRefusal(error))?.error ??
    failures[0]?.error ??
    new ConnectionTransientError({
      reason: "endpoint-unavailable",
      ...translatableDetail(
        msg`${{ host: entry.target.label }} did not answer on any saved route.`,
      ),
    })
  );
}

/**
 * Asks every route for its public description at once, which sends no credential, and dials those
 * that answer in the order of preference. A route's silence only costs it its place in that order.
 */
const connectOverRoutes = Effect.fn("ConnectionDriver.connectOverRoutes")(function* <R>(
  entry: ConnectionCatalogEntry,
  readRoute: (route: ConnectionRoute) => Effect.Effect<void, ConnectionAttemptError>,
  connectRoute: (
    route: ConnectionRoute,
    reportProgress: (progress: ConnectionDriverProgress) => Effect.Effect<void>,
  ) => Effect.Effect<RouteConnection, ConnectionAttemptError, R | Scope.Scope>,
  reportProgress: (progress: ConnectionDriverProgress) => Effect.Effect<void>,
  routeOrder: RouteOrder,
  options: ConnectionConnectOptions,
) {
  const candidates = routeCandidates(
    usableRoutes(entry).filter(
      (route) =>
        options.onlyRouteId === undefined ||
        connectionRouteId(route.target) === options.onlyRouteId,
    ),
    routeOrder,
    options,
  );
  // A route given up in the first attempt may have been a slow one, so a more patient attempt gives
  // each its whole limit.
  const answerWindowMs =
    (options.patience ?? 1) === 1 ? ROUTE_CHECK_LIMIT_MS : Number.POSITIVE_INFINITY;
  const attemptScope = yield* Scope.Scope;
  // Holds the checks and dials under way. The winner's own scope outlives it.
  const workScope = yield* Scope.fork(attemptScope);
  const events = yield* Queue.unbounded<RouteEvent>();
  const dials: Array<Dial> = [];
  const startedAt = yield* Clock.monotonicTimeNanos;
  const elapsedMs = Clock.monotonicTimeNanos.pipe(
    Effect.map((now) => Number((now - startedAt) / 1_000_000n)),
  );
  let nextDialAt = 0;
  // When a farther direct route first answered, and when the host first did on any route.
  let fartherAnsweredAt = Number.POSITIVE_INFINITY;
  let hostAnsweredAt = Number.POSITIVE_INFINITY;
  let refused = false;

  // Clients show and use what is published, so only the oldest dial publishes. When it fails, the
  // next one takes over with what it last reported.
  let settled = false;
  const publishing = yield* Semaphore.make(1);
  const publish = (dial: Dial | undefined) =>
    publishing.withPermits(1)(
      Effect.suspend(() => {
        if (settled || dial === undefined || dial !== dials[0]) return Effect.void;
        if (dial.progress === undefined || dial.progress === dial.published) return Effect.void;
        dial.published = dial.progress;
        return reportProgress(dial.progress);
      }),
    );

  const reportFailure = ({ routeId, answered }: Candidate, error: ConnectionAttemptError) =>
    options.onRouteFailure?.({ routeId, error, answered }) ?? Effect.void;
  const fail = Effect.fnUntraced(function* (
    candidate: Candidate,
    error: ConnectionAttemptError,
    duringCheck: boolean,
  ) {
    candidate.state = "failed";
    candidate.failure = { error, duringCheck };
    // Not after a timeout, which used up the attempt's patience, nor over SSH, which can ask for a
    // password. A refusal stays one.
    const mayChange =
      error._tag === "ConnectionTransientError" &&
      error.reason !== "timeout" &&
      candidate.kind !== "ssh";
    const backedOff = ASK_AGAIN_AFTER_MS * 2 ** candidate.timesFailed;
    const isSteady =
      options.approvalFastUntil === undefined ||
      (yield* Clock.monotonicTimeNanos) < options.approvalFastUntil;
    const wait =
      error.reason === "approval-pending"
        ? Math.max(APPROVAL_PENDING_RETRY_DELAY_MS, isSteady ? 0 : backedOff)
        : backedOff;
    candidate.askAgainAt = mayChange ? (yield* elapsedMs) + wait : undefined;
    candidate.timesFailed += 1;
    yield* reportFailure(candidate, error);
  });
  const check = (candidate: Candidate) => {
    candidate.state = "checking";
    return readRoute(candidate.route).pipe(
      Effect.exit,
      Effect.flatMap((exit) => Queue.offer(events, { _tag: "Checked", candidate, exit })),
      Effect.forkIn(workScope, { startImmediately: true }),
    );
  };

  const dial = Effect.fnUntraced(function* (candidate: Candidate) {
    candidate.state = "dialling";
    // Its own scope closes a half-open session as soon as the route fails.
    const scope = yield* Scope.fork(attemptScope);
    const started: Dial = { candidate, scope };
    dials.push(started);
    yield* connectRoute(candidate.route, (progress) =>
      Effect.suspend(() => {
        started.progress = progress;
        const nudge =
          candidate.kind === "ssh" ? Queue.offer(events, { _tag: "Prepared" }) : Effect.void;
        const isFirstTime = progress.stage === "synchronizing" && !candidate.hasSynchronized;
        if (isFirstTime) candidate.hasSynchronized = true;
        const synchronizing = isFirstTime ? (options.onSynchronizing ?? Effect.void) : Effect.void;
        return nudge.pipe(Effect.andThen(synchronizing), Effect.andThen(publish(started)));
      }),
    ).pipe(
      Scope.provide(scope),
      Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
      Effect.exit,
      Effect.flatMap((exit) => Queue.offer(events, { _tag: "Dialled", dial: started, exit })),
      Effect.forkIn(workScope, { startImmediately: true }),
    );
  });

  const headStartEndsAt = (candidate: Candidate) => {
    if (routeOrder === "saved") return ROUTE_CHECK_LIMIT_MS;
    return isNearby(candidate)
      ? Math.min(ROUTE_CHECK_HEAD_START_MS, fartherAnsweredAt + NEARBY_ROUTE_GRACE_MS)
      : ROUTE_CHECK_HEAD_START_MS;
  };
  const mayDial = (candidate: Candidate, index: number, now: number) => {
    if (candidate.state !== "ready") return false;
    // Preparing SSH can ask for a password or install a server, so nothing runs beside it.
    if (candidate.kind === "ssh" && dials.length > 0) return false;
    if (
      candidate.rank > 0 &&
      candidates.some(
        (other) =>
          other.rank < candidate.rank &&
          (other.state === "ready" ||
            other.state === "dialling" ||
            (other.state === "checking" && now < ROUTE_CHECK_LIMIT_MS)),
      )
    ) {
      return false;
    }
    return !candidates
      .slice(0, index)
      .some(
        (preferred) =>
          preferred.state === "checking" &&
          preferred.group !== candidate.group &&
          now < headStartEndsAt(preferred),
      );
  };
  const preparesSsh = () =>
    dials.some(
      ({ candidate, progress }) =>
        candidate.kind === "ssh" && (progress === undefined || progress.stage === "preparing"),
    );

  const run = Effect.gen(function* () {
    for (const candidate of candidates) {
      if (candidate.state === "checking") yield* check(candidate);
    }
    while (true) {
      const now = yield* elapsedMs;
      // Every route leads to one machine. Once it has answered on one, a route that stays silent
      // for longer than that is most likely dead, and not waiting on a busy machine.
      if (!refused && now >= hostAnsweredAt + answerWindowMs) {
        for (const candidate of candidates) {
          if (candidate.state !== "checking" || candidate.failure !== undefined) continue;
          yield* fail(candidate, silentRouteError(entry), true);
          candidate.askAgainAt = undefined;
        }
      }
      // A route asked again never holds the attempt open by itself, unless it is being dialled.
      const isUndecided = candidates.some(({ failure }) => failure === undefined);
      if (isUndecided) {
        for (const candidate of candidates) {
          if (candidate.state !== "failed" || (candidate.askAgainAt ?? Infinity) > now) continue;
          if (routeHttpBaseUrl(candidate.route) === null) candidate.state = "ready";
          else yield* check(candidate);
        }
      }
      while (dials.length === 0 || (dials.length < MAX_DIALS && now >= nextDialAt)) {
        const next = preparesSsh()
          ? undefined
          : candidates.find((candidate, index) => mayDial(candidate, index, now));
        if (next === undefined) break;
        nextDialAt = now + ROUTE_CHECK_LIMIT_MS;
        yield* dial(next);
      }
      if (
        !isUndecided &&
        candidates.every(({ state }) => state === "failed" || state === "checking")
      ) {
        return yield* attemptFailure(entry, candidates, options.morePatienceLeft === true);
      }

      const nextDeadline = Math.min(
        ...[
          ROUTE_CHECK_HEAD_START_MS,
          ROUTE_CHECK_LIMIT_MS,
          nextDialAt,
          fartherAnsweredAt + NEARBY_ROUTE_GRACE_MS,
          hostAnsweredAt + answerWindowMs,
          ...candidates.map(({ state, askAgainAt }) =>
            isUndecided && state === "failed" ? (askAgainAt ?? Infinity) : Infinity,
          ),
        ].filter((deadline) => deadline > now),
      );
      const taken = Queue.takeAll(events);
      const received = Number.isFinite(nextDeadline)
        ? Option.getOrElse(
            yield* taken.pipe(Effect.timeoutOption(nextDeadline - now)),
            (): ReadonlyArray<RouteEvent> => [],
          )
        : yield* taken;
      const at = yield* elapsedMs;
      let winner: { readonly dial: Dial; readonly connection: RouteConnection } | undefined;
      for (const event of received) {
        if (event._tag === "Prepared") continue;
        if (event._tag === "Checked") {
          const { candidate, exit } = event;
          if (candidate.state !== "checking") continue;
          if (Exit.isSuccess(exit)) {
            candidate.answered = true;
            candidate.state = "ready";
            hostAnsweredAt = Math.min(hostAnsweredAt, at);
            if (!isNearby(candidate)) fartherAnsweredAt = Math.min(fartherAnsweredAt, at);
            continue;
          }
          const error = exit.cause.reasons.find(Cause.isFailReason)?.error;
          if (error === undefined) return yield* Effect.failCause(exit.cause);
          yield* fail(candidate, error, true);
          continue;
        }
        const { dial: ended, exit } = event;
        if (Exit.isSuccess(exit)) {
          winner ??= { dial: ended, connection: exit.value };
          continue;
        }
        const error = exit.cause.reasons.find(Cause.isFailReason)?.error;
        if (error === undefined) return yield* Effect.failCause(exit.cause);
        // A refusal ends the retries, so the routes still silent get their full time first.
        if (isHostRefusal(error)) refused = true;
        if (isHostReply(error)) hostAnsweredAt = Math.min(hostAnsweredAt, at);
        dials.splice(dials.indexOf(ended), 1);
        nextDialAt = at;
        yield* fail(ended.candidate, error, false);
        // An incompatible server is the same server on every route.
        if (error.reason === "unsupported") return yield* error;
        yield* publish(dials[0]);
      }
      if (winner === undefined) continue;
      if (at >= ROUTE_CHECK_LIMIT_MS) {
        for (const candidate of candidates) {
          if (candidate.state === "checking" && candidate.failure === undefined) {
            yield* reportFailure(candidate, silentRouteError(entry));
          }
        }
      }
      dials.splice(dials.indexOf(winner.dial), 1);
      return {
        ...winner.connection,
        refusedRouteIds: candidates.flatMap(({ routeId, failure }) =>
          failure !== undefined && isHostCredentialRefusal(failure.error) ? [routeId] : [],
        ),
      } satisfies EnvironmentConnectionLease;
    }
  });

  const closeRemaining = Effect.suspend(() => {
    settled = true;
    return Scope.close(workScope, Exit.void).pipe(
      Effect.andThen(
        Effect.forEach(dials, ({ scope }) => Scope.close(scope, Exit.void), {
          concurrency: "unbounded",
          discard: true,
        }),
      ),
    );
  });
  // A socket closed during its handshake can take a second, which neither a connection nor a caller
  // that gave up waits for. The attempt's scope does.
  return yield* run.pipe(
    Effect.ensuring(
      closeRemaining.pipe(
        Effect.forkIn(attemptScope, { startImmediately: true, uninterruptible: true }),
      ),
    ),
  );
});

const preflightRoute = (
  check: Effect.Effect<RouteCheck>,
  prepare: Effect.Effect<unknown, ConnectionAttemptError>,
  report: (error: ConnectionAttemptError, answered: boolean) => Effect.Effect<void>,
  silence: () => ConnectionAttemptError,
): Effect.Effect<RoutePreflight> =>
  check.pipe(
    Effect.tap((check) => (check === "silent" ? report(silence(), false) : Effect.void)),
    Effect.filterOrElse(
      (check): check is Exclude<RouteCheck, "answered"> => check !== "answered",
      () =>
        prepare.pipe(
          Effect.as<RoutePreflight>("ready"),
          Effect.catch((error) =>
            report(error, true).pipe(
              Effect.as<RoutePreflight>(isHostCredentialRefusal(error) ? "refused" : "unprepared"),
            ),
          ),
        ),
    ),
  );

/** @public */
export const make = Effect.gen(function* () {
  const resolver = yield* ConnectionResolver.ConnectionResolver;
  const sessions = yield* RpcSession.RpcSessionFactory;
  const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
  const routeOrder = yield* ConnectionRouteOrder;
  const httpClient = yield* HttpClient.HttpClient;
  const connectivity = yield* Connectivity.Connectivity;
  const { appState, changes: wakeups } = yield* ConnectionWakeups.ConnectionWakeups;

  // One subscription for as long as the driver lives: a new one first has to learn which network
  // the device is on, and misses a change until then.
  let networkChange = yield* Deferred.make<void>();
  const leaveNetwork = () => {
    const changed = networkChange;
    networkChange = Deferred.makeUnsafe();
    return Deferred.succeed(changed, undefined);
  };
  yield* wakeups.pipe(
    Stream.filter((wakeup) => wakeup === "network-changed"),
    Stream.runForEach(leaveNetwork),
    Effect.forkScoped,
  );
  // Some connects go on while the device is offline, and it can come back on another network.
  yield* connectivity.changes.pipe(
    Stream.filter((status) => status === "offline"),
    Stream.runForEach(leaveNetwork),
    Effect.forkScoped,
  );

  const appClosed =
    appState === undefined
      ? Effect.never
      : Effect.callback<void>((resume) => {
          const check = (current: string | null | undefined) => {
            if (current !== "background") return;
            stop();
            resume(Effect.void);
          };
          const stop = appState.onChange(check);
          check(appState.current());
          return Effect.sync(stop);
        });

  // The descriptor is public, so this sends no credential to whatever
  // answers at a saved LAN address on a different network.
  const checkDescriptor = (
    httpBaseUrl: string,
    environmentId: string,
    keepsItsHost: boolean,
    /** Hears what on this device stopped the check, which its silence alone does not say. */
    onBlocked?: (error: ConnectionAttemptError) => void,
  ) =>
    fetchRemoteEnvironmentDescriptor({
      httpBaseUrl,
      timeoutMs: ROUTE_CHECK_LIMIT_MS,
      // Probe timeout is 2.5s while hedging waits 2s; a second request would only run for 500ms.
      hedge: false,
    }).pipe(
      Effect.tapError((error) =>
        Effect.sync(() => {
          if (error._tag === "RemoteEnvironmentAuthFetchError" && error.block !== undefined) {
            onBlocked?.(mapRemoteEnvironmentError(error));
          }
        }),
      ),
      Effect.option,
      // The connect this check leads to skips its own read. Every answer, even a
      // failure, replaces what an older check remembered.
      Effect.tap((descriptor) =>
        remote.rememberCheckedDescriptor(httpBaseUrl, descriptor, keepsItsHost),
      ),
      Effect.map((descriptor): RouteCheck =>
        Option.exists(descriptor, (value) => value.environmentId === environmentId)
          ? "answered"
          : "silent",
      ),
      // A cached descriptor would answer for a host that cannot be reached.
      Effect.provideService(FetchHttpClient.RequestInit, { cache: "no-store" }),
      Effect.provideService(HttpClient.HttpClient, httpClient),
    );

  /** Waits for a route's host to describe itself, and fails with why it did not. */
  const readRoute = (
    entry: ConnectionCatalogEntry,
    route: ConnectionRoute,
  ): Effect.Effect<void, ConnectionAttemptError> => {
    const httpBaseUrl = routeHttpBaseUrl(route);
    if (httpBaseUrl === null) return Effect.void;
    return fetchRemoteEnvironmentDescriptor({
      httpBaseUrl,
      timeoutMs: SILENT_MACHINE_LIMIT_MS,
      // Hedged, unlike a check: nothing dials a silent route, so this read is its only try, and
      // Tailscale can lose the first connection after a wake.
    }).pipe(
      Effect.tapError(() =>
        remote.rememberCheckedDescriptor(httpBaseUrl, Option.none(), routeKeepsItsHost(route)),
      ),
      Effect.mapError((error) =>
        error._tag === "RemoteEnvironmentAuthTimeoutError"
          ? // The reason for a wait that ran out: a retry follows soon if the device woke during it.
            new ConnectionTransientError({ ...silentRouteError(entry), reason: "timeout" })
          : mapRemoteEnvironmentError(error, "direct"),
      ),
      Effect.tap((descriptor) =>
        remote.rememberCheckedDescriptor(
          httpBaseUrl,
          Option.some(descriptor),
          routeKeepsItsHost(route),
        ),
      ),
      Effect.filterOrFail(
        (descriptor) => descriptor.environmentId === entry.target.environmentId,
        (descriptor) =>
          environmentMismatchError({
            expected: entry.target.environmentId,
            actual: descriptor.environmentId,
          }),
      ),
      Effect.asVoid,
      Effect.provideService(FetchHttpClient.RequestInit, { cache: "no-store" }),
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.withSpan("ConnectionDriver.readRoute", {
        attributes: { "connection.target.kind": route.target._tag },
      }),
    );
  };

  const checkRoute = (
    entry: ConnectionCatalogEntry,
    route: ConnectionRoute,
    onBlocked: (error: ConnectionAttemptError) => void,
  ) => {
    const httpBaseUrl = routeHttpBaseUrl(route);
    if (httpBaseUrl === null) return Effect.succeed<RouteCheck>("unchecked");
    return checkDescriptor(
      httpBaseUrl,
      entry.target.environmentId,
      routeKeepsItsHost(route),
      onBlocked,
    ).pipe(
      Effect.withSpan("ConnectionDriver.checkRoute", {
        attributes: { "connection.target.kind": route.target._tag },
      }),
    );
  };

  const checkHost = (prepared: PreparedConnection) =>
    checkDescriptor(
      prepared.httpBaseUrl,
      prepared.environmentId,
      prepared.httpBaseUrl.startsWith("https:"),
    ).pipe(
      Effect.withSpan("ConnectionDriver.checkHost", {
        attributes: { "connection.target.kind": prepared.target._tag },
      }),
    );

  // Addresses where a DPoP upgrade with headers did not connect, such as behind a proxy that drops
  // them. Later connects use a ticket at once. The reason can pass, so each address expires.
  const ticketAddresses = new Map<string, bigint>();
  const needsTicket = Effect.fnUntraced(function* (address: string) {
    const since = ticketAddresses.get(address);
    if (since === undefined) return false;
    if ((yield* Clock.monotonicTimeNanos) - since < TICKET_ADDRESS_TTL_NANOS) return true;
    ticketAddresses.delete(address);
    return false;
  });

  const dpopToken = ({ httpAuthorization }: PreparedConnection) =>
    httpAuthorization?._tag === "Dpop" ? httpAuthorization.accessToken : undefined;

  const probeDirectBearerHandshakeFailure = (
    prepared: PreparedConnection,
    bearerToken: string,
    transportError: ConnectionAttemptError,
  ) =>
    // Direct-header WebSockets skip /api/auth/websocket-ticket on the happy path, so
    // an HTTP 401/403 upgrade rejection surfaces as a generic transport error until probed.
    issueRemoteWebSocketTicket({
      httpBaseUrl: prepared.httpBaseUrl,
      bearerToken,
      use: "rpc",
      timeoutMs: ROUTE_CHECK_LIMIT_MS,
    }).pipe(
      Effect.mapError((error) =>
        mapRemoteEnvironmentError(
          error,
          prepared.target._tag === "SshConnectionTarget" ? "ssh" : "direct",
        ),
      ),
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.matchEffect({
        onSuccess: () => Effect.fail(transportError),
        onFailure: (mapped) =>
          Effect.fail(
            mapped._tag === "ConnectionBlockedError" &&
              (mapped.reason === "authentication" || mapped.reason === "permission")
              ? mapped
              : transportError,
          ),
      }),
    );

  type ReportProgress = (progress: ConnectionDriverProgress) => Effect.Effect<void>;

  const open = Effect.fnUntraced(function* (
    reportProgress: ReportProgress,
    prepared: PreparedConnection,
  ) {
    const directBearerToken =
      prepared.socketHeaders !== undefined && prepared.httpAuthorization?._tag === "Bearer"
        ? prepared.httpAuthorization.token
        : undefined;
    const session = yield* Effect.gen(function* () {
      yield* reportProgress({ stage: "opening", prepared });
      const opened = yield* sessions.connect(prepared);
      yield* reportProgress({ stage: "synchronizing", prepared, session: opened });
      yield* opened.ready;
      return opened;
    }).pipe(
      Effect.catchIf(
        (error) =>
          directBearerToken !== undefined &&
          error._tag === "ConnectionTransientError" &&
          error.reason === "transport",
        (transportError) =>
          probeDirectBearerHandshakeFailure(prepared, directBearerToken!, transportError),
      ),
    );
    return { prepared, session } satisfies RouteConnection;
  });

  // No request has shown that the host accepts a DPoP credential before an upgrade carries it, and
  // a refused upgrade does not say why. So the ticket path runs as it does without headers, and
  // only its socket waits, until the one with headers has failed or is slow.
  const openWithHeadersOrTicket = Effect.fnUntraced(function* (
    reportProgress: ReportProgress,
    address: string,
    network: Deferred.Deferred<void>,
    { withHeaders, withTicket }: RemoteEnvironmentAuthorization.HeadersOrTicket<PreparedConnection>,
  ) {
    const scope = yield* Scope.Scope;
    const headerScope = yield* Scope.fork(scope);
    const ticketScope = yield* Scope.fork(scope);
    let first: RouteConnection | undefined;
    let ticketOpens = false;
    // First, so that it signs and leaves at the moment it would without headers. "synchronizing"
    // gives the attempt more time, once per route. It is reported when the ticket is there, as
    // without headers, and not again for the socket that uses it.
    const ticket = yield* withTicket.pipe(
      Effect.tap((prepared) =>
        reportProgress({
          stage: "synchronizing",
          prepared,
          ...(first === undefined ? {} : { session: first.session }),
        }),
      ),
      Effect.forkIn(ticketScope, { startImmediately: true }),
    );
    const socketScope = yield* Scope.fork(headerScope);
    const headerSocket = yield* Effect.gen(function* () {
      const prepared = yield* withHeaders;
      // Signing took longer than this socket may be late.
      if (ticketOpens) return Option.none();
      const session = yield* sessions.connect(prepared).pipe(Scope.provide(socketScope));
      first = { prepared, session };
      yield* reportProgress({ stage: "opening", prepared, session });
      yield* session.socketOpened;
      return Option.some(first);
    }).pipe(
      // The address may be another machine's now, so a token that has not arrived stays here. The
      // ticket path sends none after its request.
      Effect.raceFirst(
        Deferred.await(network).pipe(
          Effect.andThen(Scope.close(socketScope, Exit.void)),
          Effect.as(Option.none()),
        ),
      ),
      Effect.flatMap(Effect.fromOption),
      Effect.forkIn(headerScope, { startImmediately: true }),
    );

    const inTime = Effect.timeoutOption(HEADER_SOCKET_PATIENCE);
    const failedOrSlow = Fiber.join(headerSocket).pipe(
      inTime,
      Effect.flatMap((opened) =>
        Option.isNone(opened) ? Effect.succeedNone : opened.value.session.ready.pipe(inTime),
      ),
      Effect.catch(() => Effect.succeedNone),
      Effect.flatMap((ready) => (Option.isNone(ready) ? Clock.monotonicTimeNanos : Effect.never)),
      Effect.map((now) => {
        // Leaving the network says nothing about the headers.
        if (!Deferred.isDoneUnsafe(network)) ticketAddresses.set(address, now);
      }),
      // A closed Android app has no timers, so there the socket with the ticket does not wait.
      Effect.raceFirst(appClosed),
    );
    const ticketSocket = Effect.gen(function* () {
      const [prepared] = yield* Effect.all([Fiber.join(ticket), failedOrSlow], {
        concurrency: "unbounded",
      });
      // A token that had to be replaced was the reason, not the headers.
      if (first !== undefined && dpopToken(prepared) !== dpopToken(first.prepared)) {
        ticketAddresses.delete(address);
      }
      ticketOpens = true;
      const session = yield* sessions.connect(prepared);
      yield* reportProgress({ stage: "opening", prepared, session });
      yield* session.socketOpened;
      return { prepared, session } satisfies RouteConnection;
    });

    const { opened, loser } = yield* Effect.raceFirst(
      ticketSocket.pipe(
        Scope.provide(ticketScope),
        Effect.map((opened) => ({ opened, loser: headerScope })),
      ),
      Fiber.join(headerSocket).pipe(
        Effect.tap(({ session }) => session.ready),
        Effect.map((opened) => ({ opened, loser: ticketScope })),
        Effect.catch(() => Effect.never),
      ),
    );
    yield* Scope.close(loser, Exit.void);
    if (loser === ticketScope) ticketAddresses.delete(address);
    yield* opened.session.ready;
    return opened;
  });

  const connect = Effect.fn("ConnectionDriver.connect")(function* (
    entry: ConnectionCatalogEntry,
    reportProgress: (progress: ConnectionDriverProgress) => Effect.Effect<void>,
    options?: ConnectionConnectOptions,
  ) {
    const target = entry.target;
    yield* Effect.annotateCurrentSpan({
      "connection.environment.id": target.environmentId,
      "connection.target.kind": target._tag,
      "connection.route.count": connectionRoutes(entry).length,
    });
    yield* reportProgress({ stage: "preparing" });
    return yield* connectOverRoutes(
      entry,
      (route) => readRoute(entry, route),
      Effect.fnUntraced(function* (route, reportProgress) {
        yield* reportProgress({ stage: "preparing", target: route.target });
        // From before the address is checked, so that a renewed token does not outlive the check.
        const network = networkChange;
        // A failed route must not be blamed for time the next route's check spends.
        const socket = yield* resolver
          .prepare(routeEntry(entry, route))
          .pipe(Effect.tapError(() => reportProgress({ stage: "preparing" })));
        const address = routeHttpBaseUrl(route);
        const { prepared, session } =
          "withHeaders" in socket &&
          address !== null &&
          !(yield* needsTicket(address)) &&
          !Deferred.isDoneUnsafe(network) &&
          // There the socket with the ticket does not wait, so this one would be wasted.
          appState?.current() !== "background"
            ? yield* openWithHeadersOrTicket(reportProgress, address, network, socket)
            : yield* open(reportProgress, yield* ConnectionResolver.withTicket(socket));
        // The server closes a socket when its session expires, unless the same key renewed it.
        if (prepared.httpAuthorization?._tag === "Dpop") {
          yield* remote
            .renewDpopBeforeExpiry({
              expectedEnvironmentId: prepared.environmentId,
              expiresAtEpochMs: prepared.httpAuthorization.expiresAtEpochMs,
              ...(prepared.httpAuthorization.directConnection
                ? { directConnection: prepared.httpAuthorization.directConnection }
                : prepared.target._tag === "RelayConnectionTarget"
                  ? {}
                  : { directHttpBaseUrl: prepared.httpBaseUrl }),
            })
            .pipe(
              Effect.catch((error) =>
                Effect.logWarning("Could not renew the connection's credential.", { error }),
              ),
              Effect.forkScoped,
            );
        }
        return { prepared, session } satisfies RouteConnection;
      }),
      reportProgress,
      routeOrder,
      options ?? {},
    ).pipe(Effect.provideService(RequestPatience, options?.patience ?? 1));
  });

  const preflight = (
    entry: ConnectionCatalogEntry,
    route: ConnectionRoute,
    onFailure?: RouteFailureListener,
  ) => {
    const unusable = isUnusableRoute(connectionRoutes(entry), route);
    let silence: ConnectionAttemptError = silentRouteError(entry);
    return preflightRoute(
      unusable
        ? Effect.succeed("silent" as const)
        : checkRoute(entry, route, (error) => {
            silence = error;
          }),
      resolver
        .prepare(routeEntry(entry, route))
        .pipe(Effect.flatMap(ConnectionResolver.withTicket)),
      (error, answered) =>
        // A route no connect may use was never tried, so it has no failure.
        unusable
          ? Effect.void
          : (onFailure?.({ routeId: connectionRouteId(route.target), error, answered }) ??
            Effect.void),
      () => silence,
    ).pipe(Effect.withSpan("ConnectionDriver.preflight"));
  };

  return ConnectionDriver.of({ connect, preflight, checkHost });
});

export const layer = Layer.effect(ConnectionDriver, make);
