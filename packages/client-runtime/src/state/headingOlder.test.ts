import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  advanceHeadingOlder,
  headingOlderEntries,
  pressHeadingOlder,
  type HeadingOlderRequests,
} from "./headingOlder.ts";
import type { OlderSettledShelfEnvironment } from "./olderSettledThreads.ts";

const environmentId = EnvironmentId.make("e");
const scope = { environmentId, projectIds: [ProjectId.make("p")], groupId: "g" };

const environment = (
  status: OlderSettledShelfEnvironment["pages"]["status"],
): ReadonlyMap<EnvironmentId, OlderSettledShelfEnvironment> =>
  new Map([
    [
      environmentId,
      {
        older: {
          before: "2026-01-03T00:00:00.000Z",
          beforeMs: Date.parse("2026-01-03T00:00:00.000Z"),
          counts: new Map(),
          groupCounts: new Map(),
        },
        pages: {
          reads: [],
          frontier: { settledAt: "2026-01-02T00:00:00.000Z" },
          status,
        },
      },
    ],
  ]);

const advance = (requests: HeadingOlderRequests, listed: number, shelf = environment("ready")) =>
  advanceHeadingOlder({
    requests,
    rows: new Map([["group", { listed, scopes: [scope] }]]),
    environments: () => shelf,
    pageSize: 2,
  });

describe("heading older settled paging", () => {
  const pressed = pressHeadingOlder(new Map(), "group");

  it("turns a press into a target above what the heading lists, then reads its first page", () => {
    const scoped = advance(pressed, 1);
    expect(scoped.get("group")).toMatchObject({ target: 3, handled: 1, scopes: [scope] });
    const paged = advance(scoped, 1);
    expect(paged.get("group")!.pages.get(environmentId)).toBe(1);
    expect(headingOlderEntries(paged, () => true)).toEqual([
      { headingKey: "group", scope, pages: 1 },
    ]);
    expect(headingOlderEntries(paged, () => false)).toEqual([]);
  });

  it("keeps the same requests when nothing changes, so the growth effect settles", () => {
    const scoped = advance(pressed, 1);
    const listedEnough = advance(scoped, 3);
    expect(advance(listedEnough, 3)).toBe(listedEnough);
    const pending = advance(scoped, 1, environment("pending"));
    expect(advance(pending, 1, environment("pending"))).toBe(pending);
  });

  it("stops at a failed page until the row is pressed again", () => {
    const scoped = advance(pressed, 1);
    const failed = advance(scoped, 1, environment("failed"));
    expect(advance(failed, 1, environment("failed"))).toBe(failed);
    const again = advance(pressHeadingOlder(failed, "group"), 1, environment("failed"));
    expect(again.get("group")).toMatchObject({ presses: 2, handled: 2, target: 3 });
  });
});
