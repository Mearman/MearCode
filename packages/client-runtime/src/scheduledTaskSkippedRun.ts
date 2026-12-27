import type {
  ScheduledTaskSkippedRun,
  ScheduledTaskSkipReason,
} from "@t3tools/contracts/scheduledTask";
import { msg, type M } from "gt-i18n";

const SKIPPED_BECAUSE: Record<ScheduledTaskSkipReason, string> = {
  next_run_due: msg(
    "The previous run was skipped: it was still waiting in the thread when the next one was due.",
  ),
};

/** Why the timed run before a task's latest one never started. */
export function scheduledTaskSkippedRunNote(
  { reason }: ScheduledTaskSkippedRun,
  resolve: M,
): string {
  return resolve(
    reason === "next_run_due" ? SKIPPED_BECAUSE[reason] : msg("The previous run was skipped."),
  );
}
