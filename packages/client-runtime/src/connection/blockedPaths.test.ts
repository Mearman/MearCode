import type { ServerBlockedPath, ServerConfig } from "@t3tools/contracts/server";
import { expect, it } from "@effect/vitest";

import { blockedPathNotices } from "./blockedPaths.ts";

const since = "2026-01-01T00:00:00.000Z";
const nowMs = Date.UTC(2026, 0, 1, 0, 5);
const notices = (os: "darwin" | "linux", ...blockedPaths: ReadonlyArray<ServerBlockedPath>) =>
  blockedPathNotices(
    "Mac mini",
    {
      blockedPaths,
      environment: { platform: { os, arch: "arm64" } } as ServerConfig["environment"],
    },
    nowMs,
  );
const at = (cause: ServerBlockedPath["cause"]): ServerBlockedPath => ({
  path: "/work/app",
  operation: "read-folder",
  cause,
  since,
});

it("gives each cause its own fix, by the host's platform", () => {
  const fixes = [
    notices("darwin", at("stalled")),
    notices("linux", at("stalled")),
    notices("linux", at("permission")),
    notices("darwin", at("privacy")),
  ].map(([notice]) => notice!.fix);
  expect(new Set(fixes).size).toBe(4);
  expect(fixes[0]).toContain("macOS prompt");
  expect(fixes[1]).not.toContain("macOS");
  expect(fixes[3]).toContain("Privacy & Security");
});

it("says once that something is blocked when the host withholds the paths", () => {
  const { path: _path, ...hidden } = at("stalled");
  expect(notices("linux", hidden, { ...hidden, operation: "read-secret" })).toEqual([
    {
      key: "hidden",
      title: "T3 Code on Mac mini cannot use a file or folder it needs",
      fix: "Someone with permission to maintain Mac mini can see which one and how to fix it.",
      detail: "Reading a project folder · noticed 5m ago",
    },
  ]);
  expect(notices("linux")).toEqual([]);
});
