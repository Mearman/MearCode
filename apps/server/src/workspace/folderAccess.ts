import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import type { Lookups } from "../process/isolatedFiles.ts";
import { probeWithDeadline } from "../process/probeSlots.ts";
import { listEntries } from "./WorkspaceFolders.ts";

/**
 * Reads the names in `folder` and checks that it can be entered. Lists it as blocked while either
 * fails, until it works, the folder is gone or `inUse` answers false. Returns what it read, or
 * undefined without an answer.
 */
export const checkFolderAccess = Effect.fn("folderAccess.checkFolderAccess")(function* (
  folder: string,
  inUse: Effect.Effect<boolean>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  // By listing it: macOS privacy protection lets `stat` through.
  const read = (files: Lookups) =>
    listEntries(files, folder).pipe(
      // A folder that may be listed but not entered shows names whose files cannot be opened.
      Effect.tap(() => (platform === "win32" ? Effect.void : files.stat(`${folder}/.`))),
    );
  return yield* probeWithDeadline(
    "path",
    read(fileSystem),
    Effect.fail("stalled" as const),
    folder,
    { isolated: ({ files }) => read(files), inUse },
  ).pipe(Effect.orElseSucceed(() => undefined));
});
