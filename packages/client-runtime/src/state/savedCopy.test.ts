import { describe, expect, it } from "@effect/vitest";
import { mSource } from "gt-i18n";

import { savedCopyHeaderLabel, savedCopyLabel } from "./savedCopy.ts";

const NOW = 1_800_000_000_000;

const label = (input: Partial<Parameters<typeof savedCopyLabel>[0]>) =>
  savedCopyLabel(
    { hasContent: true, connected: false, lastConfirmedAt: NOW, ...input },
    mSource,
    NOW + 5 * 60_000,
  );

describe("savedCopyLabel", () => {
  it("names a disconnected copy with when it was last in step", () => {
    expect(label({})).toBe("Saved copy, last in step 5m ago");
  });

  it("reads a time after the clock as just now", () => {
    expect(label({ lastConfirmedAt: NOW + 6 * 60_000 })).toBe("Saved copy, last in step just now");
  });

  it("still names a copy saved without a time", () => {
    expect(label({ lastConfirmedAt: undefined })).toBe("Saved copy");
  });

  it("says nothing while connected or with nothing to show", () => {
    expect(label({ connected: true })).toBeNull();
    expect(label({ hasContent: false })).toBeNull();
  });
});

describe("savedCopyHeaderLabel", () => {
  it("leads with the age, so a cut-off header still shows it", () => {
    expect(
      savedCopyHeaderLabel(
        { hasContent: true, connected: false, lastConfirmedAt: NOW },
        mSource,
        NOW + 5 * 60_000,
      ),
    ).toBe("5m ago · saved copy");
  });
});
