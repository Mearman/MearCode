import type { CommandId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

import { mobileCommandOutboxStore } from "./command-outbox-storage";

/**
 * Stores that the message is about to be sent, with how far the environment was synced. From then on
 * the store adds each run of the server that is reached, so that a later repeat can tell whether the
 * server still has all of that history.
 */
export const markQueuedAttempt = (commandId: CommandId, environmentId: EnvironmentId) =>
  mobileCommandOutboxStore.update((entries) => {
    if (!entries.some((entry) => entry.commandId === commandId && entry.state === "waiting")) {
      return entries;
    }
    const reached = mobileCommandOutboxStore.newestReached(environmentId);
    return entries.map((entry) =>
      entry.commandId === commandId && entry.state === "waiting"
        ? { ...entry, state: "attempted", cursors: reached === undefined ? [] : [reached] }
        : entry,
    );
  });

/** What was reached since the first attempt, or undefined for a message that was never sent. */
export const readQueuedAttempt = (commandId: CommandId) =>
  mobileCommandOutboxStore
    .update((entries) => entries)
    .pipe(
      Effect.map(({ entries }) => {
        const entry = entries.find((candidate) => candidate.commandId === commandId);
        return entry?.state === "attempted" ? entry.cursors : undefined;
      }),
    );
