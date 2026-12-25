import { describe, expect, it } from "vite-plus/test";

import { isCommandDecision } from "./CommandRefusal.ts";

const wrapped = (_tag: string, cause?: unknown) => ({
  _tag: "OrchestratorDispatchError",
  cause: { _tag, cause },
});

describe("isCommandDecision", () => {
  it.each(["ProviderSwitchPlanError", "ThreadForkPlanError"])(
    "takes a %s that gives a sentence, however often it is wrapped",
    (tag) => {
      expect(isCommandDecision(wrapped(tag, "Not from here."))).toBe(true);
      expect(isCommandDecision(wrapped(tag, { _tag: tag, cause: "Not from here." }))).toBe(true);
      expect(isCommandDecision(wrapped(tag, { _tag: "ProjectionStoreReadError" }))).toBe(false);
    },
  );

  it("takes a provider instance that is not configured", () => {
    expect(
      isCommandDecision(
        wrapped("OrchestratorProviderAdapterError", {
          _tag: "ProviderAdapterRegistryLookupError",
        }),
      ),
    ).toBe(true);
  });

  it.each(["EventSinkWriteError", "ProjectionStoreReadError", "SqlError", "AnErrorAddedLater"])(
    "leaves a %s to be tried again",
    (tag) => {
      expect(isCommandDecision(wrapped(tag))).toBe(false);
    },
  );
});
