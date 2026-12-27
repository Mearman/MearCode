import {
  fileCommandOutboxStorage,
  makeCommandOutboxStore,
} from "@t3tools/client-runtime/platform";

import { t3Platform } from "../platform/native.ts";

/** Its own file, so clearing an environment's cache keeps what was not sent. */
export const nitroCommandOutboxStore = makeCommandOutboxStore(
  fileCommandOutboxStorage(
    {
      // Read at once in a cold launch too: the first sync has to add to it before it is applied.
      read: async (name) => (await t3Platform().readCacheFile(name)) ?? null,
      write: (name, text) => t3Platform().writeCacheFile(name, text),
      remove: (name) => t3Platform().removeCacheFiles(name),
    },
    // The system may clear the app's cache directory when it runs out of space.
    "may-be-removed",
  ),
);
