import { assert, it } from "@effect/vitest";

import { findUpstreamBranding, rebrandText } from "./rebrand-mearcode.ts";

it("names MearCode except on the lines it is told to keep", () => {
  const upstream = ["T3", "Code"].join(" ");
  assert.strictEqual(
    rebrandText(`Open ${upstream}\nbased on ${upstream}`, (line) => line.startsWith("based on")),
    `Open MearCode\nbased on ${upstream}`,
  );
});

it("finds no upstream branding in the repository's mobile apps or documentation", () => {
  assert.deepStrictEqual(findUpstreamBranding(), []);
});
