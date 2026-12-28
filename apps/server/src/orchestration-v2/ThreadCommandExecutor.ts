import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";

/** How long a Force stop's reply, and then the stopped run's checkpoint, waits for the agent to end. */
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
  const agentEnds = new Map<ThreadId, Set<Deferred.Deferred<void>>>();
  return ThreadCommandExecutor.of({
    ...(yield* KeyedLock.make<ThreadId>()),
    withDeletionLock: Effect.fn("ThreadCommandExecutor.withDeletionLock")(function* <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ) {
      return yield* deletion.withPermit(effect);
    }),
    holdUntilAgentEnds: (threadId) =>
      Effect.sync(() => {
        const ended = Deferred.makeUnsafe<void>();
        const holds = agentEnds.get(threadId) ?? new Set<Deferred.Deferred<void>>();
        agentEnds.set(threadId, holds.add(ended));
        return Effect.suspend(() => {
          holds.delete(ended);
          if (holds.size === 0 && agentEnds.get(threadId) === holds) agentEnds.delete(threadId);
          return Effect.asVoid(Deferred.succeed(ended, undefined));
        });
      }),
    awaitAgentEnd: Effect.fn("ThreadCommandExecutor.awaitAgentEnd")(function* (threadId) {
      yield* Effect.forEach(
        [...(agentEnds.get(threadId) ?? [])],
        (ended) => Deferred.await(ended),
        {
          concurrency: "unbounded",
          discard: true,
        },
      ).pipe(Effect.timeoutOption(FORCE_STOP_RELEASE_WAIT));
    }),
  });
});

export const layer = Layer.effect(ThreadCommandExecutor, make);
