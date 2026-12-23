import { describe, expect, it } from "vite-plus/test";

import { productIdentity } from "./productIdentity.ts";

describe("productIdentity", () => {
  it("keeps upstream's names for upstream's build", () => {
    expect(productIdentity("T3 Code", false)).toMatchObject({
      homeDirName: ".t3",
      command: "t3",
      linkScheme: "t3code",
      slug: "t3code",
      launchdServiceLabel: "com.t3tools.t3code.service",
      desktopProfile: "t3code-v2",
      desktopDevProfile: "t3code-dev",
      linuxDesktopEntry: "com.t3tools.T3Code",
    });
  });

  it("shares no name between a fork and upstream", () => {
    const upstream = productIdentity("T3 Code", false);
    const fork = productIdentity("MearCode", true);
    for (const key of Object.keys(upstream) as Array<keyof typeof upstream>) {
      expect(fork[key], key).not.toEqual(upstream[key]);
    }
    expect(fork.legacyProfiles).toEqual([]);
  });
});
