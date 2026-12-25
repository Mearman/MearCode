// The cases live in `testing/cryptoVectors.ts`. The mobile projects run this file too, and CI runs
// the same cases under Hermes, so a dependency change cannot alter a primitive or a stored hash.
import { describe, expect, it } from "vite-plus/test";

import { resolveDesktopAppControlAddress } from "./desktopAppControl.ts";
import { cryptoVectors } from "./testing/cryptoVectors.ts";

describe("crypto vectors", () => {
  it.each(cryptoVectors)("$name", ({ actual, expected }) => {
    expect(actual()).toBe(expected);
  });

  it("keeps control socket names", () => {
    expect(
      resolveDesktopAppControlAddress({
        stateDir: "/home/user/.t3/userdata",
        platform: "linux",
        tempDir: "/tmp",
        userId: 1000,
        joinPath: (...segments) => segments.join("/"),
      }).address,
    ).toBe("/tmp/t3code-1000/a29d81d75689ca4631c4a816.sock");
  });
});
