import { fileCommandOutboxStorage, makeCommandOutboxStore } from "@t3tools/client-runtime/platform";

import { t3Platform } from "../platform/native.ts";
import { documentOutboxFiles } from "./commandOutboxFiles.ts";
import { canReadNewChat } from "./newChatStorage.ts";

/**
 * Its own file, so clearing an environment's cache keeps what was not sent. Read at once in a cold
 * launch too: the first sync has to add to it before it is applied.
 */
export const nitroCommandOutboxStore = makeCommandOutboxStore(
  fileCommandOutboxStorage(documentOutboxFiles(t3Platform), "kept"),
  canReadNewChat,
);
