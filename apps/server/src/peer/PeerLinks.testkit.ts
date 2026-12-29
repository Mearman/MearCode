import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as AuthHttp from "../auth/http.ts";
import * as McpOAuth from "../auth/McpOAuth.ts";
import * as McpOAuthHttp from "../auth/mcpOAuthHttp.ts";
import type * as SqlClient from "effect/sql/SqlClient";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerHttp from "../http.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as PeerHttp from "./http.ts";
import * as PeerClientPairing from "./PeerClientPairing.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";

class PeerTestApi extends HttpApi.make("environment")
  .add(EnvironmentHttpApi.groups.metadata)
  .add(EnvironmentHttpApi.groups.mcpOAuth)
  .add(EnvironmentHttpApi.groups.peerLink) {}

export const descriptorOf = (
  environmentId: string,
  label: string,
  capabilities: Partial<ExecutionEnvironmentDescriptor["capabilities"]> = {},
): ExecutionEnvironmentDescriptor => ({
  environmentId: EnvironmentId.make(environmentId),
  label,
  platform: { os: "linux", arch: "x64" },
  serverVersion: "0.0.0-test",
  capabilities: {
    repositoryIdentity: true,
    mcpModeLimitHeader: true,
    linkFence: true,
    ...capabilities,
  },
});

/** An environment's own sessions and pairing links, on a database and secret store of its own. */
export const layerEnvironmentAuth = (prefix: string, policy?: ManagedPolicySummary) =>
  EnvironmentAuth.layer.pipe(
    Layer.provideMerge(ManagedPolicy.layerTest()),
    Layer.provideMerge(ServerSettings.layerTest({}, policy)),
    Layer.provide(Sqlite.layerMemory),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(ServerEnvironment.layerIdentity),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.fresh,
  );

/**
 * The environment a link points at, as it runs: its descriptor, MCP OAuth,
 * and `/mcp` with `tools` behind the real client authenticator, on a real
 * socket. The descriptor can be swapped, as when its address comes to answer
 * as another environment, and every bearer it receives is recorded.
 */
export const servePeer = <E, R, E2 = never, R2 = never>(
  initial: ExecutionEnvironmentDescriptor,
  tools: Layer.Layer<never, E, R>,
  /** More of its HTTP routes, whose handlers get the same auth and settings. */
  routes: Layer.Layer<never, E2, R2> = Layer.empty,
  /** The administrator's policy it runs under. */
  policy?: ManagedPolicySummary,
) =>
  Effect.gen(function* () {
    const descriptor = yield* Ref.make(initial);
    const bearers = yield* Ref.make<ReadonlyArray<string>>([]);
    const probes = yield* Ref.make(0);
    const asleep = yield* Ref.make(false);
    const unanswered = yield* Queue.unbounded<void>();
    const wake = yield* Deferred.make<void>();
    const layerEnvironment = Layer.mergeAll(
      Layer.succeed(ServerEnvironment.ServerEnvironment, {
        getEnvironmentId: Ref.get(descriptor).pipe(Effect.map((current) => current.environmentId)),
        getDescriptor: Ref.get(descriptor),
      }),
      Layer.succeed(ServerEnvironment.ServerEnvironmentPublicDescriptor, {
        get: Ref.get(descriptor),
      }),
    );
    const authContext = yield* Layer.build(layerEnvironmentAuth("t3-peer-link-peer-", policy));
    const layerRecordBearers = HttpRouter.middleware(
      (httpEffect) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          if (request.url.startsWith("/.well-known/t3/environment")) {
            yield* Ref.update(probes, (count) => count + 1);
            if (yield* Ref.get(asleep)) {
              yield* Queue.offer(unanswered, undefined);
              yield* Deferred.await(wake);
              return yield* Effect.die("the peer was closed while asleep");
            }
          }
          const authorization = request.headers.authorization;
          if (authorization !== undefined) {
            yield* Ref.update(bearers, (seen) => [...seen, authorization]);
          }
          return yield* httpEffect;
        }),
      { global: true },
    );
    const layerRoutes = Layer.mergeAll(
      HttpApiBuilder.layer(PeerTestApi).pipe(
        Layer.provide(
          McpOAuthHttp.layerWithLinkState(() => Effect.succeed({ linked: false })).pipe(
            Layer.provide(McpOAuth.layer),
          ),
        ),
        Layer.provide(PeerHttp.layer.pipe(Layer.provide(PeerClientPairing.layerIssuer))),
        Layer.provide(ServerHttp.layerServerEnvironmentHttpApi),
        Layer.provide(AuthHttp.layerAuthenticatedAuth),
      ),
      McpHttpServer.layerMcpTransport(tools).pipe(
        Layer.provide(McpSessionRegistryTestkit.layer),
        Layer.provide(McpOAuth.layerMcpClientAuthenticator),
      ),
      routes,
    ).pipe(
      Layer.provide(layerRecordBearers),
      Layer.provide(layerEnvironment),
      Layer.provide(Layer.succeedContext(authContext)),
    );
    // Fresh, so the peer never shares a toolkit or MCP server with the
    // environment that links to it in the same test.
    yield* HttpRouter.serve(layerRoutes, { disableListenLog: true, disableLogger: true }).pipe(
      Layer.provide(Layer.succeedContext(authContext)),
      Layer.fresh,
      Layer.build,
    );
    // An unanswered request would hold the server open past the test.
    yield* Effect.addFinalizer(() => Deferred.succeed(wake, undefined));
    const address = (yield* HttpServer.HttpServer).address;
    if (address._tag === "UnixPathAddress") return yield* Effect.die("expected a TCP address");
    const url = `http://127.0.0.1:${address.port}`;
    const auth = Context.get(authContext, EnvironmentAuth.EnvironmentAuth);
    return {
      url,
      auth,
      settings: Context.get(authContext, ServerSettings.ServerSettingsService),
      config: Context.get(authContext, ServerConfig.ServerConfig),
      descriptor,
      bearers,
      /** How often its descriptor was asked for, as a probe of whether it answers. */
      probes,
      /** While set, its descriptor never answers, as a machine that is asleep. */
      asleep,
      /** One entry per descriptor request it left unanswered while asleep. */
      unanswered,
      /** The sessions linking created there, which its Connections lists. */
      linkedSessions: auth
        .listSessions()
        .pipe(
          Effect.map((sessions) =>
            sessions.filter((session) => session.client.label?.startsWith("T3 Code · ")),
          ),
        ),
    };
  });

export type ServedPeer = Effect.Success<ReturnType<typeof servePeer>>;

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

/** The `tailscale` command of the environment that links; it prints `status`, or fails without one. */
export const layerTailscaleCli = (status?: () => unknown) =>
  Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make(() =>
      Effect.sync(() => {
        const code = ChildProcessSpawner.ExitCode(status === undefined ? 1 : 0);
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.succeed(code),
          exitStatus: Effect.succeed({ _tag: "Exited", code }),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.make(new TextEncoder().encode(encodeJson(status?.() ?? null))),
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        });
      }),
    ),
  );

/**
 * The environment that links: its own database and secret store, reaching
 * peers over plain HTTP. Provide it to anything built on its links.
 */
export const layerLinkingEnvironment = <E = never>(
  descriptor: ExecutionEnvironmentDescriptor,
  secrets: typeof ServerSecretStore.layer = ServerSecretStore.layer,
  database: Layer.Layer<
    SqlClient.SqlClient,
    E | Layer.Error<typeof Sqlite.layerMemory>
  > = Sqlite.layerMemory,
  settings = ServerSettings.layerTest(),
  tailscale = layerTailscaleCli(),
) =>
  PeerMcpClient.layer.pipe(
    Layer.provideMerge(PeerLinks.layer.pipe(Layer.provide(tailscale))),
    Layer.provideMerge(settings),
    Layer.provideMerge(database),
    Layer.provideMerge(secrets),
    Layer.provide(FetchHttpClient.layer),
    // Peers here are served on 127.0.0.1, so only `localhost` stands for this machine.
    Layer.provide(Layer.succeed(PeerLinks.LoopbackHost, (host) => host === "localhost")),
    // These tests' clock stands still, so a refused request is made again at once.
    Layer.provideMerge(Layer.succeed(PeerLinks.RefusalPause, Duration.zero)),
    // Services that act for this environment, such as delegation, name it too.
    Layer.provideMerge(
      Layer.succeed(ServerEnvironment.ServerEnvironment, {
        getEnvironmentId: Effect.succeed(descriptor.environmentId),
        getDescriptor: Effect.succeed(descriptor),
      }),
    ),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-peer-link-here-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.fresh,
  );

/** Links `links` to `peer` with a fresh pairing code from it. */
export const linkTo = (
  links: PeerLinks.PeerLinks["Service"],
  peer: ServedPeer,
  access: AuthMcpClientAccess = "auto",
) =>
  peer.auth
    .issuePairingCredential()
    .pipe(
      Effect.flatMap((pairing) =>
        links.link({ url: peer.url, pairingCode: pairing.credential, access }),
      ),
    );

/**
 * A `fetch` that can lose tool calls as a dropped connection does: the reply after the peer has
 * handled the call, or the request before it arrives. `calls` lists the tool calls that left.
 */
export const lossyFetch = (native: typeof globalThis.fetch) => {
  const calls: Array<{ readonly tool: string; readonly args: Record<string, unknown> }> = [];
  const lost = { tool: "", times: 0, what: "reply" as "reply" | "request" };
  const reset = () => Promise.reject(new TypeError("The connection was reset."));
  const fetch: typeof globalThis.fetch = (input, init) => {
    const body = init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : "";
    const rpc: {
      method?: string;
      params?: { name?: string; arguments?: Record<string, unknown> };
    } = body.startsWith("{") ? JSON.parse(body) : {};
    const tool = rpc.method === "tools/call" ? rpc.params?.name : undefined;
    if (tool === undefined) return native(input, init);
    calls.push({ tool, args: rpc.params?.arguments ?? {} });
    if (tool !== lost.tool || lost.times === 0) return native(input, init);
    lost.times -= 1;
    if (lost.what === "request") return reset();
    return native(input, init)
      .then((response) => response.text())
      .then(reset);
  };
  return {
    fetch,
    calls,
    /** Loses the replies to the next `times` calls of `tool`. */
    loseReplies: (tool: string, times: number) => {
      Object.assign(lost, { tool, times, what: "reply" });
    },
    /** Loses the next `times` calls of `tool` before they arrive. */
    loseRequests: (tool: string, times: number) => {
      Object.assign(lost, { tool, times, what: "request" });
    },
    /** How many calls of `tool` have left. */
    sent: (tool: string) => calls.filter((call) => call.tool === tool).length,
  };
};
