import type { RunId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2RunStatus,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";

export interface RunFolds {
  readonly expandedRunIds: ReadonlySet<RunId>;
  /** The interrupted run the timeline opened by itself, so only that one closes by itself. */
  readonly autoExpandedRunId: RunId | null;
}

interface LatestRun {
  readonly runId: RunId;
  readonly status: OrchestrationV2RunStatus;
}

export const INITIAL_RUN_FOLDS: RunFolds = {
  expandedRunIds: new Set(),
  autoExpandedRunId: null,
};

export function expandRunFold(folds: RunFolds, runId: RunId): RunFolds {
  if (folds.expandedRunIds.has(runId)) return folds;
  return { ...folds, expandedRunIds: new Set(folds.expandedRunIds).add(runId) };
}

function collapseRunFold(folds: RunFolds, runId: RunId): RunFolds {
  const expandedRunIds = new Set(folds.expandedRunIds);
  expandedRunIds.delete(runId);
  return {
    expandedRunIds,
    autoExpandedRunId: folds.autoExpandedRunId === runId ? null : folds.autoExpandedRunId,
  };
}

export function toggleRunFold(folds: RunFolds, runId: RunId): RunFolds {
  return folds.expandedRunIds.has(runId)
    ? collapseRunFold(folds, runId)
    : expandRunFold(folds, runId);
}

/** An interrupted run opens its fold, and the next run closes it again. Folds the reader opened stay. */
export function runFoldsAfterLatestRunChange(
  folds: RunFolds,
  previous: LatestRun,
  latest: LatestRun,
): RunFolds {
  if (latest.runId !== previous.runId) {
    return folds.autoExpandedRunId === previous.runId
      ? collapseRunFold(folds, previous.runId)
      : folds;
  }
  if (
    previous.status !== "running" ||
    latest.status !== "interrupted" ||
    folds.expandedRunIds.has(latest.runId)
  ) {
    return folds;
  }
  return { ...expandRunFold(folds, latest.runId), autoExpandedRunId: latest.runId };
}

/**
 * The run a Stop row says was stopped, or null for any other row. A request counts without its
 * result: a Stop on a turn that was already cut has nothing to interrupt, so it records no result.
 */
export function stoppedRunId(
  item: Pick<OrchestrationV2TurnItem, "type" | "runId" | "status">,
): RunId | null {
  return (item.type === "run_interrupt_request" || item.type === "run_interrupt_result") &&
    item.status !== "cancelled"
    ? item.runId
    : null;
}

export function stoppedRunIds(
  rows: ReadonlyArray<Pick<OrchestrationV2ProjectedTurnItem, "item">>,
): ReadonlySet<RunId> {
  const runIds = new Set<RunId>();
  for (const { item } of rows) {
    const runId = stoppedRunId(item);
    if (runId !== null) runIds.add(runId);
  }
  return runIds;
}
