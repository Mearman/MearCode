#!/usr/bin/env node
/**
 * Drives a published upstream release's web client against this build's server, and this build's web client against that release's server, in a real browser. See docs/internals/connectivity/compatibility-and-measurement.md.
 *
 * This build runs from source and serves `apps/web/dist`, so build the web client first.
 */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import { WsRpcGroup } from "@t3tools/contracts/rpc";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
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
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";
import { chromium, type Browser } from "playwright-core";

import * as Topology from "../apps/server/testkit/topology/Topology.ts";
import { drive, signIn } from "./stock-client/journey.ts";
import {
  hostTarget,
  newestArchive,
  pinnedArchive,
  unpackedRelease,
} from "./stock-client/release.ts";
import { featureRuns, flagsLeftOff, valueAt, type FeatureRun } from "./stock-client/settings.ts";

const PRODUCTS = ["mearcode", "stock"] as const;
type Product = (typeof PRODUCTS)[number];

const STEP_TIMEOUT_MS = 60_000;
/** For a server's start, and for what is done with it before the browsers start. */
const SETUP_LIMIT = Duration.minutes(2);
const AGENT = { instanceId: "scripted", model: "scripted" };

class StockClientCheckError extends Schema.TaggedError<StockClientCheckError>()(
  "StockClientCheckError",
  { message: Schema.String },
) {}

const within =
  (limit: Duration.Duration, what: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.timeoutOrElse(effect, {
      duration: limit,
      orElse: () =>
        Effect.fail(
          new StockClientCheckError({
            message: `Gave up after ${Duration.format(limit)}: ${what}.`,
          }),
        ),
    });

/** Fails unless each of `runs` turns on every flag that this build's server knows. */
const requireEveryFlag = Effect.fn("requireEveryFlag")(function* (runs: ReadonlyArray<FeatureRun>) {
  for (const { name, featureFlags } of runs) {
    const missing = yield* flagsLeftOff(featureFlags);
    if (missing.length > 0) {
      return yield* new StockClientCheckError({
        message: `The run with every feature ${name} leaves these server flags off: ${missing.join(", ")}. Each needs an entry in FLAGS_ON in scripts/stock-client/settings.ts.`,
      });
    }
  }
});

/**
 * A server that cannot read its settings file or its flags starts with the defaults, and the run would then say nothing about the features, so the values are read back from the server's config.
 */
const requireFeatures = Effect.fn("requireFeatures")(function* (
  server: Topology.TopologyEnvironment,
  { reported }: FeatureRun,
) {
  const { api, headers } = yield* server.client({});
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
  const config = yield* rpc["server.getConfig"]({});
  const wrong = reported.filter(({ path, value }) => !Equal.equals(valueAt(config, path), value));
  if (wrong.length > 0) {
    return yield* new StockClientCheckError({
      message: `The server does not run with ${wrong.map(({ path }) => path.join(".")).join(", ")} as set.`,
    });
  }
}, Effect.scoped);

const decodePairing = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ credential: Schema.String })),
);

const pairingCode = (server: Topology.TopologyEnvironment) =>
  server.cli(["auth", "pairing", "create", "--json"]).pipe(
    Effect.flatMap(decodePairing),
    Effect.map(({ credential }) => credential),
    within(Duration.millis(STEP_TIMEOUT_MS), `making a pairing code for ${server.name}`),
  );

const threadTitle = (product: Product) => `Thread on ${product}`;

interface Run {
  readonly servers: Record<Product, Topology.TopologyEnvironment>;
  readonly agents: Record<Product, string>;
  readonly link: Effect.Success<ReturnType<typeof Topology.make>>["link"];
  readonly browser: Browser;
  readonly artifacts: string;
}

/** One client, served by its own server, against the other product's server. */
const driveClient = Effect.fn("driveClient")(function* (
  { servers, agents, link, browser, artifacts }: Run,
  product: Product,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const other = product === "stock" ? "mearcode" : "stock";
  const address = yield* link(servers[other]);
  const agent = agents[other];
  const recorded = (event: string) =>
    fs.readFileString(path.join(agent, "events")).pipe(
      Effect.orElseSucceed(() => ""),
      Effect.repeat({
        until: (events) => events.split("\n").includes(event),
        schedule: Schedule.spaced("50 millis"),
      }),
      Effect.timeout(STEP_TIMEOUT_MS),
      Effect.asVoid,
    );

  // Cookies do not tell ports apart, so each client gets a browser profile of its own.
  const context = yield* Effect.acquireRelease(
    Effect.promise(() => browser.newContext({ viewport: { width: 1280, height: 800 } })),
    (opened) => Effect.promise(() => opened.close()),
  );
  context.setDefaultTimeout(STEP_TIMEOUT_MS);
  const page = yield* Effect.promise(() => context.newPage());
  const ownCode = yield* pairingCode(servers[product]);
  const otherCode = yield* pairingCode(servers[other]);
  const run = Effect.runPromiseWith(yield* Effect.context<never>());

  let step = "sign in";
  yield* Effect.tryPromise({
    try: async () => {
      await signIn(page, servers[product].origin, ownCode);
      await drive({
        page,
        client: servers[product].origin,
        server: { url: address.url, pairingCode: otherCode },
        thread: threadTitle(other),
        cut: () => run(address.cut),
        heal: () => run(address.heal),
        connections: () => run(Effect.map(address.counts, ({ connections }) => connections)),
        letAgentGoOn: () =>
          run(
            fs
              .writeFileString(path.join(agent, "go-on"), "")
              .pipe(Effect.andThen(recorded("went on"))),
          ),
        agentStopped: () => run(recorded("stopped")),
        showsHolds: product === "mearcode",
        step: (name) => {
          step = name;
        },
      });
    },
    catch: (cause) =>
      new StockClientCheckError({
        message: `The ${product} client failed against the ${other} server at "${step}": ${String(cause)}`,
      }),
  }).pipe(
    Effect.tapError(() =>
      Effect.gen(function* () {
        yield* fs.makeDirectory(artifacts, { recursive: true });
        yield* Effect.tryPromise({
          try: () =>
            page.screenshot({
              path: path.join(artifacts, `${product}-client.png`),
              timeout: 10_000,
            }),
          catch: (cause) =>
            new StockClientCheckError({ message: `No screenshot: ${String(cause)}` }),
        });
      }).pipe(Effect.ignore({ log: true })),
    ),
  );
  yield* Console.log(`The ${product} client works with the ${other} server.`);
}, Effect.scoped);

const checkWith = Effect.fn("checkWith")(function* (options: {
  readonly programs: Record<Product, Topology.EnvironmentOptions["program"]>;
  readonly features: FeatureRun;
  readonly browser: Browser;
  readonly artifacts: string;
  /** Holds both servers' data and the agents' records. */
  readonly root: string;
}) {
  const { root, features } = options;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const node = yield* HostProcess.ExecutablePath;
  const script = yield* path.fromFileUrl(new URL("./stock-client/agent.ts", import.meta.url));
  const agents = {
    mearcode: path.join(root, "mearcode-agent"),
    stock: path.join(root, "stock-agent"),
  };
  for (const directory of Object.values(agents)) yield* fs.makeDirectory(directory);

  const environment = (product: Product): Topology.EnvironmentOptions => {
    const program = options.programs[product];
    return {
      ...(program === undefined ? {} : { program }),
      baseDir: serverDirectory(path, root, product),
      servesClient: true,
      startLimit: SETUP_LIMIT,
      ...(product === "mearcode" ? { featureFlags: features.featureFlags } : {}),
      settings: {
        ...(product === "mearcode" ? features.settings : {}),
        defaultModelSelection: AGENT,
        // Any other mode lets the agent act without asking.
        defaultRuntimeMode: "approval-required",
        providerInstances: {
          [AGENT.instanceId]: {
            driver: "acpRegistry",
            displayName: "Scripted",
            config: { source: "local", commandPath: node, commandArgs: [script, agents[product]] },
          },
        },
      },
    };
  };
  const { environments: servers, link } = yield* Topology.make({
    mearcode: environment("mearcode"),
    stock: environment("stock"),
  });
  yield* requireFeatures(servers.mearcode, features).pipe(
    within(Duration.millis(STEP_TIMEOUT_MS), "reading the MearCode server's config"),
  );

  yield* Effect.forEach(
    PRODUCTS,
    Effect.fnUntraced(
      function* (product) {
        const server = servers[product];
        yield* server.cli(["project", "add", server.workspace, "--title", `Project on ${product}`]);
        const start = ["thread", "start", server.workspace, "check:say opened"];
        const model = ["--provider", AGENT.instanceId, "--model", AGENT.model];
        yield* server.cli([...start, "--title", threadTitle(product), ...model, "--wait"]).pipe(
          // The agent's models are known only once the server has asked it for them.
          Effect.retry({
            schedule: Schedule.spaced("250 millis"),
            times: 40,
            while: (error) => error.message.includes("is not advertised by provider"),
          }),
        );
      },
      (effect, product) =>
        within(SETUP_LIMIT, `starting a thread on the ${product} server`)(effect),
    ),
    { concurrency: "unbounded", discard: true },
  );
  const { browser, artifacts } = options;
  // Both directions finish, so that one failure does not hide what the other would have shown.
  const [, failures] = yield* Effect.partition(
    PRODUCTS,
    (product) => driveClient({ servers, agents, link, browser, artifacts }, product),
    { concurrency: "unbounded" },
  );
  if (failures.length > 0) {
    return yield* new StockClientCheckError({
      message: failures.map(({ message }) => message).join("\n\n"),
    });
  }
}, Effect.scoped);

const serverDirectory = (path: Path.Path, root: string, product: Product) =>
  path.join(root, `${product}-server`);

/** Runs `checkWith` and keeps both servers' logs if it fails, however far it came. */
const checkKeepingLogs = Effect.fn("checkKeepingLogs")(function* (
  options: Omit<Parameters<typeof checkWith>[0], "root">,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "stock-client-" });
  yield* checkWith({ ...options, root }).pipe(
    Effect.tapCause(() =>
      Effect.gen(function* () {
        for (const product of PRODUCTS) {
          const logs = path.join(serverDirectory(path, root, product), "userdata", "logs");
          if (!(yield* fs.exists(logs))) continue;
          yield* fs.makeDirectory(options.artifacts, { recursive: true });
          yield* fs.copy(logs, path.join(options.artifacts, `${product}-logs`), {
            overwrite: true,
          });
        }
      }).pipe(Effect.ignore({ log: true })),
    ),
  );
}, Effect.scoped);

const check = Effect.fn("stockClientCheck")(function* (input: {
  readonly release: "pinned" | "newest";
  readonly features: Option.Option<"on" | "off">;
  readonly mearcode: Option.Option<string>;
  readonly artifacts: string;
}) {
  const path = yield* Path.Path;
  const runs = Option.match(input.features, {
    onNone: () => [...featureRuns("off"), ...featureRuns("on")],
    onSome: featureRuns,
  });
  // Also when only the runs with the features off are asked for: it needs no server.
  yield* requireEveryFlag(featureRuns("on"));
  const repository = yield* path.fromFileUrl(new URL("..", import.meta.url));
  const target = yield* hostTarget;
  const archive = yield* input.release === "pinned" ? pinnedArchive(target) : newestArchive(target);
  const stock = yield* unpackedRelease(path.join(repository, ".stock-release"), archive);
  const mearcode = Option.map(input.mearcode, (executable) => [path.resolve(executable)] as const);
  const browser = yield* Effect.acquireRelease(
    Effect.promise(() => chromium.launch()),
    (launched) => Effect.promise(() => launched.close()),
  );
  for (const features of runs) {
    yield* Console.log(`With ${archive.tag} and every optional feature ${features.name}:`);
    yield* checkKeepingLogs({
      programs: { mearcode: Option.getOrUndefined(mearcode), stock: [stock] },
      features,
      browser,
      artifacts: path.resolve(input.artifacts, `features-${features.name}`),
    });
  }
}, Effect.scoped);

const command = Command.make(
  "stock-client-check",
  {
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
    artifacts: Flag.String("artifacts-dir").pipe(
      Flag.withDescription("Where a failed run leaves its screenshots and the servers' logs."),
      Flag.withDefault("stock-client-check"),
    ),
  },
  check,
).pipe(
  Command.withDescription("Drive each product's web client against the other product's server."),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide([NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer]),
    NodeRuntime.runMain,
  );
}
