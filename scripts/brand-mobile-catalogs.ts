#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Standalone build script.
/**
 * Re-keys the mobile translation catalogues for a fork's own product name, in the build's checkout
 * only: the bundle plugin renames the English source, and GT keys each entry by a hash of it.
 * Never commit the result.
 */
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { type HashSource, renameCatalog } from "./lib/product-name-transform.ts";

const MOBILE = NodePath.resolve(import.meta.dirname, "../apps/mobile");
const CATALOGS = NodePath.join(MOBILE, "src/i18n/translations");

const name = process.env.T3CODE_DESKTOP_PRODUCT_NAME?.trim();
if (!name) throw new Error("Set T3CODE_DESKTOP_PRODUCT_NAME to the fork's product name.");

// GT's own hash, resolved as the mobile app resolves it.
const fromMobile = NodeModule.createRequire(NodePath.join(MOBILE, "package.json"));
const fromGt = NodeModule.createRequire(fromMobile.resolve("gt-react-native"));
const { hashSource }: { readonly hashSource: HashSource } = await import(
  NodeURL.pathToFileURL(fromGt.resolve("generaltranslation/id")).href
);

const read = (file: string) =>
  JSON.parse(NodeFS.readFileSync(NodePath.join(CATALOGS, file), "utf8"));
const english = read("en.json");
for (const file of NodeFS.readdirSync(CATALOGS).filter((entry) => entry.endsWith(".json"))) {
  const renamed = renameCatalog({ english, translated: read(file), name, hashSource });
  NodeFS.writeFileSync(NodePath.join(CATALOGS, file), `${JSON.stringify(renamed, null, 2)}\n`);
}
console.log(`Re-keyed the mobile catalogues for ${name}.`);
