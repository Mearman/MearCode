import type { CommandOutboxFiles } from "@t3tools/client-runtime/platform";
import type { T3Platform } from "app-t3platform";

import { readDocumentFileMovedFromCache } from "../platform/documentFile.ts";

type Files = Pick<
  T3Platform,
  "readDocumentFile" | "writeDocumentFile" | "readCacheFile" | "removeCacheFiles"
>;

/** The outbox's own files; it reads and removes others, which older versions kept in the cache. */
const isOwnFile = (name: string) => name.startsWith("command-outbox");

/** The outbox's files in the app's documents directory, which the OS never purges. */
export const documentOutboxFiles = (platform: () => Files): CommandOutboxFiles => ({
  read: async (name) =>
    (await (isOwnFile(name)
      ? readDocumentFileMovedFromCache(platform(), name)
      : platform().readCacheFile(name))) ?? null,
  write: (name, text) => platform().writeDocumentFile(name, text),
  remove: (name) => platform().removeCacheFiles(name),
});
