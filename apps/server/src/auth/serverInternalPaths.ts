import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { boundHostFiles, failStalled, isStalledHostCall } from "../process/boundedFiles.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";

/**
 * Builds a check for the server's own state files, which client file reads do not serve. It fails with
 * a `TimedOut` error when nothing says whether the path leads to one of them.
 */
export const makeIsServerInternalPath = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  return Effect.fn("ServerInternalPaths.isServerInternalPath")(function* (filePath: string) {
    const host = yield* boundHostFiles();
    // Native realpath returns the on-disk letter case, which Effect's keeps as requested.
    const realPath = (value: string) =>
      Effect.promise(() =>
        host
          .realpath(value)
          .catch((error: unknown) => (isStalledHostCall(error) ? undefined : path.resolve(value))),
      );
    const [file, stateDir, secretsDir] = yield* Effect.all(
      [realPath(filePath), realPath(config.stateDir), realPath(config.secretsDir)],
      { concurrency: "unbounded" },
    );
    if (file === undefined || stateDir === undefined || secretsDir === undefined) {
      return yield* failStalled(filePath, "realPath");
    }
    return (
      isWithinRoot(path, file, secretsDir) ||
      (path.dirname(file) === stateDir && path.basename(file).includes(".sqlite")) ||
      // macOS does not resolve `/dev/fd/N` to the open file's path.
      isWithinRoot(path, file, "/dev/fd")
    );
  });
});
