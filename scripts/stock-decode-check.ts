// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A one-shot CI check; synchronous Node APIs keep it small.
/**
 * Encodes what a MearCode server sends and reads it with the contracts of the upstream release
 * pinned in `stock-decode/pin.json`, so that a value a stock peer would reject fails here.
 */
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as SchemaAST from "effect/SchemaAST";

import { stockContracts } from "./stock-decode/checkout.ts";
import { featureCases, sweep, type Message } from "./stock-decode/compare.ts";
import { EXCEPTIONS } from "./stock-decode/exceptions.ts";
import { coverageProblems, FEATURES } from "./stock-decode/features.ts";
import { loadSide } from "./stock-decode/load.ts";
import { featureNames } from "./stock-decode/names.ts";
import { ROOTS } from "./stock-decode/roots.ts";
import { variants } from "./stock-decode/variants.ts";

const repository = NodeURL.fileURLToPath(new URL("..", import.meta.url));
const ours = NodePath.join(repository, "packages/contracts");
const stock = stockContracts(NodePath.join(repository, ".stock-release"), [
  "vp",
  "install",
  "--ignore-scripts",
  "--no-frozen-lockfile",
]);

const sides = async (name: string) => {
  const root = ROOTS.find((candidate) => candidate.name === name)!;
  return { root: name, ours: await loadSide(ours, root), theirs: await loadSide(stock, root) };
};

const problems = coverageProblems(featureNames());
for (const { name } of ROOTS) {
  const { ours: a, theirs: b } = await sides(name);
  problems.push(...sweep(name, a, b, EXCEPTIONS));
}

const config = await sides("config");
const [sent] = variants(SchemaAST.toType(config.ours.root.ast));
const messages: Message[] = [
  { ...config, part: (value) => value },
  { ...(await sides("descriptor")), part: (value) => value.environment },
];
problems.push(
  ...featureCases(
    { ...(sent as Record<string, unknown>), settings: DEFAULT_SERVER_SETTINGS },
    FEATURES,
    messages,
  ),
);

if (problems.length > 0) {
  console.error(problems.join("\n\n"));
  console.error(`\n${problems.length} problems reading this build with the pinned release.`);
  process.exit(1);
}
console.log(`The pinned release reads all ${ROOTS.length} kinds of message.`);
