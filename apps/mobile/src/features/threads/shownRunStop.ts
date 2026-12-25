import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { RunId } from "@t3tools/contracts/baseSchemas";

/** The Stop for the run on screen, or null when it is no longer the run the person confirmed. */
export function shownRunStop(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "id">,
  shownRunId: RunId | null,
  confirmedRunId: RunId | null,
) {
  if (shownRunId === null || (confirmedRunId !== null && confirmedRunId !== shownRunId))
    return null;
  return {
    environmentId: thread.environmentId,
    input: { threadId: thread.id, runId: shownRunId },
  };
}
