import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";

/**
 * The thread whose lock the current work took. A fiber forked under the lock inherits this and can
 * outlive it, so the lock is held only while `activeKeys` has the thread too.
 */
export const HeldThreadLock = Context.Reference<ThreadId | undefined>(
  "t3/orchestration-v2/HeldThreadLock",
  { defaultValue: () => undefined },
);

export class ThreadCommandExecutor extends Context.Service<
  ThreadCommandExecutor,
  KeyedLock.KeyedLock<ThreadId> & {
    /**
     * One thread deletion plans and commits at a time: each decides what its deleted fork
     * sources keep for the forks still alive. A fork takes it too, as it can add to what is kept.
     * Take it before any thread lock.
     */
    readonly withDeletionLock: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  }
>()("t3/orchestration-v2/ThreadCommandExecutor") {}

export const make = Effect.gen(function* () {
  const deletion = yield* Semaphore.make(1);
  const locks = yield* KeyedLock.make<ThreadId>();
  const withLock: typeof locks.withLock = (threadId, effect) =>
    locks.withLock(threadId, Effect.provideService(effect, HeldThreadLock, threadId));
  return ThreadCommandExecutor.of({
    activeKeys: locks.activeKeys,
    withLock,
    withDeletionLock: Effect.fn("ThreadCommandExecutor.withDeletionLock")(function* <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ) {
      return yield* deletion.withPermit(effect);
    }),
  });
});

export const layer = Layer.effect(ThreadCommandExecutor, make);
