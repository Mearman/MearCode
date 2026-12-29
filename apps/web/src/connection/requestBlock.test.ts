import { requestBlockTarget } from "@t3tools/client-runtime/rpc";
import type { DesktopBridge } from "@t3tools/contracts/ipc";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { readBlockedRequest } from "./requestBlock.ts";

const LAN = "http://192.168.1.20:3773";
const chromeOnMac = { os: "macOS", browser: "Chrome" } as const;

const browserPage = (origin: string, permissions: Readonly<Record<string, string>> = {}) => ({
  location: { origin },
  navigator: {
    permissions: {
      query: ({ name }: PermissionDescriptor) =>
        permissions[name] === undefined
          ? Promise.reject(new TypeError("unknown permission"))
          : Promise.resolve({ state: permissions[name] }),
    },
  },
});

describe("readBlockedRequest", () => {
  it.effect("blames nothing for the address that served the page", () =>
    Effect.gen(function* () {
      const denied = { "local-network": "denied" };
      for (const origin of [LAN, "https://192.168.1.20:3773"]) {
        const target = requestBlockTarget(`${origin}/api`)!;
        expect(
          yield* readBlockedRequest(target, chromeOnMac, browserPage(origin, denied)),
        ).toBeNull();
      }
    }),
  );

  it.effect("reads the browser's permission by either of its names", () =>
    Effect.gen(function* () {
      const target = requestBlockTarget(LAN)!;
      const windows = { os: "Windows", browser: "Chrome" } as const;
      const read = (permissions: Readonly<Record<string, string>>) =>
        readBlockedRequest(target, windows, browserPage("https://app.example.test", permissions));
      expect(yield* read({ "local-network": "denied" })).toBe("local_network_browser");
      expect(yield* read({ "local-network-access": "denied" })).toBe("local_network_browser");
      expect(yield* read({ "local-network": "granted" })).toBeNull();
      expect(yield* read({})).toBeNull();
    }),
  );

  it.effect("guesses at macOS only for a browser that it asks about", () =>
    Effect.gen(function* () {
      const target = requestBlockTarget(LAN)!;
      const page = browserPage("http://192.168.1.30:3773");
      expect(yield* readBlockedRequest(target, chromeOnMac, page)).toBe("local_network_browser");
      const safari = { os: "macOS", browser: "Safari" } as const;
      expect(yield* readBlockedRequest(target, safari, page)).toBeNull();
    }),
  );

  it.effect("asks the desktop app, and names nothing in a version that cannot answer", () =>
    Effect.gen(function* () {
      const target = requestBlockTarget(LAN)!;
      const read = (desktopBridge: Pick<DesktopBridge, "readRequestBlock">) =>
        readBlockedRequest(target, chromeOnMac, { ...browserPage("t3code://app"), desktopBridge });
      expect(yield* read({ readRequestBlock: async () => "certificate" })).toBe(
        "certificate_untrusted",
      );
      expect(yield* read({ readRequestBlock: async () => "local-network" })).toBe(
        "local_network_macos",
      );
      expect(yield* read({ readRequestBlock: async () => null })).toBeNull();
      expect(yield* read({})).toBeNull();
    }),
  );
});
