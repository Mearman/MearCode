import { describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rule = createOxlintRuleHarness("t3code/no-raw-link-level");

describe("t3code/no-raw-link-level", () => {
  rule.valid(
    "allows asking whether a link only reads, which no policy changes",
    `export const reads = (link: { access: string }) => link.access === "read-only";`,
  );

  rule.valid(
    "allows an unrelated access value",
    `export const direct = (media: { access: string }) => media.access === "direct";`,
  );

  rule.invalid(
    "reports comparing an origin's level",
    `export const full = (origin?: { access?: string }) => origin?.access === "full-access";`,
  );

  rule.invalid(
    "reports comparing a destructured level",
    `export const lower = (access: string) => "full-access" !== access;`,
  );

  rule.invalid(
    "reports ranking a level",
    `export const above = (link: { access: string }) => runtimeModeRank(link.access) > 1;`,
  );

  rule.invalid(
    "reports switching on a level",
    `export const pick = (link: { access: string }) => { switch (link.access) { default: return 1; } };`,
  );

  rule.invalid(
    "reports the test that ignores the policy",
    `import { linkOriginIsFenced } from "@t3tools/contracts/orchestrationV2";
     export const fenced = linkOriginIsFenced;`,
  );
});
