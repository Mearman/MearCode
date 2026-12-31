// oxlint-disable effecttsgo/node-builtin-import -- Reads committed asset files.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { staleMearcodeIcons } from "./export-mearcode-icons.ts";
import { BRAND_ASSET_PATHS, MEARCODE_ICON_COMPOSER_PROJECT } from "./lib/brand-assets.ts";

const decodeIconComposerProject = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      groups: Schema.Array(
        Schema.Struct({
          layers: Schema.Array(Schema.Struct({ "image-name": Schema.String })),
        }),
      ),
    }),
  ),
);

it("keeps every committed MearCode icon in step with its logo SVG", async () => {
  assert.deepStrictEqual(await staleMearcodeIcons(), []);
});

// actool fails the whole iOS build on a bundle without icon.json.
it("gives every referenced Icon Composer bundle its icon.json and the art it names", () => {
  const bundles = [
    ...Object.values(BRAND_ASSET_PATHS).filter((path) => path.endsWith(".icon")),
    "apps/mobile-nitro/ios/ReactNitro/AppIcon.icon",
    MEARCODE_ICON_COMPOSER_PROJECT,
  ];
  const missing = bundles.flatMap((bundle) => {
    const directory = NodePath.resolve(import.meta.dirname, "..", bundle);
    const project = NodePath.join(directory, "icon.json");
    if (!NodeFS.existsSync(project)) return [`${bundle}/icon.json`];
    return decodeIconComposerProject(NodeFS.readFileSync(project, "utf8"))
      .groups.flatMap((group) => group.layers)
      .map((layer) => `Assets/${layer["image-name"]}`)
      .filter((asset) => !NodeFS.existsSync(NodePath.join(directory, asset)))
      .map((asset) => `${bundle}/${asset}`);
  });
  assert.deepStrictEqual(missing, []);
});
