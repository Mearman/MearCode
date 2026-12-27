import * as NodeWS from "@effect/platform-node/NodeWS";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Socket from "effect/socket/Socket";

import {
  BearerConnectionCredential,
  BearerConnectionProfile,
} from "../../../../packages/client-runtime/src/connection/catalog.ts";
import * as ConnectionLayer from "../../../../packages/client-runtime/src/connection/layer.ts";
import { BearerConnectionTarget } from "../../../../packages/client-runtime/src/connection/model.ts";
import * as EnvironmentRegistry from "../../../../packages/client-runtime/src/connection/registry.ts";
import type * as EnvironmentSupervisor from "../../../../packages/client-runtime/src/connection/supervisor.ts";
import * as RpcHttp from "../../../../packages/client-runtime/src/rpc/http.ts";
import * as BoundedThreadSnapshotHttp from "../../../../packages/client-runtime/src/state/boundedThreadSnapshotHttp.ts";
import * as ClientState from "../../../../packages/client-runtime/src/state/clientState.ts";
import * as EnvironmentServers from "../../../../packages/client-runtime/src/state/environmentServers.ts";
import * as EnvironmentShells from "../../../../packages/client-runtime/src/state/environmentShells.ts";
import * as EnvironmentThreads from "../../../../packages/client-runtime/src/state/environmentThreads.ts";
import * as PullRequestDiffLoader from "../../../../packages/client-runtime/src/state/pullRequestDiffHttp.ts";
import * as ShellSnapshotLoader from "../../../../packages/client-runtime/src/state/shellSnapshotHttp.ts";
import * as ThreadHistoryController from "../../../../packages/client-runtime/src/state/threadHistoryController.ts";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "../../../../packages/client-runtime/src/state/threadState.ts";
import {
  makeFakePlatform,
  makeInMemoryStorage,
} from "../../../../packages/client-runtime/testkit/FakePlatform.ts";
import {
  makeFakeDpopSigner,
  makeFakeRelay,
  TEST_RELAY_URL,
} from "../../../../packages/client-runtime/testkit/FakeRelay.ts";
import type { Link } from "./Link.ts";

/** One time a client asked for the thread, and what came back on that subscription. */
export interface ThreadSubscription {
  /** The cursor it held, absent when it asked for a snapshot. */
  readonly afterSequence?: number | undefined;
  readonly eventLogId?: string | undefined;
  /** The kinds of the items received so far, in order. */
  readonly received: ReadonlyArray<string>;
}

const RpcId = Schema.Union([Schema.String, Schema.Number]);
const isSubscribeThread = Schema.is(
  Schema.TaggedStruct("Request", {
    id: RpcId,
    tag: Schema.Literal(ORCHESTRATION_V2_WS_METHODS.subscribeThread),
    payload: Schema.Struct({
      threadId: Schema.String,
      afterSequence: Schema.optionalKey(Schema.Number),
      eventLogId: Schema.optionalKey(Schema.String),
    }),
  }),
);
const isChunk = Schema.is(
  Schema.TaggedStruct("Chunk", {
    requestId: RpcId,
    values: Schema.Array(Schema.Unknown),
  }),
);
const isStreamItem = Schema.is(Schema.Struct({ kind: Schema.String }));
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

/** What the server puts before every part but the last of a message it splits. */
const PART_PREFIX = "\u001e";

/** Notes what `socket` asks threads for and what kinds of items answer. */
const noteThreadSubscriptions = (
  socket: Socket.WebSocketLike,
  subscriptions: Array<ThreadSubscription>,
) => {
  const received = new Map<string, Array<string>>();
  const send = socket.send.bind(socket);
  socket.send = (data) => {
    for (const message of [decodeJson(data)].flat()) {
      if (!isSubscribeThread(message)) continue;
      const kinds: Array<string> = [];
      received.set(String(message.id), kinds);
      const { afterSequence, eventLogId } = message.payload;
      subscriptions.push({ afterSequence, eventLogId, received: kinds });
    }
    send(data);
  };
  let parts = "";
  socket.addEventListener("message", ({ data }) => {
    const frame = String(data);
    if (frame.startsWith(PART_PREFIX)) {
      parts += frame.slice(PART_PREFIX.length);
      return;
    }
    for (const message of [decodeJson(parts + frame)].flat()) {
      if (!isChunk(message)) continue;
      received
        .get(String(message.requestId))
        ?.push(...message.values.flatMap((item) => (isStreamItem(item) ? [item.kind] : [])));
    }
    parts = "";
  });
};

const makeLayer = Effect.fnUntraced(function* (input: {
  readonly environmentId: EnvironmentId;
  readonly link: Link;
  readonly token: string;
  readonly subscriptions: Array<ThreadSubscription>;
}) {
  const { environmentId, link, token, subscriptions } = input;
  const connectionId = `bearer:${environmentId}`;
  const label = "topology";
  const storage = makeInMemoryStorage();
  storage.targetsByEnv.set(environmentId, [
    new BearerConnectionTarget({ environmentId, label, connectionId }),
  ]);
  storage.profiles.set(
    connectionId,
    new BearerConnectionProfile({
      connectionId,
      environmentId,
      label,
      httpBaseUrl: link.url,
      wsBaseUrl: link.url.replace("http:", "ws:"),
    }),
  );
  storage.credentials.set(connectionId, new BearerConnectionCredential({ token }));
  const platform = yield* makeFakePlatform({ storage });
  const relay = yield* makeFakeRelay(TEST_RELAY_URL);

  // The server reports its own address, and a client that used it would pass the link by.
  const requireLink = (url: string) => {
    if (new URL(url).host !== new URL(link.url).host) {
      throw new TypeError(`${url} is not on this client's link.`);
    }
  };
  const fetch: typeof globalThis.fetch = async (request, init) => {
    requireLink(new Request(request, init).url);
    // oxlint-disable-next-line effecttsgo/global-fetch -- The client's `HttpClient` runs on this.
    return globalThis.fetch(request, init);
  };
  const layerSocket = Layer.effect(
    Socket.WebSocketConstructor,
    Effect.map(
      Effect.service(Socket.WebSocketConstructor),
      (open) => (url: string, options?: Socket.WebSocketConstructorOptions) => {
        requireLink(url);
        const socket = open(url, options);
        noteThreadSubscriptions(socket, subscriptions);
        return socket;
      },
    ),
  ).pipe(Layer.provide(NodeWS.layerWebSocketConstructor));
  const layerHttp = RpcHttp.layerRemoteHttpClient(fetch);
  const layerPlatform = Layer.mergeAll(
    platform.makeLayer(),
    layerHttp,
    Layer.succeed(FetchHttpClient.Fetch, fetch),
    layerSocket,
    relay.layerClient.pipe(
      Layer.provideMerge(makeFakeDpopSigner().layer),
      Layer.provide(layerHttp),
    ),
  );
  const layer = ClientState.layer().pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ShellSnapshotLoader.layer,
        BoundedThreadSnapshotHttp.layer,
        ThreadHistoryController.layer,
        PullRequestDiffLoader.layer,
        SecureRandom.layerWebCrypto,
      ),
    ),
    Layer.provideMerge(ConnectionLayer.layerWithOptions({})),
    Layer.provideMerge(layerPlatform),
  );
  return { layer, platform };
});

type ClientServices = Layer.Success<Effect.Success<ReturnType<typeof makeLayer>>["layer"]>;

/** Waits for the first value of `changes` that `matches`. */
const first = <A, E, R>(changes: Stream.Stream<A, E, R>, matches: (value: A) => boolean) =>
  changes.pipe(Stream.filter(matches), Stream.runHead, Effect.map(Option.getOrThrow));

/**
 * The client runtime every app shares, on an empty device with one environment saved, that keeps `threadId` open until the scope ends. It reaches the server only through `link`.
 */
export const makeSyncingClient = Effect.fn("Topology.makeSyncingClient")(function* (input: {
  readonly environmentId: EnvironmentId;
  readonly link: Link;
  readonly token: string;
  readonly threadId: ThreadId;
}) {
  const { environmentId, threadId } = input;
  const subscriptions: Array<ThreadSubscription> = [];
  const { layer, platform } = yield* makeLayer({ ...input, subscriptions });
  const services = yield* Layer.build(layer);
  const registry = Context.get(services, EnvironmentRegistry.EnvironmentRegistry);

  const thread = yield* SubscriptionRef.make(EMPTY_ENVIRONMENT_THREAD_STATE);
  yield* Context.get(services, EnvironmentThreads.EnvironmentThreads)
    .changes({ environmentId, threadId })
    .pipe(
      Stream.runForEach((next) => SubscriptionRef.set(thread, next)),
      Effect.forkScoped,
    );
  const list = yield* SubscriptionRef.make(EnvironmentShells.EMPTY_SHELL_STATE);
  yield* Context.get(services, EnvironmentShells.EnvironmentShells)
    .changes(environmentId)
    .pipe(
      Stream.runForEach((next) => SubscriptionRef.set(list, next)),
      Effect.forkScoped,
    );

  return {
    /** What it shows of the thread. */
    thread,
    /** What it shows of the thread list. */
    list,
    subscriptions: subscriptions as ReadonlyArray<ThreadSubscription>,
    /** Returns the thread once it is in step with the server and `matches`. */
    untilThread: (matches: (projection: OrchestrationV2ThreadProjection) => boolean) =>
      first(
        SubscriptionRef.changes(thread),
        ({ data, status }) => status === "live" && Option.exists(data, matches),
      ).pipe(Effect.map(({ data }) => Option.getOrThrow(data))),
    untilConfig: (matches: (config: ServerConfig) => boolean) =>
      first(
        Context.get(services, EnvironmentServers.EnvironmentServers).config(environmentId),
        (config) => config !== null && matches(config),
      ),
    /** Returns once it has noticed that the server does not answer. */
    untilDisconnected: first(
      registry.stateChanges(environmentId),
      ({ phase }) => phase !== "connected",
    ),
    /** Tries to connect now instead of waiting out its retry delay, as when a network returns. */
    networkReturned: platform.emitWakeup("network-changed"),
    /** Runs one of the client's own commands. */
    run: <A, E>(
      command: Effect.Effect<A, E, ClientServices | EnvironmentSupervisor.EnvironmentSupervisor>,
    ) => registry.run(environmentId, command).pipe(Effect.provideContext(services)),
  };
});

export type SyncingClient = Effect.Success<ReturnType<typeof makeSyncingClient>>;
