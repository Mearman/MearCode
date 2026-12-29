import { seenThread, shownForMessage } from "@t3tools/client-runtime/state/stored-messages";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { scopedThreadKey } from "../lib/scopedEntities";
import { appAtomRegistry } from "./atom-registry";
import { threadOutboxManager } from "./thread-outbox";
import type { QueuedThreadMessage } from "./thread-outbox-model";
import { threadEnvironment } from "./threads";

/** The thread as the server described it last, or undefined where the list leaves it out. */
export const readThreadRow = ({ environmentId, threadId }: ScopedThreadRef) =>
  appAtomRegistry
    .get(threadEnvironment.snapshotAtom(environmentId))
    ?.threads.find(({ id }) => id === threadId);

/** What a message written now has to keep of its thread. */
export function seenForMessage(ref: ScopedThreadRef): Pick<QueuedThreadMessage, "seen" | "shown"> {
  const row = readThreadRow(ref);
  if (row === undefined) return {};
  const ahead =
    appAtomRegistry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom)[
      scopedThreadKey(ref.environmentId, ref.threadId)
    ] ?? [];
  const { isEmpty, ...always } = shownForMessage(row, []);
  const shown = isEmpty === true && ahead.length === 0 ? { ...always, isEmpty } : always;
  return {
    seen: seenThread(
      row,
      ahead.map(({ commandId }) => commandId),
    ),
    shown: {
      ...shown,
      modesAhead: {
        runtimeModes: ahead.flatMap(({ runtimeMode }) => runtimeMode ?? []),
        interactionModes: ahead.flatMap(({ interactionMode }) => interactionMode ?? []),
      },
    },
  };
}
