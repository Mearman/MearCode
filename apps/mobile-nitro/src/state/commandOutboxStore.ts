import { fileCommandOutboxStorage, makeCommandOutboxStore } from "@t3tools/client-runtime/platform";

import { t3Platform } from "../platform/native.ts";
import { cacheOutboxFiles } from "./commandOutboxFiles.ts";
import { canReadNewChat } from "./newChatStorage.ts";

/**
 * Its own file, so clearing an environment's cache keeps what was not sent. Read at once in a cold
 * launch too: the first sync has to add to it before it is applied.
 */
export const nitroCommandOutboxStore = makeCommandOutboxStore(
  // The system may clear the app's cache directory when it runs out of space.
  fileCommandOutboxStorage(cacheOutboxFiles(t3Platform), "may-be-removed"),
  canReadNewChat,
);
