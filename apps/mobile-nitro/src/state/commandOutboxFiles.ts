import type { CommandOutboxFiles } from "@t3tools/client-runtime/platform";
import type { T3Platform } from "app-t3platform";

type CacheFiles = Pick<T3Platform, "readCacheFile" | "writeCacheFile" | "removeCacheFiles">;

/** The outbox's files in the app's cache directory. */
export const cacheOutboxFiles = (platform: () => CacheFiles): CommandOutboxFiles => ({
  read: async (name) => (await platform().readCacheFile(name)) ?? null,
  write: (name, text) => platform().writeCacheFile(name, text),
  remove: (name) => platform().removeCacheFiles(name),
});
