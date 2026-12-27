import type { ServerBlockedPath, ServerConfig } from "@t3tools/contracts/server";
import { describe, expect, it } from "@effect/vitest";

import { blockedPathNotices } from "./blockedPaths.ts";
import { presentConnectionDiagnosis } from "./diagnosis.ts";
import { AVAILABLE_CONNECTION_STATE, ConnectionTransientError } from "./model.ts";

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
const at = (
  cause: NonNullable<ServerBlockedPath["cause"]>,
  more: Partial<ServerBlockedPath> = {},
): ServerBlockedPath => ({ path: "/work/app", operation: "read-folder", cause, since, ...more });

describe("blockedPathNotices", () => {
  it("gives each cause its own fix, by the host's platform", () => {
    const fixes = [
      notices("darwin", at("stalled")),
      notices("linux", at("stalled")),
      notices("linux", at("permission")),
    ].map(([notice]) => notice!.fix);
    expect(new Set(fixes).size).toBe(3);
    expect(fixes[0]).toContain("macOS prompt");
    expect(fixes[1]).not.toContain("macOS");
  });

  it("names what macOS has to allow for each way the server can be started", () => {
    const fix = (more: Partial<ServerBlockedPath>) =>
      notices("darwin", at("privacy", more))[0]!.fix;
    expect(fix({ startedBy: "desktop" })).toContain("allow T3 Code");
    expect(fix({ startedBy: "terminal" })).toContain("terminal app");
    expect(fix({ startedBy: "ssh" })).toContain("Allow full disk access for remote users");
    expect(fix({ startedBy: "service", program: "/Users/me/mearcode" })).toContain(
      "/Users/me/mearcode",
    );
  });

  it("says that something is blocked, and not what, when the host withholds it", () => {
    expect(notices("linux", { since })).toEqual([
      {
        key: "hidden",
        title: "T3 Code on Mac mini cannot use a file or folder it needs",
        fix: "Someone with permission to maintain Mac mini can see which one and how to fix it.",
        detail: "Noticed 5m ago",
      },
    ]);
    expect(notices("linux")).toEqual([]);
  });

  it("says how many more places are blocked than it lists", () => {
    expect(notices("linux", at("stalled"), { since, more: 5 }).at(-1)!.title).toBe(
      "5 more places on Mac mini are blocked",
    );
  });
});

it("names what was blocked in a diagnosis, in words and only as far as it was told", () => {
  const facts = (...blockedPaths: ReadonlyArray<ServerBlockedPath>) =>
    presentConnectionDiagnosis({
      hostLabel: "Mac mini",
      via: "direct",
      state: {
        ...AVAILABLE_CONNECTION_STATE,
        phase: "backoff",
        lastFailure: new ConnectionTransientError({ reason: "timeout", detail: "No answer." }),
      },
      blockedPaths,
    })!.facts.filter(([label]) => label === "Blocked when last connected");
  expect(facts(at("stalled"), { since, more: 5 })).toEqual([
    ["Blocked when last connected", "/work/app, 5 more"],
  ]);
  expect(facts({ since })).toEqual([["Blocked when last connected", "A file or folder"]]);
  expect(facts()).toEqual([]);
});
