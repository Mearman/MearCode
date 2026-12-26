import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { recordStartTurns } from "../process/startTurns.testkit.ts";
import { loadLocalSynthesisModel } from "./localSynthesisWorker.ts";
import { listNativeSpeechGpuDevices, loadNativeSpeechModel } from "./native.ts";

// A module that cannot load ends each worker at once; only when it started matters here.
const moduleUrl = "data:text/javascript,throw new Error()";

it.live.each([
  ["device discovery", () => listNativeSpeechGpuDevices(moduleUrl)],
  [
    "a model load",
    (signal: AbortSignal) => loadNativeSpeechModel("asr.gguf", signal, moduleUrl, "cpu"),
  ],
  [
    "a synthesis model load",
    (signal: AbortSignal) =>
      loadLocalSynthesisModel({
        libraryPath: "/no/library",
        modelPath: "model.gguf",
        backend: "cpu",
        threads: 1,
        signal,
      }),
  ],
] as const)("starts one worker process in each turn for %s", ([, start]) =>
  Effect.gen(function* () {
    const startedIn = yield* recordStartTurns;
    yield* Effect.promise((signal) =>
      Promise.allSettled([start(signal), start(signal), start(signal)]),
    );
    assert.strictEqual(startedIn.length, 3);
    assert.strictEqual(new Set(startedIn).size, 3);
  }).pipe(Effect.scoped),
);
