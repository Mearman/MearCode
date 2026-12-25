import { expect, it } from "@effect/vitest";
import { EnvironmentSupervisor } from "@t3tools/client-runtime/connection";
import { interruptThreadTurn } from "@t3tools/client-runtime/operations";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
} from "@t3tools/contracts/orchestrationV2";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { shownRunStop } from "./shownRunStop.ts";

const environmentId = EnvironmentId.make("env");
const threadId = ThreadId.make("thread");

it.effect("Stop interrupts the run on screen by name and holds the queue", () =>
  Effect.gen(function* () {
    const commands: OrchestrationV2Command[] = [];
    const session = yield* SubscriptionRef.make(
      Option.some({
        client: {
          [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
            Effect.sync(() => {
              commands.push(command);
              return { sequence: 1 };
            }),
        },
        initialConfig: Effect.succeed({ environment: { capabilities: { threadStop: true } } }),
      }),
    );
    const stop = shownRunStop({ environmentId, threadId }, RunId.make("shown"));

    yield* interruptThreadTurn(stop.input).pipe(
      Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, {
        target: { environmentId, label: "Test" },
        session,
      } as unknown as EnvironmentSupervisor.EnvironmentSupervisor["Service"]),
      Effect.provideService(
        SecureRandom.SecureRandom,
        SecureRandom.make((size) => new Uint8Array(size)),
      ),
    );

    expect(commands).toEqual([
      {
        type: "run.interrupt",
        commandId: expect.any(String),
        threadId,
        runId: "shown",
        holdQueue: true,
      },
    ]);
  }),
);
