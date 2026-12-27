import type {
  ScheduledTaskSkippedRun,
  ScheduledTaskSkipReason,
} from "@t3tools/contracts/scheduledTask";
import { msg, type M } from "gt-i18n";

const SKIPPED_BECAUSE: Record<ScheduledTaskSkipReason, string> = {
  next_run_due: msg(
    "The previous run was skipped: it was still waiting in the thread when the next one was due.",
  ),
  previous_run_waiting: msg(
    "The latest run was skipped: the one before it was still waiting in the thread.",
  ),
};

/** Why a task's latest skipped run never started. */
export function scheduledTaskSkippedRunNote(
  { reason }: ScheduledTaskSkippedRun,
  resolve: M,
): string {
  return resolve(
    reason === "next_run_due" || reason === "previous_run_waiting"
      ? SKIPPED_BECAUSE[reason]
      : msg("A scheduled run was skipped."),
  );
}
