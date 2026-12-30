#!/usr/bin/env node
/**
 * Drives a published upstream release's web client against this build's server, and this build's web client against that release's server, in a real browser. See docs/internals/connectivity/compatibility-and-measurement.md.
 *
 * This build runs from source and serves `apps/web/dist`, so build the web client first.
 */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { chromium, type Browser } from "playwright-core";

import * as Topology from "../apps/server/testkit/topology/Topology.ts";
import { drive, signIn } from "./stock-client/journey.ts";
import {
  checkFlags,
  keepingLogs,
  pairingCode,
  requireFeatures,
  resolveCheck,
  scriptedServer,
  serverPlaces,
  startThread,
  STEP_LIMIT,
  StockCheckError,
} from "./stock-client/servers.ts";
import { valueAt, type FeatureRun } from "./stock-client/settings.ts";

const PRODUCTS = ["mearcode", "stock"] as const;
type Product = (typeof PRODUCTS)[number];

const STEP_TIMEOUT_MS = Duration.toMillis(STEP_LIMIT);

const threadTitle = (product: Product) => `Thread on ${product}`;

interface Run {
  readonly servers: Record<Product, Topology.TopologyEnvironment>;
  readonly agents: Record<Product, string>;
  readonly link: Effect.Success<ReturnType<typeof Topology.make>>["link"];
  readonly browser: Browser;
  readonly artifacts: string;
  readonly features: FeatureRun;
}

const CLIENT_SETTINGS_KEY = "t3code:client-settings:v1";
const encodeClientSettings = (settings: Record<string, unknown>) => JSON.stringify(settings);
const decodeClientSettings = (stored: string | null): unknown => JSON.parse(stored ?? "{}");

/** One client, served by its own server, against the other product's server. */
const driveClient = Effect.fn("driveClient")(function* (
  { servers, agents, link, browser, artifacts, features }: Run,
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
  const clientSettings = product === "mearcode" ? Object.entries(features.clientSettings) : [];
  if (clientSettings.length > 0) {
    yield* Effect.promise(() =>
      context.addInitScript(
        ([key, settings]) => {
          if (localStorage.getItem(key) === null) localStorage.setItem(key, settings);
        },
        [CLIENT_SETTINGS_KEY, encodeClientSettings(features.clientSettings)] as const,
      ),
    );
  }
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
      step = "keep the client's settings";
      const kept: unknown = decodeClientSettings(
        await page.evaluate((key) => localStorage.getItem(key), CLIENT_SETTINGS_KEY),
      );
      for (const [name, value] of clientSettings) {
        const now = valueAt(kept, [name]);
        if (now !== value) throw new Error(`${name} is ${String(now)}, not ${String(value)}.`);
      }
    },
    catch: (cause) =>
      new StockCheckError({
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
          catch: (cause) => new StockCheckError({ message: `No screenshot: ${String(cause)}` }),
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
  const path = yield* Path.Path;
  const server = (name: Product) =>
    scriptedServer({
      root,
      name,
      program: options.programs[name],
      // Any other mode lets the agent act without asking.
      runtimeMode: "approval-required",
      features: name === "mearcode" ? features : undefined,
    });
  const { environments: servers, link } = yield* Topology.make({
    mearcode: yield* server("mearcode"),
    stock: yield* server("stock"),
  });
  const agents = {
    mearcode: serverPlaces(path, root, "mearcode").agent,
    stock: serverPlaces(path, root, "stock").agent,
  };
  yield* requireFeatures(servers.mearcode, features);

  yield* Effect.forEach(
    PRODUCTS,
    (product) =>
      startThread(
        servers[product],
        {
          project: `Project on ${product}`,
          title: threadTitle(product),
          message: "check:say opened",
        },
        "--wait",
      ),
    { concurrency: "unbounded", discard: true },
  );
  const { browser, artifacts } = options;
  // Both directions finish, so that one failure does not hide what the other would have shown. One at a time: each client lists the thread that the other one works in, whose activity moves the rows.
  const [, failures] = yield* Effect.partition(PRODUCTS, (product) =>
    driveClient({ servers, agents, link, browser, artifacts, features }, product),
  );
  if (failures.length > 0) {
    return yield* new StockCheckError({
      message: failures.map(({ message }) => message).join("\n\n"),
    });
  }
}, Effect.scoped);

const check = Effect.fn("stockClientCheck")(function* ({
  artifacts: artifactsRoot,
  ...input
}: Parameters<typeof resolveCheck>[0] & { readonly artifacts: string }) {
  const path = yield* Path.Path;
  const { tag, programs, runs } = yield* resolveCheck(input);
  const browser = yield* Effect.acquireRelease(
    Effect.promise(() => chromium.launch()),
    (launched) => Effect.promise(() => launched.close()),
  );
  for (const features of runs) {
    yield* Console.log(`With ${tag} and every optional feature ${features.name}:`);
    const artifacts = path.resolve(artifactsRoot, `features-${features.name}`);
    yield* keepingLogs(PRODUCTS, artifacts, (root) =>
      checkWith({ programs, features, browser, artifacts, root }),
    );
  }
}, Effect.scoped);

const command = Command.make(
  "stock-client-check",
  {
    ...checkFlags,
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
