import { describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rule = createOxlintRuleHarness("t3code/no-collapsed-nitro-scroll-view", {
  filename: "apps/mobile-nitro/src/features/thread/Example.tsx",
});

describe("t3code/no-collapsed-nitro-scroll-view", () => {
  rule.valid(
    "allows a height with a flex, and a scroll view that fills its parent",
    `
      const row = <ScrollView layout={{ flex: undefined, flexDirection: "row", height: 34 }} />;
      const inRow = <ScrollView layout={{ flex: 1, flexDirection: "row", height: 28 }} />;
      const page = <ScrollView layout={{ paddingTop: 8 }} />;
      const spread = <ScrollView layout={{ ...layout, height: 160 }} />;
      const view = <View layout={{ height: 34 }} />;
    `,
  );

  rule.invalid(
    "reports a height the default flex ignores",
    `const row = <ScrollView layout={{ flexDirection: "row", height: 34 }} />;`,
  );
});
