import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import exemptions from "../activation-exemptions.json" with { type: "json" };
import { createOxlintRuleHarness } from "../test/utils.ts";

const MODIFIER_READ = /\.(?:metaKey|ctrlKey)\b/u;
const OPENER_CALL =
  /\b(?:openChatBeside|openChatInNewTab|openExternal|openThreadInNewWindow|popOutThread)\(|window\.open\(/u;

const rule = createOxlintRuleHarness("t3code/no-activation-bypass", {
  filename: "apps/web/src/components/Row.tsx",
});

describe("t3code/no-activation-bypass", () => {
  rule.valid(
    "allows handlers that come from a destination, and navigation, which the web app answers",
    `
      const handlers = activationHandlers(threadDestination(ref, { open }));
      export const row = <div {...handlers} />;
      navigate({ to: "/$environmentId/$threadId", params });
      surfaceDestination(ref, () => openExternal(url))(intent);
    `,
  );

  rule.invalid("reports reading the platform modifier", `const mod = event.metaKey;`);
  rule.invalid("reports an opener called directly", `openChatInNewTab(ref);`);
  rule.invalid("reports window.open", `window.open(href, "_blank");`);
  rule.invalid(
    "reports a fixed intent in a handler",
    `export const row = <button onClick={() => destination("open")} />;`,
  );
});

const mobileRule = createOxlintRuleHarness("t3code/no-activation-bypass", {
  filename: "apps/mobile/src/features/Row.tsx",
});

describe("t3code/no-activation-bypass on mobile", () => {
  mobileRule.valid(
    "allows a thread pushed inside a destination, and screens with one way to open",
    `
      threadDestination(ref, () => navigation.push("Thread", params))(pressIntent());
      navigation.push("PullRequest", params);
      navigation.push("Thread", { draft: { requestId } });
    `,
  );

  mobileRule.invalid("reports pushing a thread", `navigation.push("Thread", params);`);
  mobileRule.invalid(
    "reports a push beside a destination rather than inside it",
    `threadDestination(ref, show)(navigation.push("Thread", params));`,
  );
});

const exemptRule = createOxlintRuleHarness("t3code/no-activation-bypass", {
  filename: `apps/web/src/components/Sidebar.tsx`,
});

describe("t3code/no-activation-bypass in a listed file", () => {
  // Sidebar's menu actions call openers; its modifier reads are still held to the resolver.
  exemptRule.valid("excuses what the file is listed for", `openChatInNewTab(ref);`);
  exemptRule.invalid("and nothing else", `const mod = event.metaKey;`);
});

describe("the activation exemptions", () => {
  it.effect("name only files that still need them", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* path.fromFileUrl(new URL("../../", import.meta.url));
      const staleIn = (files: ReadonlyArray<string>, trigger: RegExp) =>
        Effect.filter(files, (file) =>
          fs.readFileString(path.join(root, file)).pipe(
            Effect.map((source) => !trigger.test(source)),
            Effect.orElseSucceed(() => true),
          ),
        );
      assert.deepStrictEqual(yield* staleIn(exemptions.ownModifiers, MODIFIER_READ), []);
      assert.deepStrictEqual(yield* staleIn(exemptions.ownOpeners, OPENER_CALL), []);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
