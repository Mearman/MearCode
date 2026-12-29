import { describe, expect, it } from "vite-plus/test";

import { clientMachine, deviceName } from "./messageDevice.ts";

type Connection = Parameters<typeof clientMachine>[0];

describe("clientMachine", () => {
  const browserHere: Connection = {
    client: { deviceType: "desktop", os: "macOS" },
    ownDesktop: false,
    route: "direct",
    electron: false,
    forwarded: false,
    address: "127.0.0.1",
    hostAddresses: new Set(["127.0.0.1", "192.168.1.10", "100.64.0.1"]),
    hostPlatform: "darwin",
  };

  it.each<[string, Partial<Connection>, ReturnType<typeof clientMachine>]>([
    ["a browser on loopback", {}, "this"],
    ["an older browser on loopback", { route: undefined }, "this"],
    ["the server's own network address", { address: "192.168.1.10" }, "this"],
    ["its own address behind Tailscale Serve", { address: "100.64.0.1", forwarded: true }, "this"],
    ["the desktop app that runs the server", { ownDesktop: true, address: "172.28.0.1" }, "this"],
    ["another machine on the network", { address: "192.168.1.20" }, "other"],
    ["an SSH tunnel, which ends on loopback", { route: "ssh", electron: true }, "other"],
    ["T3 Connect, which the server's own machine can use too", { route: "relay" }, "unknown"],
    [
      "T3 Connect from another system",
      { route: "relay", client: { deviceType: "desktop", os: "Windows" } },
      "other",
    ],
    ["a phone", { client: { deviceType: "mobile", os: "iOS" } }, "other"],
    [
      "a hand-made tunnel from another system",
      { client: { deviceType: "desktop", os: "Windows" } },
      "other",
    ],
    ["a desktop app too old to say it tunnels", { route: undefined, electron: true }, "unknown"],
    ["a proxy that hides the client", { forwarded: true }, "unknown"],
    [
      "Windows reaching a server in WSL",
      { client: { deviceType: "desktop", os: "Windows" }, hostPlatform: "linux" },
      "unknown",
    ],
    ["no address", { address: undefined }, "unknown"],
  ])("places %s", (_connection, over, expected) => {
    expect(clientMachine({ ...browserHere, ...over })).toBe(expected);
  });
});

it.each([
  ["my-laptop.tailnet-name.ts.net", "my-laptop"],
  ["DESKTOP-1", "DESKTOP-1"],
  ["192-168-1-20.lan", undefined],
  ["10.0.0.4", undefined],
  ['evil"name.lan', undefined],
  [undefined, undefined],
])("reads a device name from %s", (hostName, expected) => {
  expect(deviceName(hostName)).toBe(expected);
});
