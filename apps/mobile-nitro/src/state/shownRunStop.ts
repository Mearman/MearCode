import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";

/** The Stop for the run on screen. */
export function shownRunStop(
  ref: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
  runId: RunId,
) {
  return { environmentId: ref.environmentId, input: { threadId: ref.threadId, runId } };
}
