import { assert, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";

import { decideProviderSessionTransition } from "./ProviderSessionTransitionPolicy.ts";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const base = {
  driver,
  continuationIdentity: { driverKind: driver, continuationKey: "codex:account:one" },
  modelSelection: { instanceId, model: "gpt-5.1-codex" },
  runtimeMode: "full-access" as const,
  interactionMode: "default" as const,
  workspace: "/repo",
};

it("reuses compatible sessions and treats interaction mode as turn-scoped", () => {
  assert.deepEqual(
    decideProviderSessionTransition({
      current: base,
      target: { ...base, interactionMode: "plan", available: true },
    }),
    { type: "reuse" },
  );
});

it("resumes natively on another store only when that store holds the native thread", () => {
  const other = {
    ...base,
    continuationIdentity: { driverKind: driver, continuationKey: "codex:account:two" },
    modelSelection: { ...base.modelSelection, instanceId: ProviderInstanceId.make("codex_two") },
    available: true,
  };
  assert.deepEqual(decideProviderSessionTransition({ current: base, target: other }), {
    type: "create_with_handoff",
  });
  assert.deepEqual(
    decideProviderSessionTransition({
      current: base,
      target: { ...other, holdsNativeThread: true },
    }),
    { type: "restart_and_resume" },
  );
  assert.deepEqual(
    decideProviderSessionTransition({
      current: base,
      target: {
        ...other,
        holdsNativeThread: true,
        continuationIdentity: {
          driverKind: ProviderDriverKind.make("claudeAgent"),
          continuationKey: "x",
        },
      },
    }),
    { type: "create_with_handoff" },
  );
});
