import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Atom from "effect/reactivity/Atom";

import * as EnvironmentThreads from "../../src/state/environmentThreads.ts";
import type { EnvironmentThreadShell } from "../../src/state/models.ts";
import {
  createThreadPageSaverAtom,
  type ThreadPageLimits,
} from "../../src/state/threadPageSaver.ts";
import { doStep } from "./Actors.ts";
import {
  createStoryStore,
  makeAtomRuntime,
  type ClientStoryState,
  type HostRef,
  type StoryStep,
} from "./Runner.ts";

interface Handled extends ScopedThreadRef {
  readonly result: EnvironmentThreads.SaveLatestPageResult["_tag"];
}

const store = createStoryStore((): { handled?: Queue.Queue<Handled> } => ({}));

export const ThreadPages = {
  /** Starts saving the pages of the threads that `rows` lists, as an app does at launch. */
  start: (
    rows: ReadonlyArray<EnvironmentThreadShell>,
    options: { readonly limits?: ThreadPageLimits } = {},
  ): StoryStep =>
    doStep(`list ${rows.length} threads and save their pages`, (state: ClientStoryState) =>
      Effect.gen(function* () {
        const handled = yield* Queue.unbounded<Handled>();
        store.get(state).handled = handled;
        const layerObserved = Layer.effect(
          EnvironmentThreads.EnvironmentThreads,
          Effect.map(EnvironmentThreads.EnvironmentThreads, (threads) => ({
            ...threads,
            saveLatestPage: (
              ref: ScopedThreadRef,
              saveOptions?: EnvironmentThreads.SaveLatestPageOptions,
            ) =>
              threads
                .saveLatestPage(ref, saveOptions)
                .pipe(
                  Effect.tap((result) => Queue.offer(handled, { ...ref, result: result._tag })),
                ),
          })),
        );
        const saver = createThreadPageSaverAtom({
          runtime: yield* makeAtomRuntime(state, layerObserved),
          threadsAtom: Atom.make(rows),
          allThreadsAtom: Atom.make(rows),
          aheadAtom: Atom.make(true),
          shellStatusAtom: () => Atom.make("live" as const),
          requestLoadingAtom: () => Atom.make(false),
          unsentThreadsAtom: Atom.make<ReadonlySet<string>>(new Set<string>()),
          ...(options.limits === undefined ? {} : { limits: options.limits }),
        });
        const stop = state.atomRegistry.mount(saver);
        yield* Effect.addFinalizer(() => Effect.sync(stop));
      }),
    ),

  /** Waits until the machine's page of `id` could not be had. */
  awaitUnavailable: (box: HostRef, id: string): StoryStep =>
    doStep(`${id} could not be had`, (state: ClientStoryState) =>
      Effect.gen(function* () {
        const { handled } = store.get(state);
        if (handled === undefined) throw new Error("ThreadPages.start has not run");
        expect(yield* Queue.take(handled)).toEqual({
          environmentId: box.environmentId,
          threadId: id,
          result: "unavailable",
        });
      }),
    ),

  /** Waits until this many more pages were asked for, and expects each machine's in this order. */
  awaitSaved: (
    ...expected: ReadonlyArray<readonly [box: HostRef, ...ids: ReadonlyArray<string>]>
  ): StoryStep =>
    doStep("the listed threads were saved", (state: ClientStoryState) =>
      Effect.gen(function* () {
        const { handled } = store.get(state);
        if (handled === undefined) throw new Error("ThreadPages.start has not run");
        const count = expected.reduce((sum, [, ...ids]) => sum + ids.length, 0);
        const saved = yield* Effect.forEach(Array.from({ length: count }), () =>
          Queue.take(handled),
        );
        for (const [box, ...ids] of expected) {
          expect(
            saved
              .filter(({ environmentId }) => environmentId === box.environmentId)
              .map(({ threadId, result }) => `${threadId} ${result}`),
          ).toEqual(ids.map((id) => `${id} saved`));
        }
      }),
    ),
};
