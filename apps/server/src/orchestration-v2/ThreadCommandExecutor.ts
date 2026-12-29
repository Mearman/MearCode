import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";

import * as KeyedHolds from "./KeyedHolds.ts";

/**
 * The thread whose lock the current work took. A fiber forked under the lock inherits this and can
 * outlive it, so the lock is held only while `activeKeys` has the thread too.
 */
export const HeldThreadLock = Context.Reference<ThreadId | undefined>(
  "t3/orchestration-v2/HeldThreadLock",
  { defaultValue: () => undefined },
);

/**
 * How long a Force stop's reply, the stopped run's checkpoint and the thread's next turn each wait
 * for the agent to end.
 */
export const FORCE_STOP_RELEASE_WAIT = "10 seconds";

export class ThreadCommandExecutor extends Context.Service<
  ThreadCommandExecutor,
  KeyedLock.KeyedLock<ThreadId> & {
    /**
     * One thread deletion plans and commits at a time: each decides what its deleted fork
     * sources keep for the forks still alive. A fork takes it too, as it can add to what is kept.
     * Take it before any thread lock.
     */
    readonly withDeletionLock: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    /**
     * Makes `awaitAgentEnd` wait for this thread until the returned effect runs, which may happen
     * more than once. Holds of one thread are independent. Take it under the thread's lock.
     */
    readonly holdUntilAgentEnds: (threadId: ThreadId) => Effect.Effect<Effect.Effect<void>>;
    /**
     * Waits, for at most `FORCE_STOP_RELEASE_WAIT`, until the agents that Force stops are ending
     * have ended. Never call it under the thread's lock: ending a session can need that.
     */
    readonly awaitAgentEnd: (threadId: ThreadId) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/ThreadCommandExecutor") {}

export const make = Effect.gen(function* () {
  const deletion = yield* Semaphore.make(1);
  const locks = yield* KeyedLock.make<ThreadId>();
  const withLock: typeof locks.withLock = (threadId, effect) =>
    locks.withLock(threadId, Effect.provideService(effect, HeldThreadLock, threadId));
  const agentEnds = KeyedHolds.make<ThreadId>();
  return ThreadCommandExecutor.of({
    activeKeys: locks.activeKeys,
    withLock,
    withDeletionLock: Effect.fn("ThreadCommandExecutor.withDeletionLock")(function* <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ) {
      return yield* deletion.withPermit(effect);
    }),
    holdUntilAgentEnds: agentEnds.hold,
    awaitAgentEnd: Effect.fn("ThreadCommandExecutor.awaitAgentEnd")(function* (threadId) {
      yield* agentEnds.awaitReleased(threadId).pipe(Effect.timeoutOption(FORCE_STOP_RELEASE_WAIT));
    }),
  });
});

export const layer = Layer.effect(ThreadCommandExecutor, make);
