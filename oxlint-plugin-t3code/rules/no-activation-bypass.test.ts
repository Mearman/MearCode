import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";
import { assert, describe, it } from "@effect/vitest";

import legacyAllowlist from "../legacy-activation-allowlist.json" with { type: "json" };
import { createOxlintRuleHarness } from "../test/utils.ts";

const ROOT = NodeURL.fileURLToPath(new URL("../../", import.meta.url));
const TRIGGERS =
  /\.(?:metaKey|ctrlKey)\b|\b(?:openChatBeside|openChatInNewTab|openExternal|openLinkedThreadRead|openSideThread|openThreadInNewWindow|popOutThread)\(|window\.open\(|\b(?:navigate|push)\(|<Link\b|destination\(/iu;

const rule = createOxlintRuleHarness("t3code/no-activation-bypass", {
  filename: "apps/web/src/components/Row.tsx",
});

describe("t3code/no-activation-bypass", () => {
  rule.valid(
    "allows handlers that come from a destination, and unrelated routes",
    `
      const handlers = activationHandlers(threadDestination(ref, { open }));
      export const row = <div {...handlers} />;
      router.navigate({ to: "/settings" });
    `,
  );

  rule.invalid("reports reading the platform modifier", `const mod = event.metaKey;`);
  rule.invalid("reports an opener called directly", `openChatInNewTab(ref);`);
  rule.invalid("reports window.open", `window.open(href, "_blank");`);
  rule.invalid(
    "reports navigating to a thread",
    `navigate({ to: "/$environmentId/$threadId", params });`,
  );
  rule.invalid("reports pushing a detail screen", `navigation.push("Thread", params);`);
  rule.invalid(
    "reports a fixed intent in a handler",
    `export const row = <button onClick={() => destination("open")} />;`,
  );
  rule.invalid(
    "reports a bare link to a thread",
    `export const link = <Link to="/$environmentId/$threadId" params={params} />;`,
  );
});

describe("the legacy activation allowlist", () => {
  it("names only files that still have something to migrate", () => {
    const stale = legacyAllowlist.filter((file) => {
      const path = `${ROOT}${file}`;
      return !NodeFS.existsSync(path) || !TRIGGERS.test(NodeFS.readFileSync(path, "utf8"));
    });
    assert.deepStrictEqual(stale, []);
  });
});
