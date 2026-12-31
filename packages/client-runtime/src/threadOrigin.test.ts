import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { resolveThreadOrigin } from "./threadOrigin.ts";

const environmentId = EnvironmentId.make("local");
const launcherEnvironmentId = EnvironmentId.make("remote");
const threadId = ThreadId.make("launched");
const launcherId = ThreadId.make("launcher");
const launchedFrom = {
  environmentId: launcherEnvironmentId,
  threadId: launcherId,
  title: "Archived launcher",
};

it("resolves a top-level launch as provenance across environments", () => {
  expect(
    resolveThreadOrigin(
      {
        lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
        forkedFrom: null,
        launchedFrom,
      },
      environmentId,
    ),
  ).toEqual({
    kind: "launched",
    ref: { environmentId: launcherEnvironmentId, threadId: launcherId },
    title: "Archived launcher",
  });
});

it("prefers actual subagent lineage over launch provenance", () => {
  const parentId = ThreadId.make("parent");
  expect(
    resolveThreadOrigin(
      {
        lineage: {
          rootThreadId: parentId,
          parentThreadId: parentId,
          relationshipToParent: "subagent",
        },
        forkedFrom: null,
        launchedFrom,
      },
      environmentId,
    ),
  ).toEqual({
    kind: "subagent",
    ref: { environmentId, threadId: parentId },
    title: null,
  });
});
