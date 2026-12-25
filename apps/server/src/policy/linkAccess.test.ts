import { assert, describe, it } from "@effect/vitest";
import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";

import { fencingLinkOrigin } from "../mcp/linkOrigin.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import { linkAccessHere } from "./linkAccess.ts";

const fullAccessThread = { runtimeMode: "full-access", interactionMode: "default" } as const;

// [recorded level, policy ceiling, level here]
const cases: ReadonlyArray<
  readonly [
    AuthMcpClientAccess | undefined,
    RuntimeMode | undefined,
    AuthMcpClientAccess | undefined,
  ]
> = [
  ["full-access", undefined, "full-access"],
  ["full-access", "full-access", "full-access"],
  ["full-access", "auto", "auto"],
  ["full-access", "auto-accept-edits", "auto-accept-edits"],
  ["full-access", "approval-required", "approval-required"],
  ["auto", undefined, "auto"],
  ["auto", "full-access", "auto"],
  ["approval-required", "auto", "approval-required"],
  ["read-only", "approval-required", "read-only"],
  [undefined, undefined, undefined],
  [undefined, "auto", undefined],
];

describe("linkAccessHere", () => {
  it.each(cases)("a link recorded %s under %s is %s here", (access, ceiling, here) => {
    const origin = {
      sessionId: "session",
      label: "Laptop",
      ...(access === undefined ? {} : { access }),
    };
    const full = here === "full-access";
    assert.strictEqual(linkAccessHere(origin, ceiling), here);
    assert.strictEqual(
      TaskFolders.projectCommandsForLink(origin, ceiling),
      full ? "permitted" : "request-not-permitted",
    );
    assert.strictEqual(
      TaskFolders.projectCommandsForAgent(origin, fullAccessThread, ceiling) === "permitted",
      full,
    );
    assert.strictEqual(
      fencingLinkOrigin({
        scope: { client: undefined, runtimeModeCeiling: ceiling } as never,
        caller: { linkOrigin: origin } as never,
      }),
      full ? undefined : origin,
    );
    // A person here took the thread over, so the link no longer limits it, policy or none.
    assert.strictEqual(linkAccessHere({ ...origin, adopted: true }, ceiling), "full-access");
  });
});
