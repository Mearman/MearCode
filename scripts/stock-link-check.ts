#!/usr/bin/env node
/**
 * Links this build's server to a published upstream release's server and the reverse, and lets each use the other over the link. No browser takes part. See docs/internals/connectivity/compatibility-and-measurement.md.
 */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as Topology from "../apps/server/testkit/topology/Topology.ts";
import {
  checkFlags,
  keepingLogs,
  requireFeatures,
  resolveCheck,
  scriptedServer,
  serverPlaces,
  SETUP_LIMIT,
  StockCheckError,
  within,
} from "./stock-client/servers.ts";
import type { FeatureRun } from "./stock-client/settings.ts";
import { useLinks } from "./stock-links/journey.ts";
import { makeMachine, sharedRepository, type Machine } from "./stock-links/machine.ts";
import { certificate, tlsFront } from "./stock-links/tlsFront.ts";

type Program = Topology.EnvironmentOptions["program"];

/** Two servers, and which of them links to the other. */
interface Pair {
  readonly programs: { readonly near: Program; readonly far: Program };
  readonly names: { readonly near: string; readonly far: string };
  /** For the near server. */
  readonly features?: FeatureRun;
  readonly bothWays: boolean;
}

const checkPair = Effect.fn("checkPair")(function* (pair: Pair, root: string) {
  const path = yield* Path.Path;
  const { cert } = yield* certificate;
  const server = (side: "near" | "far") =>
    scriptedServer({
      root,
      name: pair.names[side],
      program: pair.programs[side],
      // Its agents may then do whatever a link allows, so that the link is what limits them.
      runtimeMode: "full-access",
      features: side === "near" ? pair.features : undefined,
    }).pipe(
      Effect.map((options) => ({
        ...options,
        label: pair.names[side],
        trustedCertificates: cert,
      })),
    );
  const { environments, link } = yield* Topology.make({
    near: yield* server("near"),
    far: yield* server("far"),
  });
  if (pair.features !== undefined) yield* requireFeatures(environments.near, pair.features);
  const repository = yield* sharedRepository(root);
  const machine = (side: "near" | "far") =>
    makeMachine(
      environments[side],
      serverPlaces(path, root, pair.names[side]).agent,
      repository,
    ).pipe(within(SETUP_LIMIT, `preparing ${pair.names[side]}`));
  const [near, far] = yield* Effect.all([machine("near"), machine("far")], { concurrency: 2 });

  const useFrom = Effect.fn("useFrom")(function* (from: Machine, to: Machine) {
    yield* useLinks(from, to, { name: "tls", url: yield* tlsFront(to.server.origin) });
    // Another port than the server's own, as a forwarded one has.
    const { url } = yield* link(to.server);
    yield* useLinks(from, to, { name: "loopback", url });
    yield* Console.log(`${from.server.name} works over its links to ${to.server.name}.`);
  });
  // Both directions finish, so that one failure does not hide what the other would have shown.
  const [, failures] = yield* Effect.partition(
    [[near, far] as const, ...(pair.bothWays ? [[far, near] as const] : [])],
    ([from, to]) => useFrom(from, to),
    { concurrency: "unbounded" },
  );
  if (failures.length > 0) {
    return yield* new StockCheckError({
      message: failures.map(({ message }) => message).join("\n\n"),
    });
  }
}, Effect.scoped);

const check = Effect.fn("stockLinkCheck")(function* ({
  artifacts: artifactsRoot,
  ...input
}: Parameters<typeof resolveCheck>[0] & { readonly artifacts: string }) {
  const path = yield* Path.Path;
  const { tag, programs, runs } = yield* resolveCheck(input);
  const run = Effect.fn("run")(function* (name: string, pair: Pair) {
    const names = [pair.names.near, pair.names.far];
    yield* keepingLogs(names, path.resolve(artifactsRoot, name), (root) => checkPair(pair, root));
  });
  if (runs.some(({ name }) => name === "off")) {
    // What is expected of MearCode is what two stock servers do, so they are held to it as well.
    yield* Console.log(`Two servers of ${tag}:`);
    yield* run("stock-only", {
      programs: { near: programs.stock, far: programs.stock },
      names: { near: "stock", far: "other-stock" },
      bothWays: false,
    });
  }
  for (const features of runs) {
    yield* Console.log(`MearCode and ${tag}, with every optional feature ${features.name}:`);
    yield* run(`features-${features.name}`, {
      programs: { near: programs.mearcode, far: programs.stock },
      names: { near: "mearcode", far: "stock" },
      features,
      bothWays: true,
    });
  }
}, Effect.scoped);

const command = Command.make(
  "stock-link-check",
  {
    ...checkFlags,
    artifacts: Flag.String("artifacts-dir").pipe(
      Flag.withDescription("Where a failed run leaves the servers' logs."),
      Flag.withDefault("stock-link-check"),
    ),
  },
  check,
).pipe(Command.withDescription("Link each product's server to the other's and use the link."));

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide([NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer]),
    NodeRuntime.runMain,
  );
}
