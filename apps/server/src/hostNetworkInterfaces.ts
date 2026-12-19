/**
 * Which network interfaces are real networks, what Linux says about bridges and IPv6 address
 * flags, and the private-network service's default host. A leaf module: it imports no server
 * module, so `cli/config.ts` can resolve the default host without reaching `startupAccess.ts`,
 * whose `EnvironmentAuth` import would close a cycle through `ServerEnvironment`.
 */
import type * as NodeOS from "node:os";

import { canonicalIpv6, isUniqueLocalIpv6 } from "@t3tools/shared/hostClassification";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

type NetworkInterfacesMap = ReturnType<typeof NodeOS.networkInterfaces>;

/**
 * Container, VM, Kubernetes and overlay networks and Apple's peer-to-peer radio links (`awdl`,
 * `llw`) reach no shared network. Docker bridges are `br-` plus 12 hex digits; host bridges such
 * as `br0`, `br-lan` or Proxmox's `vmbr0` carry the LAN address, so they stay listed.
 */
const VIRTUAL_INTERFACE =
  /^(docker|br-[0-9a-f]{12}$|veth|virbr|vmnet|vboxnet|vEthernet|podman|cni|flannel|cali|lxcbr|lxdbr|bridge[1-9]\d\d|awdl|llw|cilium|kube-ipvs|weave|nebula|zt|vxlan|geneve|tunl|incus|lxc|lxd)/;

// VirtualBox and VMware host-only adapters on Windows. Their names are mutable; Linux bridges can inherit these MACs.
export const WINDOWS_HOST_ADAPTER_MAC = /^(0a:00:27|00:50:56:c0:00):/i;

/**
 * systemd-nspawn's `ve-*`/`vz-*` and NixOS containers' `vb-*` name host-side
 * veths after the machine. Windows aliases are user-renameable, so these
 * prefixes only apply to Linux interface discovery.
 */
const LINUX_CONTAINER_INTERFACE = /^(ve-|vb-|vz-)/;

export const isVirtualInterface = (name: string, platform: NodeJS.Platform): boolean =>
  VIRTUAL_INTERFACE.test(name) || (platform === "linux" && LINUX_CONTAINER_INTERFACE.test(name));

const TUNNEL_NAME = /^(utun|tun|tap|tailscale|wg|ppp|ipsec|gif|stf|sit|ip6tnl|vti|wireguard)/i;
const NO_HARDWARE_ADDRESS = "00:00:00:00:00:00";

/**
 * A tunnel: a device named as one, or with no hardware address. Its IPv6 link-local address names
 * no network, so IPv6 on it is skipped; its IPv4 address is configured on purpose and is kept.
 * Misses VPNs with a hardware address and a generic name; see `docs/internals/18_mesh.md`.
 */
export const isTunnelInterface = (
  name: string,
  entries: ReadonlyArray<NodeOS.NetworkInterfaceInfo>,
) =>
  TUNNEL_NAME.test(name) ||
  (entries.length > 0 &&
    entries.every((entry) => !entry.internal && entry.mac === NO_HARDWARE_ADDRESS));

/** Linux bridge facts read from sysfs; see `readLinuxBridges`. */
export interface LinuxBridges {
  /** Bridges with no port that reaches hardware, such as a container network under any name. */
  readonly isolated: ReadonlySet<string>;
  /** Interfaces enslaved to a bridge: the bridge carries the link's address, not the port. */
  readonly ports: ReadonlySet<string>;
}

export const NO_LINUX_BRIDGES: LinuxBridges = { isolated: new Set(), ports: new Set() };

/**
 * The one definition of which interfaces are real networks, shared by direct endpoints and
 * discovery: not a container or VM network, peer-to-peer link, isolated bridge or bridge port, and
 * without Windows host-only adapter addresses. Loopback is kept, as its caller decides what it is
 * for; `tunnel` says the interface is one (see `isTunnelInterface`).
 */
export const realInterfaceGroups = (
  interfaces: NetworkInterfacesMap,
  platform: NodeJS.Platform,
  bridges: LinuxBridges = NO_LINUX_BRIDGES,
): ReadonlyArray<{
  readonly name: string;
  readonly entries: ReadonlyArray<NodeOS.NetworkInterfaceInfo>;
  readonly tunnel: boolean;
}> =>
  Object.entries(interfaces).flatMap(([name, entries = []]) => {
    if (
      isVirtualInterface(name, platform) ||
      bridges.isolated.has(name) ||
      bridges.ports.has(name)
    ) {
      return [];
    }
    const usable = entries.filter(
      (entry) => !(platform === "win32" && WINDOWS_HOST_ADAPTER_MAC.test(entry.mac)),
    );
    return usable.length === 0
      ? []
      : [{ name, entries: usable, tunnel: isTunnelInterface(name, entries) }];
  });

const SYSFS_NET = "/sys/class/net";

/**
 * Linux bridges with no port leading to a NIC, such as a container network
 * under any name. A host bridge like `br0` enslaves the NIC, directly or
 * through a bond or VLAN, and stays listed.
 */
export const readIsolatedLinuxBridges = Effect.fn("hostNetworkInterfaces.readIsolatedLinuxBridges")(
  function* (names: ReadonlyArray<string>, root = SYSFS_NET) {
    const fs = yield* FileSystem.FileSystem;
    const exists = (path: string) => fs.exists(path).pipe(Effect.orElseSucceed(() => false));
    const list = (path: string) =>
      fs.readDirectory(path).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    const reachesHardware: (name: string, depth: number) => Effect.Effect<boolean> =
      Effect.fnUntraced(function* (name: string, depth: number) {
        if (yield* exists(`${root}/${name}/device`)) return true;
        if (depth === 0) return false;
        const lowers = (yield* list(`${root}/${name}`)).flatMap((entry) =>
          entry.startsWith("lower_") ? [entry.slice("lower_".length)] : [],
        );
        for (const lower of lowers) {
          if (yield* reachesHardware(lower, depth - 1)) return true;
        }
        return false;
      });
    const isolated = new Set<string>();
    for (const name of names) {
      if (!(yield* exists(`${root}/${name}/bridge`))) continue;
      let uplinked = false;
      for (const port of yield* list(`${root}/${name}/brif`)) {
        if (yield* reachesHardware(port, 3)) {
          uplinked = true;
          break;
        }
      }
      if (!uplinked) isolated.add(name);
    }
    return isolated;
  },
);

/**
 * What sysfs says about Linux bridges: isolated ones (see `readIsolatedLinuxBridges`) and the
 * interfaces enslaved to one, which have a `brport` directory.
 */
export const readLinuxBridges = Effect.fn("hostNetworkInterfaces.readLinuxBridges")(function* (
  names: ReadonlyArray<string>,
  root = SYSFS_NET,
) {
  const fs = yield* FileSystem.FileSystem;
  const isolated = yield* readIsolatedLinuxBridges(names, root);
  const ports = new Set<string>();
  for (const name of names) {
    if (yield* fs.exists(`${root}/${name}/brport`).pipe(Effect.orElseSucceed(() => false))) {
      ports.add(name);
    }
  }
  return { isolated, ports } satisfies LinuxBridges;
});

// IFA_F_TEMPORARY, IFA_F_DADFAILED, IFA_F_DEPRECATED and IFA_F_TENTATIVE: addresses that rotate
// daily, linger for days after rotating, or cannot yet be used.
const UNSTABLE_IPV6_FLAGS = 0x01 | 0x08 | 0x20 | 0x40;
const TENTATIVE_IPV6_FLAG = 0x40;
const DAD_FAILED_IPV6_FLAG = 0x08;

/**
 * The canonical IPv6 addresses whose kernel flags include any of `mask`, from
 * `/proc/net/if_inet6` (address, index, prefix length, scope, flags, name per line). Only Linux
 * says so: Node's interface data does not, so elsewhere a held temporary address can be listed
 * until the interface drops it.
 */
const readFlaggedIpv6 = Effect.fn("hostNetworkInterfaces.readFlaggedIpv6")(function* (
  mask: number,
  path: string | undefined,
  excluding = 0,
) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs
    .readFileString(path ?? (yield* Ipv6FlagsPath))
    .pipe(Effect.orElseSucceed(() => ""));
  const flagged = new Set<string>();
  for (const line of text.split("\n")) {
    const [hex, , , , flags] = line.trim().split(/\s+/u);
    if (hex === undefined || hex.length !== 32 || flags === undefined) continue;
    const bits = Number.parseInt(flags, 16);
    if ((bits & mask) === 0 || (bits & excluding) !== 0) continue;
    const groups = hex.match(/.{4}/gu);
    const canonical = groups === null ? null : canonicalIpv6(groups.join(":"));
    if (canonical !== null) flagged.add(canonical);
  }
  return flagged;
});

/** Where the kernel lists IPv6 addresses with their flags; a test points it at a fixture. */
export const Ipv6FlagsPath = Context.Reference<string>("t3/hostNetworkInterfaces/Ipv6FlagsPath", {
  defaultValue: () => "/proc/net/if_inet6",
});

/** Addresses the kernel flags as temporary, deprecated, tentative or failed duplicate detection. */
export const readUnstableIpv6 = (path?: string) => readFlaggedIpv6(UNSTABLE_IPV6_FLAGS, path);

/**
 * Addresses still in duplicate-address detection, which settle or fail within seconds. Linux keeps
 * the tentative flag on an address that failed, so a failed one is not waiting.
 */
const readTentativeIpv6 = (path?: string) =>
  readFlaggedIpv6(TENTATIVE_IPV6_FLAG, path, DAD_FAILED_IPV6_FLAG);

/** Not one of `unstable`, or not an IPv6 address at all. */
export const isStableUnique = (address: string, unstable: ReadonlySet<string>): boolean => {
  const canonical = canonicalIpv6(address);
  return canonical === null || !unstable.has(canonical);
};

/** A real, non-tunnel interface with an IPv6 unique-local address that passes `usable`. */
const holdsUniqueLocal = (
  interfaces: NetworkInterfacesMap,
  platform: NodeJS.Platform,
  bridges: LinuxBridges,
  usable: (address: string) => boolean,
): boolean =>
  realInterfaceGroups(interfaces, platform, bridges).some(
    ({ entries, tunnel }) =>
      !tunnel &&
      entries.some(
        (entry) =>
          entry.family === "IPv6" &&
          !entry.internal &&
          isUniqueLocalIpv6(entry.address) &&
          usable(entry.address),
      ),
  );

/**
 * The service binds `::` only when a real, non-tunnel interface holds a stable unique-local
 * address, else `0.0.0.0`: a `::` listener completes TCP handshakes with any routable IPv6 peer
 * before the gate closes them.
 */
export const defaultPrivateNetworkHost = (
  interfaces: NetworkInterfacesMap,
  platform: NodeJS.Platform,
  unstable: ReadonlySet<string> = new Set(),
  bridges: LinuxBridges = NO_LINUX_BRIDGES,
): string =>
  holdsUniqueLocal(interfaces, platform, bridges, (address) => isStableUnique(address, unstable))
    ? "::"
    : "0.0.0.0";

/** How long start-up waits for a unique-local address in duplicate-address detection to settle. */
export const UNIQUE_LOCAL_SETTLE_TIMEOUT = Duration.seconds(15);
const UNIQUE_LOCAL_SETTLE_POLL = Duration.seconds(1);

/**
 * Chooses the service's default host once at start and logs why. On Linux a unique-local address
 * still in duplicate-address detection gets `UNIQUE_LOCAL_SETTLE_TIMEOUT` to settle first.
 */
export const resolveDefaultPrivateNetworkHost = Effect.fn("resolveDefaultPrivateNetworkHost")(
  function* () {
    const readInterfaces = yield* HostProcess.NetworkInterfaces;
    const platform = yield* HostProcess.Platform;
    const linux = platform === "linux";
    const fs = yield* FileSystem.FileSystem;
    const attempts = Math.ceil(
      Duration.toMillis(UNIQUE_LOCAL_SETTLE_TIMEOUT) / Duration.toMillis(UNIQUE_LOCAL_SETTLE_POLL),
    );
    for (let attempt = 0; ; attempt++) {
      const interfaces = readInterfaces();
      const bridges = linux
        ? yield* readLinuxBridges(Object.keys(interfaces)).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
          )
        : NO_LINUX_BRIDGES;
      const unstable = linux ? yield* readUnstableIpv6() : new Set<string>();
      const host = defaultPrivateNetworkHost(interfaces, platform, unstable, bridges);
      if (host === "::") {
        yield* Effect.logInfo("Listening on every IPv4 and IPv6 interface", {
          reason: "a real interface holds a stable unique-local IPv6 address",
        });
        return host;
      }
      const tentative = linux ? yield* readTentativeIpv6() : new Set<string>();
      const settling = holdsUniqueLocal(interfaces, platform, bridges, (address) => {
        const canonical = canonicalIpv6(address);
        return canonical !== null && tentative.has(canonical);
      });
      if (!settling || attempt >= attempts) {
        yield* Effect.logInfo("Listening on every IPv4 interface only", {
          reason: settling
            ? "a unique-local IPv6 address was still in duplicate-address detection at the timeout"
            : "no real interface holds a stable unique-local IPv6 address",
          note: "an IPv6 unique-local address that arrives later needs a service restart",
        });
        return host;
      }
      yield* Effect.sleep(UNIQUE_LOCAL_SETTLE_POLL);
    }
  },
);
