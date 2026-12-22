import * as FileSystem from "effect/FileSystem";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId } from "@t3tools/contracts";
import { it as effectIt } from "@effect/vitest";
import * as NodeNet from "node:net";
import type * as NodeOS from "node:os";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { describe, expect, it } from "vite-plus/test";

import * as ManagedEndpointRuntime from "../cloud/ManagedEndpointRuntime.ts";
import * as ServerConfig from "../config.ts";
import * as DirectEndpoints from "./DirectEndpoints.ts";
import { realInterfaces } from "../mesh/MeshDiscoveryTransport.ts";
import * as PrivateNetworkListener from "./PrivateNetworkListener.ts";
import * as ServerEnvironment from "./ServerEnvironment.ts";
import { resolveBoundEndpoints } from "./DirectEndpoints.ts";
import {
  readIsolatedLinuxBridges,
  readLinuxBridges,
  readUnstableIpv6,
  realInterfaceGroups,
} from "../hostNetworkInterfaces.ts";

const INTERFACES: ReturnType<typeof NodeOS.networkInterfaces> = {
  lo0: [
    {
      address: "127.0.0.1",
      netmask: "255.0.0.0",
      family: "IPv4",
      mac: "00:00:00:00:00:00",
      internal: true,
      cidr: "127.0.0.1/8",
    },
  ],
  en0: [
    {
      address: "192.168.1.10",
      netmask: "255.255.255.0",
      family: "IPv4",
      mac: "aa:bb:cc:dd:ee:ff",
      internal: false,
      cidr: "192.168.1.10/24",
    },
    {
      address: "fe80::1",
      netmask: "ffff:ffff:ffff:ffff::",
      family: "IPv6",
      mac: "aa:bb:cc:dd:ee:ff",
      internal: false,
      cidr: "fe80::1/64",
      scopeid: 4,
    },
  ],
  en1: [
    {
      address: "203.0.113.20",
      netmask: "255.255.255.0",
      family: "IPv4",
      mac: "aa:bb:cc:dd:ee:00",
      internal: false,
      cidr: "203.0.113.20/24",
    },
  ],
  utun4: [
    {
      address: "100.101.102.103",
      netmask: "255.255.255.255",
      family: "IPv4",
      mac: "00:00:00:00:00:00",
      internal: false,
      cidr: "100.101.102.103/32",
    },
    {
      address: "fd7a:115c:a1e0::1",
      netmask: "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
      family: "IPv6",
      mac: "00:00:00:00:00:00",
      internal: false,
      cidr: "fd7a:115c:a1e0::1/128",
      scopeid: 0,
    },
  ],
};

const vpnInterface = (address: string) => [
  {
    address,
    netmask: "255.255.255.255",
    family: "IPv4" as const,
    mac: "00:00:00:00:00:00",
    internal: false,
    cidr: `${address}/32`,
  },
];

const virtualInterface = (address: string, mac = "02:42:ac:11:00:01") => [
  {
    address,
    netmask: "255.255.0.0",
    family: "IPv4" as const,
    mac,
    internal: false,
    cidr: `${address}/16`,
  },
];

describe("resolveBoundEndpoints", () => {
  it("lists every external IPv4 address for a wildcard bind, tagging the tailnet one", () => {
    expect(
      resolveBoundEndpoints({
        platform: "linux",
        host: "0.0.0.0",
        port: 3773,
        interfaces: INTERFACES,
      }),
    ).toEqual([
      { kind: "lan", httpBaseUrl: "http://192.168.1.10:3773/" },
      { kind: "tailnet", httpBaseUrl: "http://100.101.102.103:3773/" },
    ]);
  });

  it("skips container and VM networks, which only this machine reaches", () => {
    const interfaces = {
      ...INTERFACES,
      docker0: virtualInterface("172.17.0.1"),
      "br-3f2a1b4c5d6e": virtualInterface("172.18.0.1"),
      "br-lan": virtualInterface("192.168.10.20", "aa:bb:cc:dd:ee:20"),
      virbr0: virtualInterface("192.168.122.1"),
      "vEthernet (WSL)": virtualInterface("172.24.0.1"),
      bridge100: virtualInterface("192.168.64.1"),
      vmbr0: virtualInterface("192.168.1.20"),
      fhciowner: virtualInterface("10.221.0.1"),
    };
    expect(
      resolveBoundEndpoints({
        platform: "linux",
        host: "0.0.0.0",
        port: 3773,
        interfaces,
        bridges: { isolated: new Set(["fhciowner"]), ports: new Set() },
      }),
    ).toEqual([
      { kind: "lan", httpBaseUrl: "http://192.168.1.10:3773/" },
      { kind: "tailnet", httpBaseUrl: "http://100.101.102.103:3773/" },
      { kind: "lan", httpBaseUrl: "http://192.168.10.20:3773/" },
      { kind: "lan", httpBaseUrl: "http://192.168.1.20:3773/" },
    ]);
  });

  it("skips Kubernetes service and Calico tunnel addresses, which no client reaches", () => {
    const interfaces = {
      ...INTERFACES,
      "kube-ipvs0": [...virtualInterface("10.233.0.1"), ...virtualInterface("10.233.0.3")],
      tunl0: virtualInterface("10.234.5.1", "00:00:00:00:00:00"),
    };
    expect(
      resolveBoundEndpoints({ platform: "linux", host: "0.0.0.0", port: 3773, interfaces }),
    ).toEqual([
      { kind: "lan", httpBaseUrl: "http://192.168.1.10:3773/" },
      { kind: "tailnet", httpBaseUrl: "http://100.101.102.103:3773/" },
    ]);
  });

  it("never reports a public address, which would carry the credential over plain HTTP", () => {
    expect(
      resolveBoundEndpoints({
        platform: "linux",
        host: "203.0.113.20",
        port: 3773,
        interfaces: INTERFACES,
      }),
    ).toEqual([]);
  });

  it("reports only the tailnet address on a cloud VM, whose private network no client shares", () => {
    expect(
      resolveBoundEndpoints({
        platform: "linux",
        host: "0.0.0.0",
        port: 3773,
        interfaces: INTERFACES,
        onCloudVm: true,
      }),
    ).toEqual([{ kind: "tailnet", httpBaseUrl: "http://100.101.102.103:3773/" }]);
  });

  it("reports an explicit bind to Tailscale's IPv6 address as the tailnet route", () => {
    expect(
      resolveBoundEndpoints({
        platform: "linux",
        host: "fd7a:115c:a1e0::1",
        port: 3773,
        interfaces: INTERFACES,
      }),
    ).toEqual([{ kind: "tailnet", httpBaseUrl: "http://[fd7a:115c:a1e0::1]:3773/" }]);
  });

  it("never reports an IPv4-mapped host, which can name the client's own loopback", () => {
    expect(
      resolveBoundEndpoints({
        platform: "linux",
        host: "::ffff:127.0.0.1",
        port: 3773,
        interfaces: INTERFACES,
      }),
    ).toEqual([]);
  });
});

const ipv6Entry = (address: string, mac = "aa:bb:cc:dd:ee:ff", scopeid = 4) => ({
  address,
  netmask: "ffff:ffff:ffff:ffff::",
  family: "IPv6" as const,
  mac,
  internal: false,
  cidr: `${address}/64`,
  scopeid,
});

const WITH_ULA = {
  ...INTERFACES,
  en0: [
    ...(INTERFACES.en0 ?? []),
    ipv6Entry("fd00:1::10"),
    // A global address and a link-local one: neither is announced.
    ipv6Entry("2001:db8::10"),
  ],
};

describe("resolveBoundEndpoints over IPv6", () => {
  const wildcard = { platform: "linux", host: "::", port: 3773 } as const;

  it("lists each interface's own unique-local addresses for a wildcard bind, bracketed", () => {
    const interfaces = {
      ...WITH_ULA,
      en5: [
        {
          address: "10.0.0.7",
          netmask: "255.255.255.0",
          family: "IPv4" as const,
          mac: "aa:bb:cc:dd:ee:05",
          internal: false,
          cidr: "10.0.0.7/24",
        },
        ipv6Entry("fd00:2::7", "aa:bb:cc:dd:ee:05", 6),
      ],
    };
    expect(resolveBoundEndpoints({ ...wildcard, interfaces })).toEqual([
      { kind: "lan", httpBaseUrl: "http://192.168.1.10:3773/" },
      { kind: "tailnet", httpBaseUrl: "http://100.101.102.103:3773/" },
      { kind: "lan", httpBaseUrl: "http://10.0.0.7:3773/" },
      { kind: "lan", httpBaseUrl: "http://[fd00:1::10]:3773/" },
      { kind: "lan", httpBaseUrl: "http://[fd00:2::7]:3773/" },
    ]);
  });

  it("lists no IPv6 address for an IPv4 wildcard bind, which accepts no IPv6 connection", () => {
    const urls = resolveBoundEndpoints({
      platform: "linux",
      host: "0.0.0.0",
      port: 3773,
      interfaces: WITH_ULA,
    }).map((endpoint) => endpoint.httpBaseUrl);
    expect(urls.some((url) => url.includes("["))).toBe(false);
  });

  it("never lists a global, link-local or loopback IPv6 address", () => {
    const urls = resolveBoundEndpoints({ ...wildcard, interfaces: WITH_ULA }).map(
      (endpoint) => endpoint.httpBaseUrl,
    );
    expect(urls).not.toContain("http://[2001:db8::10]:3773/");
    expect(urls.some((url) => url.includes("fe80") || url.includes("[::1]"))).toBe(false);
  });

  it("skips container and VM networks and isolated bridges", () => {
    const interfaces = {
      ...WITH_ULA,
      docker0: [ipv6Entry("fd00:3::1", "02:42:ac:11:00:01")],
      isolated0: [ipv6Entry("fd00:4::1", "02:42:ac:11:00:02")],
      awdl0: [ipv6Entry("fd00:5::1")],
    };
    const urls = resolveBoundEndpoints({
      ...wildcard,
      interfaces,
      bridges: { isolated: new Set(["isolated0"]), ports: new Set() },
    }).map((endpoint) => endpoint.httpBaseUrl);
    expect(urls.filter((url) => url.includes("["))).toEqual(["http://[fd00:1::10]:3773/"]);
  });

  it("skips a tunnel's IPv6 addresses on every platform, and keeps its IPv4 address", () => {
    const interfaces = {
      en0: WITH_ULA.en0,
      tailscale0: [
        ...vpnInterface("100.70.1.2"),
        ipv6Entry("fd7a:115c:a1e0::9", "00:00:00:00:00:00"),
      ],
      tun0: [ipv6Entry("fd00:6::1")],
      corp: [ipv6Entry("fd00:7::1", "00:00:00:00:00:00")],
    };
    for (const platform of ["linux", "darwin", "win32"] as const) {
      const urls = resolveBoundEndpoints({ ...wildcard, platform, interfaces }).map(
        (endpoint) => endpoint.httpBaseUrl,
      );
      expect(urls.filter((url) => url.includes("["))).toEqual(["http://[fd00:1::10]:3773/"]);
      expect(urls).toContain("http://100.70.1.2:3773/");
    }
  });

  it("skips Windows host-only adapters", () => {
    const interfaces = {
      ...WITH_ULA,
      "VirtualBox-Host-Only-Netzwerk": [ipv6Entry("fd00:8::1", "0A:00:27:00:01:01")],
    };
    const urls = resolveBoundEndpoints({ ...wildcard, platform: "win32", interfaces }).map(
      (endpoint) => endpoint.httpBaseUrl,
    );
    expect(urls.filter((url) => url.includes("["))).toEqual(["http://[fd00:1::10]:3773/"]);
  });

  it("reports no unique-local address on a cloud VM, whose private network no client shares", () => {
    expect(resolveBoundEndpoints({ ...wildcard, interfaces: WITH_ULA, onCloudVm: true })).toEqual([
      { kind: "tailnet", httpBaseUrl: "http://100.101.102.103:3773/" },
    ]);
  });

  it("reports an explicit unique-local bind only while an interface holds the address", () => {
    expect(
      resolveBoundEndpoints({ ...wildcard, host: "fd00:1::10", interfaces: WITH_ULA }),
    ).toEqual([{ kind: "lan", httpBaseUrl: "http://[fd00:1::10]:3773/" }]);
    // The address was removed from the interface after the bind was configured.
    expect(
      resolveBoundEndpoints({ ...wildcard, host: "fd00:1::99", interfaces: WITH_ULA }),
    ).toEqual([]);
    // Held only by a tunnel or a container network.
    const held = {
      docker0: [ipv6Entry("fd00:3::1", "02:42:ac:11:00:01")],
      tun0: [ipv6Entry("fd00:6::1")],
    };
    for (const host of ["fd00:3::1", "fd00:6::1"]) {
      expect(resolveBoundEndpoints({ ...wildcard, host, interfaces: held })).toEqual([]);
    }
  });

  it("never reports an explicit global or link-local bind", () => {
    for (const host of ["2001:db8::10", "fe80::1"]) {
      expect(resolveBoundEndpoints({ ...wildcard, host, interfaces: WITH_ULA })).toEqual([]);
    }
  });
});

describe("resolveBoundEndpoints tagging and spelling", () => {
  const raAdvertised = {
    en0: [
      ...(INTERFACES.en0 ?? []).filter((entry) => entry.family === "IPv4"),
      ipv6Entry("fe80::1"),
      // A Router Advertisement put an address in Tailscale's range on the LAN interface.
      ipv6Entry("fd7a:115c:a1e0::abcd"),
    ],
  };

  it("never tags an address on a non-tunnel interface as tailnet, whatever its range", () => {
    for (const host of ["::", "0.0.0.0"]) {
      const endpoints = resolveBoundEndpoints({
        platform: "linux",
        host,
        port: 3773,
        interfaces: raAdvertised,
      });
      expect(endpoints.length).toBeGreaterThan(0);
      expect(endpoints.every((endpoint) => endpoint.kind === "lan")).toBe(true);
    }
    expect(
      resolveBoundEndpoints({
        platform: "linux",
        host: "::",
        port: 3773,
        interfaces: raAdvertised,
        onCloudVm: true,
      }),
    ).toEqual([]);
  });

  it("lists an explicit bind however it is spelt, as the interface spells it", () => {
    for (const host of [
      "FD00:1::10",
      "fd00:1:0::10",
      "fd00:0001::10",
      "fd00:1::10%en0",
      "[fd00:1::10]",
    ]) {
      expect(
        resolveBoundEndpoints({ platform: "linux", host, port: 3773, interfaces: WITH_ULA }),
      ).toEqual([{ kind: "lan", httpBaseUrl: "http://[fd00:1::10]:3773/" }]);
    }
  });

  it("lists nothing for an explicit bind held only by an isolated bridge", () => {
    const interfaces = { isolated0: [ipv6Entry("fd42:1::1", "00:16:3e:00:00:01")] };
    const bridges = { isolated: new Set(["isolated0"]), ports: new Set<string>() };
    expect(
      resolveBoundEndpoints({
        platform: "linux",
        host: "fd42:1::1",
        port: 3773,
        interfaces,
        bridges,
      }),
    ).toEqual([]);
    expect(
      resolveBoundEndpoints({ platform: "linux", host: "fd42:1::1", port: 3773, interfaces }),
    ).toEqual([{ kind: "lan", httpBaseUrl: "http://[fd42:1::1]:3773/" }]);
  });

  it("lists fc00::/8 as well as fd00::/8, treats [::] as a wildcard, and skips internal addresses", () => {
    const interfaces = {
      en0: [ipv6Entry("fc00:1::10")],
      lo1: [{ ...ipv6Entry("fd00:9::1"), internal: true }],
    };
    expect(
      resolveBoundEndpoints({ platform: "linux", host: "[::]", port: 3773, interfaces }),
    ).toEqual([{ kind: "lan", httpBaseUrl: "http://[fc00:1::10]:3773/" }]);
  });

  it("lists no temporary or deprecated address when the kernel flags it", () => {
    const interfaces = {
      en0: [ipv6Entry("fd00:1::10"), ipv6Entry("fd00:1::aaaa"), ipv6Entry("fd00:1::bbbb")],
    };
    expect(
      resolveBoundEndpoints({
        platform: "linux",
        host: "::",
        port: 3773,
        interfaces,
        unstableIpv6: new Set(["fd00:1:0:0:0:0:0:aaaa", "fd00:1:0:0:0:0:0:bbbb"]),
      }),
    ).toEqual([{ kind: "lan", httpBaseUrl: "http://[fd00:1::10]:3773/" }]);
  });

  effectIt.effect("reads the flags from /proc/net/if_inet6", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const file = `${dir}/if_inet6`;
      yield* fs.writeFileString(
        file,
        [
          "fd000001000000000000000000000010 02 40 00 00 en0",
          "fd00000100000000000000000000aaaa 02 40 00 01 en0",
          "fd00000100000000000000000000bbbb 02 40 00 21 en0",
          "fd00000100000000000000000000cccc 02 40 00 40 en0",
          // Deprecated only, and failed duplicate-address detection only.
          "fd00000100000000000000000000dddd 02 40 00 20 en0",
          "fd00000100000000000000000000eeee 02 40 00 08 en0",
          "garbage",
        ].join("\n"),
      );
      const unstable = yield* readUnstableIpv6(file);
      expect([...unstable].toSorted()).toEqual([
        "fd00:1:0:0:0:0:0:aaaa",
        "fd00:1:0:0:0:0:0:bbbb",
        "fd00:1:0:0:0:0:0:cccc",
        "fd00:1:0:0:0:0:0:dddd",
        "fd00:1:0:0:0:0:0:eeee",
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it("lists an explicit upper-case tailnet bind as the tailnet route, and keeps it on a cloud VM", () => {
    const host = "FD7A:115C:A1E0::1";
    for (const onCloudVm of [false, true]) {
      expect(
        resolveBoundEndpoints({
          platform: "linux",
          host,
          port: 3773,
          interfaces: INTERFACES,
          onCloudVm,
        }),
      ).toEqual([{ kind: "tailnet", httpBaseUrl: "http://[fd7a:115c:a1e0::1]:3773/" }]);
    }
  });

  it("lists an explicit IPv4 bind as asked, unlike an IPv6 one that an isolated bridge holds", () => {
    const interfaces = {
      mybr0: [
        {
          address: "10.9.0.1",
          netmask: "255.255.255.0",
          family: "IPv4" as const,
          mac: "aa:bb:cc:00:00:09",
          internal: false,
          cidr: "10.9.0.1/24",
        },
      ],
    };
    const bridges = { isolated: new Set(["mybr0"]), ports: new Set<string>() };
    expect(
      resolveBoundEndpoints({
        platform: "linux",
        host: "10.9.0.1",
        port: 3773,
        interfaces,
        bridges,
      }),
    ).toEqual([{ kind: "lan", httpBaseUrl: "http://10.9.0.1:3773/" }]);
  });

  it("classifies the names of overlay and container networks as virtual on every platform", () => {
    const names = [
      "cilium_host",
      "kube-ipvs0",
      "weave",
      "nebula1",
      "zt5u4abcde",
      "vxlan.calico",
      "geneve0",
      "tunl0",
      "incusbr0",
      "lxcbr0",
      "lxdbr0",
      "vmnet8",
      "flannel.1",
    ];
    for (const platform of ["linux", "darwin", "win32"] as const) {
      const interfaces = Object.fromEntries(names.map((name) => [name, [ipv6Entry("fd00:5::1")]]));
      expect(realInterfaceGroups(interfaces, platform)).toEqual([]);
    }
  });
});

const sysfsFileSystem = (
  files: Readonly<Record<string, string>>,
  directories: Readonly<Record<string, ReadonlyArray<string>>>,
) =>
  Layer.succeed(
    FileSystem.FileSystem,
    FileSystem.makeNoop({
      exists: (path) => Effect.succeed(path in files || path in directories),
      readDirectory: (path) => Effect.succeed([...(directories[path] ?? [])]),
      readFileString: (path) =>
        path in files
          ? Effect.succeed(files[path] ?? "")
          : Effect.fail(new Error("absent") as never),
    }),
  );

describe("DirectEndpoints reads Linux facts for explicit binds too", () => {
  const ula = (name: string, address: string) => ({
    [name]: [ipv6Entry(address, "aa:bb:cc:dd:ee:09")],
  });
  const resolveOn = (
    interfaces: ReturnType<typeof NodeOS.networkInterfaces>,
    host: string,
    fileSystem: Layer.Layer<FileSystem.FileSystem>,
  ) =>
    Effect.flatMap(DirectEndpoints.DirectEndpoints, (service) => service.resolveAvailable()).pipe(
      Effect.provide(
        DirectEndpoints.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              layerServeConfig(host),
              layerConnect(),
              layerTailscaleUp,
              layerServeProbe(200),
              fileSystem,
              Layer.succeed(HostProcess.Platform, "linux"),
            ),
          ),
        ),
      ),
      Effect.provideService(HostProcess.NetworkInterfaces, () => interfaces),
    );

  effectIt.effect("drops an explicit bind that only an isolated bridge holds", () =>
    Effect.gen(function* () {
      const fileSystem = sysfsFileSystem(
        { "/sys/class/net/mybr0/bridge": "" },
        { "/sys/class/net/mybr0/brif": [] },
      );
      expect(yield* resolveOn(ula("mybr0", "fd42:1::1"), "fd42:1::1", fileSystem)).toEqual([]);
    }),
  );

  effectIt.effect("drops an explicit bind that only a bridge port holds", () =>
    Effect.gen(function* () {
      const fileSystem = sysfsFileSystem({ "/sys/class/net/eno1/brport": "" }, {});
      expect(yield* resolveOn(ula("eno1", "fd42:2::1"), "fd42:2::1", fileSystem)).toEqual([]);
      // Without the bridge facts the same bind is listed, so the test discriminates.
      expect(
        yield* resolveOn(ula("eno1", "fd42:2::1"), "fd42:2::1", sysfsFileSystem({}, {})),
      ).toEqual([{ kind: "lan", httpBaseUrl: "http://[fd42:2::1]:3773/" }]);
    }),
  );

  effectIt.effect("passes the kernel's address flags into the endpoints", () =>
    Effect.gen(function* () {
      const interfaces = {
        en0: [
          ipv6Entry("fd00:1::10", "aa:bb:cc:dd:ee:09"),
          ipv6Entry("fd00:1::aaaa", "aa:bb:cc:dd:ee:09"),
        ],
      };
      const fileSystem = sysfsFileSystem(
        {
          "/proc/net/if_inet6": [
            "fd000001000000000000000000000010 02 40 00 00 en0",
            "fd00000100000000000000000000aaaa 02 40 00 01 en0",
          ].join("\n"),
        },
        {},
      );
      expect(yield* resolveOn(interfaces, "::", fileSystem)).toEqual([
        { kind: "lan", httpBaseUrl: "http://[fd00:1::10]:3773/" },
      ]);
    }),
  );
});

describe("readLinuxBridges", () => {
  effectIt.effect("reads bridge ports from the brport directory of each interface", () =>
    Effect.gen(function* () {
      const bridges = yield* readLinuxBridges(["eno1", "br0"], "/sys/class/net").pipe(
        Effect.provide(
          sysfsFileSystem(
            { "/sys/class/net/eno1/brport": "", "/sys/class/net/br0/bridge": "" },
            { "/sys/class/net/br0/brif": ["eno1"] },
          ),
        ),
      );
      expect([...bridges.ports]).toEqual(["eno1"]);
    }),
  );
});

describe("interfaces discovery and direct endpoints both skip", () => {
  const ipv4 = (address: string, mac = "aa:bb:cc:dd:ee:ff") => [
    {
      address,
      netmask: "255.255.255.0",
      family: "IPv4" as const,
      mac,
      internal: false,
      cidr: `${address}/24`,
    },
  ];
  const table = {
    en0: ipv4("192.168.1.10"),
    vmbr0: ipv4("192.168.1.20"),
    docker0: ipv4("172.17.0.1", "02:42:ac:11:00:01"),
    "br-3f2a1b4c5d6e": ipv4("172.18.0.1"),
    veth123: ipv4("172.19.0.1"),
    awdl0: ipv4("10.1.0.1"),
    llw0: ipv4("10.2.0.1"),
    incusbr0: ipv4("10.3.0.1"),
    eno1: ipv4("10.4.0.1"),
    "VirtualBox-Host-Only": ipv4("192.168.56.1", "0A:00:27:00:01:01"),
    tailscale0: ipv4("100.70.1.2", "00:00:00:00:00:00"),
  };
  const bridges = { isolated: new Set(["incusbr0"]), ports: new Set(["eno1"]) };

  it("agree on every row, for each platform", () => {
    for (const platform of ["linux", "darwin", "win32"] as const) {
      const endpoints = resolveBoundEndpoints({
        platform,
        host: "0.0.0.0",
        port: 3773,
        interfaces: table,
        bridges,
      }).map((endpoint) => new URL(endpoint.httpBaseUrl).hostname);
      const discovery = realInterfaces(table, platform, bridges).map((entry) => entry.address);
      expect(endpoints.toSorted()).toEqual(discovery.toSorted());
    }
    const linux = realInterfaces(table, "linux", bridges).map((entry) => entry.address);
    // Windows host-only adapters are told apart by their hardware address on Windows only.
    expect(linux.toSorted()).toEqual([
      "100.70.1.2",
      "192.168.1.10",
      "192.168.1.20",
      "192.168.56.1",
    ]);
    const windows = realInterfaces(table, "win32", bridges).map((entry) => entry.address);
    expect(windows).not.toContain("192.168.56.1");
  });
});

describe("readIsolatedLinuxBridges", () => {
  effectIt.effect("finds bridges whose ports never reach a NIC, under any name", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sysfs-" });
      const dirs = [
        "eth0/device",
        "eth1/device",
        "bond0/lower_eth1",
        "veth1",
        "br0/bridge",
        "br0/brif/eth0",
        "vmbr0/bridge",
        "vmbr0/brif/bond0",
        "fhciowner/bridge",
        "fhciowner/brif/veth1",
        "virbr0/bridge",
      ];
      for (const dir of dirs) yield* fs.makeDirectory(`${root}/${dir}`, { recursive: true });
      const names = ["eth0", "bond0", "veth1", "br0", "vmbr0", "fhciowner", "virbr0"];
      expect([...(yield* readIsolatedLinuxBridges(names, root))].toSorted()).toEqual([
        "fhciowner",
        "virbr0",
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

const TAILSCALE_STATUS_JSON = JSON.stringify({
  Self: { DNSName: "bb-1.tail1234.ts.net.", TailscaleIPs: ["100.64.1.2"] },
});

const layerTailscaleUp = Layer.succeed(
  ChildProcessSpawner.ChildProcessSpawner,
  ChildProcessSpawner.make(() =>
    Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.make(new TextEncoder().encode(TAILSCALE_STATUS_JSON)),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    ),
  ),
);

const T3_DESCRIPTOR_BODY = JSON.stringify({
  environmentId: "serve-test",
  label: "Serve test",
  platform: { os: "darwin", arch: "arm64" },
  serverVersion: "0.0.0-test",
  capabilities: { repositoryIdentity: true },
});

const serveProbeResponse = (request: HttpClientRequest.HttpClientRequest, status: number) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(status === 200 ? T3_DESCRIPTOR_BODY : null, { status }),
  );

const layerServeProbe = (status: number) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => Effect.succeed(serveProbeResponse(request, status))),
  );

const layerConnect = (
  tunnelWanted: Stream.Stream<boolean> = Stream.empty,
  listen: PrivateNetworkListener.PrivateNetworkListener["Service"]["listen"] = () =>
    Effect.die("unused"),
) =>
  Layer.merge(
    Layer.succeed(PrivateNetworkListener.PrivateNetworkListener, { listen }),
    Layer.succeed(ManagedEndpointRuntime.CloudManagedEndpointRuntime, {
      applyConfig: () => Effect.die("unused"),
      inspectConnector: Effect.succeed(null),
      readinessChanged: Stream.empty,
      recoveryRequests: Stream.empty,
      requestRecovery: () => Effect.void,
      restartConnector: () => Effect.succeed(false),
      tunnelConnected: Stream.empty,
      tunnelWanted,
      withLinkStateLock: (effect) => effect,
    }),
  );

const layerServeConfig = (host: string) =>
  Layer.effect(
    ServerConfig.ServerConfig,
    Effect.map(ServerConfig.ServerConfig, (config) => ({
      ...config,
      host,
      port: 3773,
      tailscaleServeEnabled: true,
      tailscaleServePort: 443,
    })),
  ).pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-direct-" })),
    Layer.provide(NodeServices.layer),
    Layer.merge(
      Layer.succeed(
        ServerEnvironment.ServerEnvironment,
        ServerEnvironment.ServerEnvironment.of({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("serve-test")),
          getDescriptor: Effect.die("unused"),
        }),
      ),
    ),
  );

describe("DirectEndpoints Tailscale Serve", () => {
  effectIt.effect(
    "returns bound endpoints during validation and reuses only a completed Serve result",
    () =>
      Effect.gen(function* () {
        const status = yield* Ref.make(200);
        const finishProbe = yield* Deferred.make<void>();
        const probeStarted = yield* Deferred.make<void>();
        const revalidationStarted = yield* Deferred.make<void>();
        const finishRevalidation = yield* Deferred.make<void>();
        const service = yield* DirectEndpoints.make.pipe(
          Effect.provide(
            Layer.mergeAll(
              layerServeConfig("192.168.1.10"),
              layerConnect(),
              NodeFileSystem.layer,
              layerTailscaleUp,
              Layer.succeed(
                HttpClient.HttpClient,
                HttpClient.make((request) =>
                  Deferred.succeed(probeStarted, undefined).pipe(
                    Effect.andThen(Deferred.await(finishProbe)),
                    Effect.andThen(Ref.get(status)),
                    Effect.tap((status) =>
                      status === 502
                        ? Deferred.succeed(revalidationStarted, undefined).pipe(
                            Effect.andThen(Deferred.await(finishRevalidation)),
                          )
                        : Effect.void,
                    ),
                    Effect.map((status) => serveProbeResponse(request, status)),
                  ),
                ),
              ),
            ),
          ),
        );
        const resolving = yield* Effect.forkScoped(service.resolve());
        yield* Deferred.await(probeStarted);
        const bound = { kind: "lan", httpBaseUrl: "http://192.168.1.10:3773/" };
        expect(yield* service.resolveAvailable()).toEqual([bound]);
        yield* Deferred.succeed(finishProbe, undefined);
        const validated = yield* Fiber.join(resolving);
        expect(validated).toEqual([
          bound,
          { kind: "tailnet", httpBaseUrl: "https://bb-1.tail1234.ts.net/" },
        ]);
        expect(yield* service.resolveAvailable()).toEqual(validated);
        yield* Ref.set(status, 502);
        const revalidating = yield* Effect.forkScoped(service.resolve());
        yield* Deferred.await(revalidationStarted);
        expect(yield* service.resolveAvailable()).toEqual(validated);
        yield* Deferred.succeed(finishRevalidation, undefined);
        expect(yield* Fiber.join(revalidating)).toEqual([bound]);
        expect(yield* service.resolveAvailable()).toEqual([bound]);
      }),
  );

  effectIt.effect(
    "keeps the newer interface capture when an older async bridge check completes last",
    () =>
      Effect.gen(function* () {
        const olderBridgeCheckStarted = yield* Deferred.make<void>();
        const finishOlderBridgeCheck = yield* Deferred.make<void>();
        const olderResolveBridgeStarted = yield* Deferred.make<void>();
        const finishOlderResolveBridge = yield* Deferred.make<void>();
        const lanOnly: ReturnType<typeof NodeOS.networkInterfaces> = {
          en0: INTERFACES.en0,
        };
        const lanPlusSecond: ReturnType<typeof NodeOS.networkInterfaces> = {
          en0: INTERFACES.en0,
          en2: virtualInterface("192.168.1.20", "aa:bb:cc:dd:ee:02"),
        };
        const lanPlusThird: ReturnType<typeof NodeOS.networkInterfaces> = {
          en0: INTERFACES.en0,
          en3: virtualInterface("192.168.1.30", "aa:bb:cc:dd:ee:03"),
        };
        let currentInterfaces = lanOnly;
        let en0Checks = 0;

        const service = yield* DirectEndpoints.make.pipe(
          Effect.provide(
            Layer.mergeAll(
              layerServeConfig("0.0.0.0"),
              layerConnect(),
              Layer.succeed(HostProcess.Platform, "linux"),
              Layer.succeed(HostProcess.NetworkInterfaces, () => currentInterfaces),
              Layer.succeed(
                FileSystem.FileSystem,
                FileSystem.makeNoop({
                  exists: (path) => {
                    if (path === "/sys/class/net/en0/bridge") {
                      en0Checks += 1;
                      if (en0Checks === 1) {
                        return Deferred.succeed(olderBridgeCheckStarted, undefined).pipe(
                          Effect.andThen(Deferred.await(finishOlderBridgeCheck)),
                          Effect.as(false),
                        );
                      }
                      if (en0Checks === 3) {
                        return Deferred.succeed(olderResolveBridgeStarted, undefined).pipe(
                          Effect.andThen(Deferred.await(finishOlderResolveBridge)),
                          Effect.as(false),
                        );
                      }
                    }
                    return Effect.succeed(false);
                  },
                }),
              ),
              layerTailscaleUp,
              Layer.succeed(
                HttpClient.HttpClient,
                HttpClient.make((request) => Effect.succeed(serveProbeResponse(request, 200))),
              ),
            ),
          ),
        );

        const expectedSecond = [
          { kind: "lan", httpBaseUrl: "http://192.168.1.10:3773/" },
          { kind: "lan", httpBaseUrl: "http://192.168.1.20:3773/" },
          { kind: "tailnet", httpBaseUrl: "https://bb-1.tail1234.ts.net/" },
        ];
        const expectedThird = [
          { kind: "lan", httpBaseUrl: "http://192.168.1.10:3773/" },
          { kind: "lan", httpBaseUrl: "http://192.168.1.30:3773/" },
          { kind: "tailnet", httpBaseUrl: "https://bb-1.tail1234.ts.net/" },
        ];

        // Older resolveAvailable captures lanOnly, then blocks in async Linux bridge checks.
        const olderAvailable = yield* Effect.forkScoped(service.resolveAvailable());
        yield* Deferred.await(olderBridgeCheckStarted);

        // Newer resolve() captures lanPlusSecond after Serve succeeds and finishes first.
        currentInterfaces = lanPlusSecond;
        const newerResolved = yield* service.resolve();
        expect(newerResolved).toEqual(expectedSecond);

        // Older bridge check completes last and must not regress to the older capture.
        yield* Deferred.succeed(finishOlderBridgeCheck, undefined);
        expect(yield* Fiber.join(olderAvailable)).toEqual(expectedSecond);

        // Reverse direction: older resolve() blocks in bridge checks while a newer resolveAvailable()
        // captures lanPlusThird (dropping en2) and completes first.
        const olderResolve = yield* Effect.forkScoped(service.resolve());
        yield* Deferred.await(olderResolveBridgeStarted);

        currentInterfaces = lanPlusThird;
        expect(yield* service.resolveAvailable()).toEqual(expectedThird);

        yield* Deferred.succeed(finishOlderResolveBridge, undefined);
        expect(yield* Fiber.join(olderResolve)).toEqual(expectedThird);
      }),
  );
});

describe("DirectEndpoints over T3 Connect", () => {
  effectIt.effect("opens a loopback server to private networks only while T3 Connect is on", () =>
    Effect.gen(function* () {
      const tunnelWanted = yield* Queue.unbounded<boolean>();
      const listened = yield* Queue.unbounded<ReadonlyArray<string>>();
      const service = yield* DirectEndpoints.make.pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.effect(
              ServerConfig.ServerConfig,
              Effect.map(ServerConfig.ServerConfig, (config) => ({
                ...config,
                host: undefined,
                loopbackByDefault: true,
                tailscaleServeEnabled: false,
              })),
            ).pipe(Layer.provide(layerServeConfig("127.0.0.1"))),
            Layer.succeed(ServerEnvironment.ServerEnvironment, {
              getEnvironmentId: Effect.succeed(EnvironmentId.make("connect-test")),
              getDescriptor: Effect.die("unused"),
            }),
            Layer.succeed(DirectEndpoints.CloudMetadataProbe, Effect.succeed(false)),
            // Another process holds the port on the tailnet address.
            layerConnect(Stream.fromQueue(tunnelWanted), (addresses) =>
              Queue.offer(listened, addresses).pipe(
                Effect.as(new Set(addresses.filter((address) => address === "192.168.1.10"))),
              ),
            ),
            Layer.succeed(HostProcess.Platform, "darwin"),
            Layer.succeed(HostProcess.NetworkInterfaces, () => INTERFACES),
            FileSystem.layerNoop({}),
            layerTailscaleUp,
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make((request) => Effect.succeed(serveProbeResponse(request, 200))),
            ),
          ),
        ),
      );
      expect(yield* service.resolve()).toEqual([]);
      expect(yield* Queue.take(listened)).toEqual([]);

      // The listeners open with the link, before any device asks for an address.
      yield* Queue.offer(tunnelWanted, true);
      expect(yield* Queue.take(listened)).toEqual(["192.168.1.10", "100.101.102.103"]);
      expect(yield* service.resolve()).toEqual([
        { kind: "lan", httpBaseUrl: "http://192.168.1.10:3773/" },
      ]);
      yield* Queue.take(listened);

      yield* Queue.offer(tunnelWanted, false);
      expect(yield* Queue.take(listened)).toEqual([]);
      expect(yield* service.resolve()).toEqual([]);
    }),
  );
});

describe("probeCloudMetadata", () => {
  const probeAgainst = (onConnection: (socket: NodeNet.Socket) => void) =>
    Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<NodeNet.Server>((resolve) => {
            const server = NodeNet.createServer(onConnection);
            server.listen(0, "127.0.0.1", () => resolve(server));
          }),
      ),
      (server) => Effect.sync(() => server.close()),
    ).pipe(
      Effect.flatMap((server) =>
        DirectEndpoints.probeCloudMetadata(
          "127.0.0.1",
          (server.address() as NodeNet.AddressInfo).port,
        ),
      ),
    );

  effectIt.effect("does not treat a bare TCP accept as a metadata service", () =>
    Effect.gen(function* () {
      expect(yield* probeAgainst((socket) => socket.destroy())).toBe(false);
    }),
  );

  effectIt.effect("detects a metadata service that answers over HTTP", () =>
    Effect.gen(function* () {
      expect(
        yield* probeAgainst((socket) =>
          socket.once("data", () => socket.end("HTTP/1.0 401 Unauthorized\r\n\r\n")),
        ),
      ).toBe(true);
    }),
  );
});
