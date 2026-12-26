import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";

/**
 * Whether the current work holds a thread lock. An object, because a fiber forked under the lock
 * inherits this and can outlive it.
 */
export const HeldThreadLock = Context.Reference<{ held: boolean }>(
  "t3/orchestration-v2/HeldThreadLock",
  { defaultValue: () => ({ held: false }) },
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
  return ThreadCommandExecutor.of({
    activeKeys: locks.activeKeys,
    withLock: (threadId, effect) =>
      locks.withLock(
        threadId,
        Effect.suspend(() => {
          const lock = { held: true };
          return effect.pipe(
            Effect.provideService(HeldThreadLock, lock),
            Effect.ensuring(Effect.sync(() => (lock.held = false))),
          );
        }),
      ),
    withDeletionLock: Effect.fn("ThreadCommandExecutor.withDeletionLock")(function* <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ) {
      return yield* deletion.withPermit(effect);
    }),
  });
});

export const layer = Layer.effect(ThreadCommandExecutor, make);
