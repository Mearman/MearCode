import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import * as Atom from "effect/reactivity/Atom";

import * as EnvironmentThreads from "../../src/state/environmentThreads.ts";
import { startIdleThreadPageSaver } from "../../src/state/idleThreadPages.ts";
import type { EnvironmentThreadShell } from "../../src/state/models.ts";
import { doStep } from "./Actors.ts";
import type { StoryStep } from "./Runner.ts";

/** Reading a response body takes turns of the host's own queue, which the test clock never holds. */
const drainHost = Effect.gen(function* () {
  for (let turn = 0; turn < 60; turn += 1) {
    yield* Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)));
    yield* Effect.yieldNow;
  }
});

export const ThreadPages = {
  /** Starts saving the pages of the threads that `rows` lists, as an app does at launch. */
  start: (rows: ReadonlyArray<EnvironmentThreadShell>): StoryStep =>
    doStep(`list ${rows.length} threads and save their pages`, (state) =>
      Effect.gen(function* () {
        const threads = Context.get(state.runtimeContext(), EnvironmentThreads.EnvironmentThreads);
        const services = yield* Effect.context<never>();
        const stop = startIdleThreadPageSaver({
          registry: state.atomRegistry,
          threadsAtom: Atom.make(rows),
          save: (ref) => void Effect.runForkWith(services)(threads.saveLatestPage(ref)),
        });
        yield* Effect.addFinalizer(() => Effect.sync(stop));
        yield* drainHost;
      }),
    ),
};
