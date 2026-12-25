// oxlint-disable effecttsgo/node-builtin-import -- Resolves modules of another checkout, which takes Node's own resolver.
/** Loads a root's schema from one side's `packages/contracts`, on that side's copy of Effect. */
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import type * as Schema from "effect/Schema";

import type { Side } from "./check.ts";
import type { Root } from "./roots.ts";

export async function loadSide(contracts: string, root: Root): Promise<Side> {
  const resolve = NodeModule.createRequire(NodePath.join(contracts, "package.json")).resolve;
  const schema = (await import(
    NodeURL.pathToFileURL(resolve("effect/Schema")).href
  )) as typeof Schema;
  const module = (await import(
    NodeURL.pathToFileURL(NodePath.join(contracts, "src", `${root.module}.ts`)).href
  )) as Record<string, Schema.Top | undefined>;
  const exports = root.exports.map((name) => {
    const found = module[name];
    if (found === undefined) {
      throw new Error(`${contracts} exports no ${name} from ${root.module}.ts`);
    }
    return found;
  });
  return { Schema: schema, root: root.compose?.(schema, exports) ?? exports[0]! };
}
