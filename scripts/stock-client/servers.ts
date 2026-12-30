/** A released upstream build and this one as servers with a scripted agent, for the checks that run them side by side. */
import * as NodeWS from "@effect/platform-node/NodeWS";
import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import { WsRpcGroup } from "@t3tools/contracts/rpc";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Flag from "effect/cli/Flag";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

import type * as Topology from "../../apps/server/testkit/topology/Topology.ts";
import { hostTarget, newestArchive, pinnedArchive, unpackedRelease } from "./release.ts";
import { featureRuns, flagsLeftOff, valueAt, type FeatureRun } from "./settings.ts";

export const STEP_LIMIT = Duration.minutes(1);
/** For a server's start, and for what is done with it before the check itself. */
export const SETUP_LIMIT = Duration.minutes(2);
export const AGENT = { instanceId: "scripted", model: "scripted" };

export class StockCheckError extends Schema.TaggedError<StockCheckError>()("StockCheckError", {
  message: Schema.String,
}) {}

export const within =
  (limit: Duration.Duration, what: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.timeoutOrElse(effect, {
      duration: limit,
      orElse: () =>
        Effect.fail(
          new StockCheckError({ message: `Gave up after ${Duration.format(limit)}: ${what}.` }),
        ),
    });

/** Fails unless each of `runs` turns on every flag that this build's server knows. */
const requireEveryFlag = Effect.fn("requireEveryFlag")(function* (runs: ReadonlyArray<FeatureRun>) {
  for (const { name, featureFlags } of runs) {
    const missing = yield* flagsLeftOff(featureFlags);
    if (missing.length > 0) {
      return yield* new StockCheckError({
        message: `The run with every feature ${name} leaves these server flags off: ${missing.join(", ")}. Each needs an entry in FLAGS_ON in scripts/stock-client/settings.ts.`,
      });
    }
  }
});

/** What a check runs, as its command line names it. */
export const checkFlags = {
  release: Flag.Literals("release", ["pinned", "newest"]).pipe(
    Flag.withDescription("The pinned release, or upstream's newest build, prereleases included."),
    Flag.withDefault("pinned" as const),
  ),
  features: Flag.Literals("features", ["off", "on"]).pipe(
    Flag.withDescription(
      "MearCode's optional features. Both, one after the other, by default. `on` runs again for a feature with another value for on.",
    ),
    Flag.optional,
  ),
  mearcode: Flag.String("mearcode").pipe(
    Flag.withDescription("A built MearCode executable to check instead of this checkout."),
    Flag.optional,
  ),
};

/** The builds and the runs that `checkFlags` name. The release lasts as long as the scope. */
export const resolveCheck = Effect.fn("resolveCheck")(function* (input: {
  readonly release: "pinned" | "newest";
  readonly features: Option.Option<"on" | "off">;
  readonly mearcode: Option.Option<string>;
}) {
  const path = yield* Path.Path;
  // Also when only the runs with the features off are asked for: it needs no server.
  yield* requireEveryFlag(featureRuns("on"));
  const repository = yield* path.fromFileUrl(new URL("../..", import.meta.url));
  const target = yield* hostTarget;
  const archive = yield* input.release === "pinned" ? pinnedArchive(target) : newestArchive(target);
  const stock = yield* unpackedRelease(path.join(repository, ".stock-release"), archive);
  return {
    tag: archive.tag,
    programs: {
      mearcode: Option.getOrUndefined(
        Option.map(input.mearcode, (executable) => [path.resolve(executable)] as const),
      ),
      stock: [stock] as const,
    },
    runs: Option.match(input.features, {
      onNone: () => [...featureRuns("off"), ...featureRuns("on")],
      onSome: featureRuns,
    }),
  };
});

/** The WebSocket API of `server`, for a session with `scopes`, until the scope closes. */
export const connect = Effect.fn("connect")(function* (
  server: Topology.TopologyEnvironment,
  options: Parameters<Topology.TopologyEnvironment["client"]>[0],
) {
  const { api, headers } = yield* server.client(options);
  const { ticket } = yield* api.auth.webSocketTicket({ headers });
  const protocol = yield* Layer.build(
    RpcClient.layerProtocolSocket().pipe(
      Layer.provide(
        Socket.layerWebSocket(
          `${server.origin.replace(/^http/, "ws")}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}&wsTicket=${encodeURIComponent(Redacted.value(ticket))}`,
        ),
      ),
      Layer.provide(RpcSerialization.layerJson),
      Layer.provide(NodeWS.layerWebSocketConstructor),
    ),
  );
  const rpc = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));
  return { api, headers, rpc };
});

/**
 * A server that cannot read its settings file or its flags starts with the defaults, and the run would then say nothing about the features, so the values are read back from the server's config.
 */
export const requireFeatures = Effect.fn("requireFeatures")(
  function* (server: Topology.TopologyEnvironment, { reported }: FeatureRun) {
    const { rpc } = yield* connect(server, {});
    const config = yield* rpc["server.getConfig"]({});
    const wrong = reported.filter(({ path, value }) => !Equal.equals(valueAt(config, path), value));
    if (wrong.length > 0) {
      return yield* new StockCheckError({
        message: `The server does not run with ${wrong.map(({ path }) => path.join(".")).join(", ")} as set.`,
      });
    }
  },
  Effect.scoped,
  within(STEP_LIMIT, "reading the MearCode server's config"),
);

const decodePairing = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ credential: Schema.String })),
);

export const pairingCode = (server: Topology.TopologyEnvironment) =>
  server.cli(["auth", "pairing", "create", "--json"]).pipe(
    Effect.flatMap(decodePairing),
    Effect.map(({ credential }) => credential),
    within(STEP_LIMIT, `making a pairing code for ${server.name}`),
  );

/** Where a server of `keepingLogs` has its data, and where its agent leaves its records. */
export const serverPlaces = (path: Path.Path, root: string, name: string) => ({
  baseDir: path.join(root, `${name}-server`),
  agent: path.join(root, `${name}-agent`),
});

/** The options of a server in `root` whose only provider is the scripted agent, in `runtimeMode`. */
export const scriptedServer = Effect.fn("scriptedServer")(function* (options: {
  readonly root: string;
  readonly name: string;
  readonly program: Topology.EnvironmentOptions["program"];
  readonly runtimeMode: "approval-required" | "full-access";
  /** Leave it out for a build without these features. */
  readonly features?: FeatureRun | undefined;
  readonly stockOutputs?: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { baseDir, agent } = serverPlaces(path, options.root, options.name);
  const script = yield* path.fromFileUrl(new URL("./agent.ts", import.meta.url));
  yield* fs.makeDirectory(agent);
  return {
    ...(options.program === undefined ? {} : { program: options.program }),
    baseDir,
    servesClient: true,
    startLimit: SETUP_LIMIT,
    ...(options.features === undefined ? {} : { featureFlags: options.features.featureFlags }),
    settings: {
      ...options.features?.settings,
      ...(options.stockOutputs
        ? {
            mcpServers: {
              "mearcode-outputs": {
                enabled: true,
                transport: {
                  type: "stdio",
                  command: yield* HostProcess.ExecutablePath,
                  args: [
                    yield* path.fromFileUrl(
                      new URL("../../apps/server/src/bin.ts", import.meta.url),
                    ),
                    "outputs-mcp",
                  ],
                  env: [],
                },
              },
            },
          }
        : {}),
      defaultModelSelection: AGENT,
      defaultRuntimeMode: options.runtimeMode,
      providerInstances: {
        [AGENT.instanceId]: {
          driver: "acpRegistry",
          displayName: "Scripted",
          config: {
            source: "local",
            commandPath: yield* HostProcess.ExecutablePath,
            commandArgs: [script, agent],
          },
        },
      },
    },
  } satisfies Topology.EnvironmentOptions;
});

/** Adds the server's workspace as a project and starts a thread in it that is sent `message`. */
export const startThread = Effect.fn("startThread")(
  function* (
    server: Topology.TopologyEnvironment,
    thread: { readonly project: string; readonly title: string; readonly message: string },
    ...flags: ReadonlyArray<string>
  ) {
    yield* server.cli(["project", "add", server.workspace, "--title", thread.project]);
    const start = ["thread", "start", server.workspace, thread.message, "--title", thread.title];
    const model = ["--provider", AGENT.instanceId, "--model", AGENT.model];
    return yield* server.cli([...start, ...model, ...flags]).pipe(
      // The agent's models are known only once the server has asked it for them.
      Effect.retry({
        schedule: Schedule.spaced("250 millis"),
        times: 40,
        while: (error) => error.message.includes("is not advertised by provider"),
      }),
    );
  },
  (effect, server) => within(SETUP_LIMIT, `starting a thread on the ${server.name} server`)(effect),
);

/** Runs `check` in a temporary folder and, if it fails, however far it came, keeps the logs of the servers that `names` lists in `artifacts`. */
export const keepingLogs = Effect.fn("keepingLogs")(function* <E, R>(
  names: ReadonlyArray<string>,
  artifacts: string,
  check: (root: string) => Effect.Effect<void, E, R>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "stock-check-" });
  yield* check(root).pipe(
    Effect.tapCause(() =>
      Effect.gen(function* () {
        for (const name of names) {
          const logs = path.join(serverPlaces(path, root, name).baseDir, "userdata", "logs");
          if (!(yield* fs.exists(logs))) continue;
          yield* fs.makeDirectory(artifacts, { recursive: true });
          yield* fs.copy(logs, path.join(artifacts, `${name}-logs`), { overwrite: true });
        }
      }).pipe(Effect.ignore({ log: true })),
    ),
  );
}, Effect.scoped);
