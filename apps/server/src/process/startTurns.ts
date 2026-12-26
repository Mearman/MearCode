// oxlint-disable-next-line effecttsgo/node-builtin-import -- a start waits for a turn of Node's own loop.
import * as NodeTimers from "node:timers";

import * as Effect from "effect/Effect";

let turns = Promise.resolve();

/**
 * Resolves each caller in a later event-loop turn than the caller before it. A native process start
 * blocks the loop, so starts that wait here leave I/O served between any two of them.
 */
export const startTurn = (): Promise<void> =>
  (turns = turns.then(
    () => new Promise<void>((resolve) => void NodeTimers.setImmediate(resolve)),
  ));

/** `startTurn` as an effect. */
export const nextStartTurn: Effect.Effect<void> = Effect.promise(startTurn);
