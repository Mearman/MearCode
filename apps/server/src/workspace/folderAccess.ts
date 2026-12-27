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
  // By listing it: macOS privacy protection lets `stat` through.
  const refusal = probeWithDeadline(
    "path",
    fileSystem.readDirectory(folder).pipe(
      Effect.as("readable" as const),
      Effect.catch((error) =>
        Effect.succeed(denialCause(error, platform) ?? ("readable" as const)),
      ),
    ),
    Effect.fail("stalled" as const),
    folder,
  ).pipe(Effect.catch((stalled) => Effect.succeed(stalled)));
  const found = yield* refusal;
  if (found === "readable" || found === "stalled") return;
  yield* watchDenied(
    { path: folder, operation: "read-folder", cause: found },
    Effect.gen(function* () {
      return (yield* inUse) && (yield* refusal) !== "readable";
    }),
    scope,
  );
});
