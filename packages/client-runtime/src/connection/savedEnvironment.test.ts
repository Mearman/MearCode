import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import type { AtomCommandResult } from "../state/runtime.ts";
import { ConnectionBlockedError } from "./model.ts";
import { pairAskingAboutSaved, savedEnvironmentAlert } from "./savedEnvironment.ts";

const claim = {
  environmentId: EnvironmentId.make("vm"),
  label: "Study Box",
  claimedLabel: "Renamed Box",
  address: "https://backend.example.com",
};

/** Refuses the first pairing as a saved machine and accepts the next, keeping what each was given. */
function savedMachine() {
  const answers: Array<object> = [];
  const pair = async (answer: object): Promise<AtomCommandResult<string, unknown>> => {
    answers.push(answer);
    return answers.length > 1
      ? AsyncResult.success("paired")
      : AsyncResult.failure(
          Cause.fail(
            new ConnectionBlockedError({
              reason: "configuration",
              detail: "Already saved",
              savedEnvironment: claim,
            }),
          ),
        );
  };
  return { answers, pair };
}

it.each([
  ["Cancel", null],
  ["Pair again", { expectedEnvironmentId: "vm", replaceRefusedRoutes: true }],
  ["Add as a route", { expectedEnvironmentId: "vm" }],
])(
  "a saved machine's alert button %s decides whether and how pairing repeats",
  async (label, sent) => {
    const { answers, pair } = savedMachine();
    const outcome = await pairAskingAboutSaved(pair, async (asked) => {
      const { message, buttons } = savedEnvironmentAlert(asked);
      expect(message).toContain("https://backend.example.com calls itself Renamed Box");
      return buttons.find((button) => button.label === label)!.choice;
    });
    expect(answers).toEqual(sent === null ? [{}] : [{}, sent]);
    expect(outcome?.result._tag).toBe(sent === null ? undefined : "Success");
  },
);
