// oxlint-disable effecttsgo/node-builtin-import -- counts event-loop turns with Node's own queue.
import * as NodeDiagnosticsChannel from "node:diagnostics_channel";
import * as NodeTimers from "node:timers";

import * as Effect from "effect/Effect";

/** The number of the event-loop turn in progress, counted until the scope closes. */
export const countTurns = Effect.gen(function* () {
  let turn = 0;
  let counting = true;
  const count = () => {
    turn++;
    if (counting) NodeTimers.setImmediate(count);
  };
  NodeTimers.setImmediate(count);
  yield* Effect.addFinalizer(() => Effect.sync(() => void (counting = false)));
  return () => turn;
});

/** The turn of each native child process made through `node:child_process` until the scope closes. */
export const recordStartTurns = Effect.gen(function* () {
  const turn = yield* countTurns;
  const startedIn: number[] = [];
  const record = () => void startedIn.push(turn());
  yield* Effect.acquireRelease(
    Effect.sync(() => NodeDiagnosticsChannel.subscribe("child_process", record)),
    () => Effect.sync(() => void NodeDiagnosticsChannel.unsubscribe("child_process", record)),
  );
  return startedIn;
});
