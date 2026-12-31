import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, describe, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { makeProbeSlots, ProbeDeadline, ProbeSlots } from "../process/probeSlots.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";

const layerTest = Layer.empty.pipe(
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(NodeServices.layer),
);

const makeTempDir = Effect.fn("makeTempDir")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.makeTempDirectoryScoped({
    prefix: "t3code-project-paths-",
  });
});

it.layer(layerTest)("WorkspacePathsLive", (it) => {
  describe("normalizeWorkspaceRoot", () => {
    it.effect("creates missing directories when createIfMissing is enabled", () =>
      Effect.gen(function* () {
        const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
        const fileSystem = yield* FileSystem.FileSystem;
        const cwd = yield* makeTempDir();
        const path = yield* Path.Path;
        const missingPath = path.join(cwd, "nested", "new-project");

        const resolved = yield* workspacePaths.normalizeWorkspaceRoot(missingPath, {
          createIfMissing: true,
        });
        const stat = yield* fileSystem.stat(resolved);

        expect(resolved).toBe(missingPath);
        expect(stat.type).toBe("Directory");
      }),
    );

    it.effect("keeps trailing whitespace in a folder name", () =>
      Effect.gen(function* () {
        const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spaced = path.join(yield* makeTempDir(), "docs ");
        yield* fileSystem.makeDirectory(spaced);

        expect(yield* workspacePaths.normalizeWorkspaceRoot(spaced)).toBe(spaced);
      }),
    );
  });
});

it.effect(
  "fails for a folder the file system never answers for, and does not call it missing",
  () =>
    Effect.gen(function* () {
      const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
      const failure = yield* workspacePaths
        .normalizeWorkspaceRoot("/stalled/project", { createIfMissing: true })
        .pipe(Effect.flip);
      expect(failure._tag).toBe("WorkspaceRootStatFailedError");
    }).pipe(
      Effect.provide(
        WorkspacePaths.layer.pipe(
          Layer.provide(
            Layer.mergeAll(FileSystem.layerNoop({ stat: () => Effect.never }), Path.layer),
          ),
        ),
      ),
      Effect.provideService(ProbeSlots, makeProbeSlots()),
      Effect.provideService(ProbeDeadline, Effect.void),
    ),
);
