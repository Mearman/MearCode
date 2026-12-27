// oxlint-disable effecttsgo/global-timers -- This is the clock that Effect's own timers run on.
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

const realDateNow = Date.now.bind(Date);
const realMonotonicMillis = performance.now.bind(performance);
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const realSetImmediate = globalThis.setImmediate;
/** How far one signal moves the time of a server that loaded `skipTimeOnSignal.ts`. */
export const TIME_SKIP = Duration.seconds(10);
/** What such a server prints once it has moved on. */
export const TIME_SKIPPED = "topology: time skipped";
/** One the server and what it starts do not use, and ignore by default. */
export const SKIP_SIGNAL = "SIGWINCH";

/** What `setTimeout` can hold; a longer delay would fire at once. */
const MAX_TIMER_MILLIS = 2 ** 31 - 1;
/** Turns of the event loop that work started by a timer gets before time moves on. */
const TURNS_PER_TIMER = 5;

/**
 * Time that runs as usual and can also be moved on, firing each timer at the moment it was due and
 * in order. What other processes and the network take still passes in real time.
 */
export const makeSkippableTime = () => {
  let skipped = 0;
  const pending = new Set<SkippableTimeout>();
  const now = () => realMonotonicMillis() + skipped;

  class SkippableTimeout {
    private due: number;
    private handle: NodeJS.Timeout | undefined;
    private keepsProcess = true;
    private readonly run: () => void;
    private readonly delay: number;
    private readonly repeats: boolean;

    constructor(run: () => void, delay: number, repeats: boolean) {
      this.run = run;
      this.delay = Math.max(1, Number.isFinite(delay) ? delay : 1);
      this.repeats = repeats;
      this.due = now() + this.delay;
      this.arm();
    }

    get dueAt() {
      return this.due;
    }

    arm() {
      realClearTimeout(this.handle);
      pending.add(this);
      const wait = Math.max(0, this.due - now());
      this.handle = realSetTimeout(() => this.fire(), Math.min(wait, MAX_TIMER_MILLIS));
      if (!this.keepsProcess) this.handle.unref();
    }

    private fire() {
      if (this.due > now()) return this.arm();
      pending.delete(this);
      if (this.repeats) this.refresh();
      this.run();
    }

    refresh() {
      this.due = now() + this.delay;
      this.arm();
      return this;
    }

    close() {
      realClearTimeout(this.handle);
      pending.delete(this);
      return this;
    }

    ref() {
      this.keepsProcess = true;
      this.handle?.ref();
      return this;
    }

    unref() {
      this.keepsProcess = false;
      this.handle?.unref();
      return this;
    }

    hasRef() {
      return this.keepsProcess;
    }

    [Symbol.dispose]() {
      this.close();
    }
  }

  const settle = async () => {
    for (let turn = 0; turn < TURNS_PER_TIMER; turn += 1) {
      await new Promise<void>((resolve) => realSetImmediate(resolve));
    }
  };
  const moveTo = (time: number) => {
    skipped += Math.max(0, time - now());
    for (const timer of [...pending].toSorted((left, right) => left.dueAt - right.dueAt)) {
      timer.arm();
    }
  };

  return {
    currentTimeMillis: () => Math.floor(realDateNow() + skipped),
    monotonicMillis: now,
    start: (run: () => void, delay: number, repeats = false) =>
      new SkippableTimeout(run, delay, repeats),
    isTimeout: (value: unknown): value is SkippableTimeout => value instanceof SkippableTimeout,
    skip: async (millis: number) => {
      const target = now() + millis;
      while (true) {
        const next = Math.min(...[...pending].map((timer) => timer.dueAt));
        if (next > target) break;
        moveTo(next);
        // One real millisecond is the shortest timer, so what was due has fired after this one.
        await new Promise<void>((resolve) => realSetTimeout(resolve, 2));
        await settle();
      }
      moveTo(target);
      await settle();
    },
  };
};

export type SkippableTime = ReturnType<typeof makeSkippableTime>;

/** An Effect clock that keeps `time`. */
export const clockOf = (time: SkippableTime): Clock.Clock => {
  const millis = time.currentTimeMillis;
  const wallNanos = () => BigInt(millis()) * 1_000_000n;
  const monotonicNanos = () => BigInt(Math.round(time.monotonicMillis() * 1_000_000));
  return {
    currentTimeMillisUnsafe: millis,
    currentTimeMillis: Effect.sync(millis),
    currentTimeNanosUnsafe: wallNanos,
    currentTimeNanos: Effect.sync(wallNanos),
    monotonicTimeNanosUnsafe: monotonicNanos,
    monotonicTimeNanos: Effect.sync(monotonicNanos),
    sleep: (duration) => {
      const millis = Duration.toMillis(duration);
      if (millis <= 0) return Effect.yieldNow;
      if (!Number.isFinite(millis)) return Effect.never;
      return Effect.callback<void>((resume) => {
        const timer = time.start(() => resume(Effect.void), millis);
        return Effect.sync(() => timer.close());
      });
    },
  };
};
