import type { ScheduledTask, ScheduledTaskSkipReason } from "@t3tools/contracts/scheduledTask";
import { msg, type M } from "gt-i18n";

const SKIPPED_BECAUSE: Record<ScheduledTaskSkipReason, string> = {
  next_run_due: msg(
    "The previous run was skipped: it was still waiting in the thread when the next one was due.",
  ),
};

/** Why the run before the task's latest one never started, or null when it was not skipped. */
export function scheduledTaskSkippedRunNote(
  task: Pick<ScheduledTask, "lastSkippedRun">,
  resolve: M,
): string | null {
  if (task.lastSkippedRun === undefined) return null;
  const { reason } = task.lastSkippedRun;
  return resolve(
    reason === "next_run_due" ? SKIPPED_BECAUSE[reason] : msg("The previous run was skipped."),
  );
}
