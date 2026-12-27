import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as Scope from "effect/Scope";

import { denialCause, watchDenied } from "../process/blockedPaths.ts";
import { probeWithDeadline } from "../process/probeSlots.ts";

/**
 * Lists `folder` as blocked when the server may not read it, until it may or `inUse` answers false.
 * A folder that does not answer is listed by the probe itself.
 */
export const checkFolderAccess = Effect.fn("folderAccess.checkFolderAccess")(function* (
  folder: string,
  inUse: Effect.Effect<boolean>,
  scope: Scope.Scope,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const stillDenied = (cause: "permission" | "privacy"): Effect.Effect<boolean> =>
    inUse.pipe(
      Effect.flatMap((used) =>
        used
          ? Effect.map(probe, (found) => found === cause || found === "stalled")
          : Effect.succeed(false),
      ),
    );
  // By listing it: macOS privacy protection lets `stat` through.
  const listing = fileSystem.readDirectory(folder).pipe(
    Effect.as("readable" as const),
    Effect.catch((error) => Effect.succeed(denialCause(error, platform) ?? ("readable" as const))),
    // Part of the call, which outlives a caller that stops waiting: a macOS prompt holds it until
    // someone answers, perhaps with a refusal.
    Effect.tap((found) =>
      found === "readable"
        ? Effect.void
        : watchDenied(
            { path: folder, operation: "read-folder", cause: found },
            stillDenied(found),
            scope,
          ),
    ),
  );
  const probe = probeWithDeadline("path", listing, Effect.fail("stalled" as const), folder).pipe(
    Effect.catch((stalled) => Effect.succeed(stalled)),
  );
  yield* probe;
});
