import { describe, expect, it } from "vite-plus/test";

import { readWebDevice, type WebDevice } from "./permissionCheck.logic.ts";

/** A browser that answers "denied" to everything, as Chromium does on an insecure origin. */
const device = (more: Partial<WebDevice> = {}): WebDevice => ({
  isSecureContext: true,
  bridge: undefined,
  localAddresses: ["http://192.168.1.2:3773"],
  notifies: true,
  notificationPermission: () => "denied",
  isMicrophoneDenied: async () => true,
  isLocalNetworkDenied: async () => true,
  ...more,
});

describe("web device permissions", () => {
  it("reports no denial on an insecure origin, and says that they cannot be read", async () => {
    expect(await readWebDevice(device({ isSecureContext: false }))).toEqual({
      denied: [],
      unreadable: "insecure-origin",
    });
  });

  it("lists a browser's local network denial only with a local address saved", async () => {
    expect((await readWebDevice(device())).denied).toContain("local_network_browser");
    expect((await readWebDevice(device({ localAddresses: [] }))).denied).not.toContain(
      "local_network_browser",
    );
  });
});
