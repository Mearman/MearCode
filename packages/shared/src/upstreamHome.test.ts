// oxlint-disable effecttsgo/node-builtin-import -- Builds a temporary home with a symlink.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterAll, describe, expect, it } from "@effect/vitest";

import { isWithinUpstreamHome } from "./upstreamHome.ts";

const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "upstream-home-"));
NodeFS.mkdirSync(NodePath.join(home, ".t3", "userdata"), { recursive: true });
NodeFS.symlinkSync(NodePath.join(home, ".t3"), NodePath.join(home, "link"), "junction");
afterAll(() => NodeFS.rmSync(home, { recursive: true, force: true }));

describe("isWithinUpstreamHome", () => {
  it.each([".t3", ".t3/userdata", ".t3/not-yet-made", "link", "link/userdata", "x/../.t3"])(
    "holds for %s",
    (path) => {
      expect(isWithinUpstreamHome(`${home}/${path}`, home)).toBe(true);
    },
  );

  it.each(["", ".t3-other", ".mearcode", "project/.t3"])("does not hold for '%s'", (path) => {
    expect(isWithinUpstreamHome(NodePath.join(home, path), home)).toBe(false);
  });
});
