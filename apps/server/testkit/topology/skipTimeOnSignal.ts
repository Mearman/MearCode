/** Loaded before a server's own code, so that everything it starts keeps skippable time. */
import * as Duration from "effect/Duration";

import { makeSkippableTime, SKIP_SIGNAL, TIME_SKIP, TIME_SKIPPED } from "./skippableTime.ts";

const time = makeSkippableTime();
const clear =
  (native: (timer: NodeJS.Timeout | string | number | undefined) => void) =>
  // A timer Node made itself, before this ran or for its own modules, still takes the native way.
  (timer: unknown) => {
    if (time.isTimeout(timer)) timer.close();
    else native(timer as NodeJS.Timeout | undefined);
  };
const start =
  (repeats: boolean) =>
  (run: (...args: Array<unknown>) => void, delay = 0, ...args: Array<unknown>) =>
    time.start(() => run(...args), delay, repeats);

Object.assign(globalThis, {
  setTimeout: start(false),
  setInterval: start(true),
  clearTimeout: clear(globalThis.clearTimeout),
  clearInterval: clear(globalThis.clearInterval),
});
Date.now = time.currentTimeMillis;
performance.now = time.monotonicMillis;
process.hrtime.bigint = () => BigInt(Math.round(time.monotonicMillis() * 1_000_000));

process.on(SKIP_SIGNAL, () => {
  void time.skip(Duration.toMillis(TIME_SKIP)).then(() => {
    process.stdout.write(`${TIME_SKIPPED}\n`);
  });
});
