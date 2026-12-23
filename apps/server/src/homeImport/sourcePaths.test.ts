// oxlint-disable effecttsgo/node-builtin-import -- Builds a temporary home with a symlink.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterAll, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import { makeSourcePaths } from "./sourcePaths.ts";

const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "source-paths-"));
const home = NodePath.join(root, ".t3");
NodeFS.mkdirSync(home);
NodeFS.mkdirSync(NodePath.join(root, "elsewhere"));
NodeFS.symlinkSync(NodePath.join(root, "elsewhere"), NodePath.join(home, "scratch"), "junction");
afterAll(() => NodeFS.rmSync(root, { recursive: true, force: true }));

it.effect("counts a folder reached through a link out of the source home as inside it", () =>
  Effect.gen(function* () {
    const paths = makeSourcePaths({
      path: yield* Path.Path,
      sourceHomes: [home],
      destinationHome: NodePath.join(root, ".fork"),
      homeDirectory: root,
      worktreeDirectories: [],
    });
    const linked = NodePath.join(home, "scratch", "project");
    expect(paths.inside(linked)).toBe(true);
    expect(paths.detach(linked)).toBe(NodePath.join(root, ".fork", "scratch", "project"));
    expect(paths.inside(NodePath.join(root, "other"))).toBe(false);
  }).pipe(Effect.provide(NodeServices.layer)),
);
