import type { ProviderThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";

/**
 * The latest turn with work in `items` on each provider thread but `exceptProviderThreadId`, whose
 * interrupt ends all of that thread's work. Goes by the item's provider turn: native subagent items
 * name the child thread but the parent turn, and interrupting the parent turn reaches the subagent.
 * A session can also work without an open item, on a scheduled wakeup for one: `busyTurns` holds the
 * latest turn of each such thread.
 */
export const latestBackgroundTurns = (input: {
  readonly items: ReadonlyArray<Pick<OrchestrationV2TurnItem, "providerTurnId" | "runId">>;
  readonly turns: ReadonlyArray<OrchestrationV2ProviderTurn>;
  readonly busyTurns: ReadonlyArray<OrchestrationV2ProviderTurn>;
  readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal">>;
  readonly exceptProviderThreadId: ProviderThreadId | undefined;
}): ReadonlyArray<OrchestrationV2ProviderTurn> => {
  const turns = new Map(input.turns.map((turn) => [turn.id, turn]));
  const runOrdinals = new Map(input.runs.map((run) => [run.id, run.ordinal]));
  const latest = new Map<
    ProviderThreadId,
    { readonly turn: OrchestrationV2ProviderTurn; readonly runOrdinal: number }
  >();
  for (const item of input.items) {
    const turn = item.providerTurnId === null ? undefined : turns.get(item.providerTurnId);
    if (turn === undefined || turn.providerThreadId === input.exceptProviderThreadId) continue;
    const runOrdinal = item.runId === null ? -1 : (runOrdinals.get(item.runId) ?? -1);
    const known = latest.get(turn.providerThreadId);
    if (known === undefined || runOrdinal > known.runOrdinal) {
      latest.set(turn.providerThreadId, { turn, runOrdinal });
    }
  }
  for (const turn of input.busyTurns) {
    if (turn.providerThreadId === input.exceptProviderThreadId) continue;
    if (!latest.has(turn.providerThreadId)) {
      latest.set(turn.providerThreadId, { turn, runOrdinal: -1 });
    }
  }
  return [...latest.values()].map(({ turn }) => turn);
};
