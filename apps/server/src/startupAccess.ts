// oxlint-disable effecttsgo/node-builtin-import -- The private-network gate guards the node:http server.
import type * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";

import {
  formatHostForUrl,
  isBenchmarkingAddressHost,
  isPrivateNetworkHost,
  isSharedAddressSpaceHost,
  isUniqueLocalIpv6,
  isIpv6WildcardHost,
  isLinkLocalIpv6,
  isWildcardHost,
} from "@t3tools/shared/hostClassification";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { QrCode } from "@t3tools/shared/qrCode";
import { buildPairingAppLink } from "@t3tools/shared/remote";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpServer } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";

import * as ServerConfig from "./config.ts";
import {
  isStableUnique,
  isVirtualInterface,
  type LinuxBridges,
  NO_LINUX_BRIDGES,
  readLinuxBridges,
  readUnstableIpv6,
  realInterfaceGroups,
  WINDOWS_HOST_ADAPTER_MAC,
} from "./hostNetworkInterfaces.ts";
import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import { hostShellWord } from "./cli/invocation.ts";
import * as DirectEndpoints from "./environment/DirectEndpoints.ts";
import { resolveBaseDir } from "./os-jank.ts";

export interface HeadlessServeAccessInfo {
  readonly connectionString: string;
  readonly token: string;
  readonly pairingUrl: string;
}

type NetworkInterfacesMap = ReturnType<typeof NodeOS.networkInterfaces>;

export const isLoopbackHost = (host: string | undefined): boolean => {
  if (!host || host.length === 0) {
    return true;
  }

  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]" ||
    host.startsWith("127.")
  );
};

/**
 * Loopback or private-range IPv4 (LAN, tailnet, CGNAT), not link-local, in
 * plain or IPv4-mapped IPv6 form.
 */
export const isPrivateNetworkAddress = (address: string): boolean => {
  const ipv4 = address.replace(/^::ffff:/i, "");
  return NodeNet.isIPv4(ipv4) && !ipv4.startsWith("169.254.") && isPrivateNetworkHost(ipv4);
};

/**
 * An IPv6 loopback or unique-local address (fc00::/7), the IPv6 counterparts of the IPv4 private
 * ranges. Link-local and global addresses are not: a link-local one is excluded as 169.254 is, and
 * a global one is public. IPv4-mapped addresses are covered by `isPrivateNetworkAddress`.
 */
const isPrivateIpv6Address = (address: string): boolean =>
  NodeNet.isIPv6(address) && (address === "::1" || isUniqueLocalIpv6(address));

/**
 * A private-network listener binds every interface but serves only
 * connections that stay on loopback, a LAN, or the tailnet, over IPv4 or IPv6. Both ends must be
 * private: a cloud VM or a router port forward hands public clients to a
 * private local address.
 */
export const acceptsPrivateNetworkConnection = (socket: {
  readonly localAddress?: string | undefined;
  readonly remoteAddress?: string | undefined;
}): boolean =>
  [socket.localAddress, socket.remoteAddress].every(
    (address) =>
      address !== undefined && (isPrivateNetworkAddress(address) || isPrivateIpv6Address(address)),
  );

const CLOSED_CONNECTION_LOG_INTERVAL_NANOS = 60_000_000_000n;

/**
 * Closing is silent to the client, so closed connections are logged with both
 * addresses: the first at once, then at most one line a minute with a count, so
 * a connect flood from outside cannot grow the service log without bound.
 */
// Untraced: the captured context would otherwise tie every later warning to a span that ended at startup.
export const closeNonPrivateNetworkConnections = Effect.fnUntraced(function* (
  server: NodeHttp.Server,
) {
  const runSync = Effect.runSyncWith(yield* Effect.context<never>());
  let nextLogAt: bigint | undefined;
  let closedSinceLastLog = 0;
  server.on("connection", (socket) => {
    if (acceptsPrivateNetworkConnection(socket)) return;
    // Read before destroy: Node forgets localAddress once the handle closes.
    const addresses = { localAddress: socket.localAddress, remoteAddress: socket.remoteAddress };
    socket.destroy();
    runSync(
      Effect.gen(function* () {
        // Monotonic: a wall clock set backwards must not silence the warnings.
        const now = yield* Clock.monotonicTimeNanos;
        if (nextLogAt !== undefined && now < nextLogAt) {
          closedSinceLastLog += 1;
          return;
        }
        nextLogAt = now + CLOSED_CONNECTION_LOG_INTERVAL_NANOS;
        yield* Effect.logWarning("closed a connection outside the private network", {
          ...addresses,
          ...(closedSinceLastLog > 0 ? { closedSinceLastLog } : {}),
        });
        closedSinceLastLog = 0;
      }),
    );
  });
});

export const loopbackUrlHostForAddress = (address: NetAddress.InetAddress): string =>
  NetAddress.isUnspecified(address.address)
    ? "127.0.0.1"
    : NetAddress.formatUrlHostString(NetAddress.formatIp(address.address));

const normalizeHost = (host: string): string =>
  host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;

const isIpv4Family = (family: string | number): boolean => family === "IPv4" || family === 4;

const isIpv6Family = (family: string | number): boolean => family === "IPv6" || family === 6;

// A startup URL names the address the server bound; `localhost` can resolve to the other
// address family, where this server is not listening.
const loopbackAddressFor = (host: string | undefined): string =>
  isIpv6WildcardHost(host) ? "::1" : "127.0.0.1";

/** The origin a browser on this machine uses to reach a server bound to `host`. */
export const resolveLocalOrigin = (
  host: string | undefined,
  port: number,
  privateNetworkOnly = false,
): string =>
  // The service's dual-stack `::` listener also takes 127.0.0.1, so its origin stays IPv4 and the
  // browser state saved under it survives the default host change.
  `http://${formatHostForUrl(privateNetworkOnly ? "127.0.0.1" : host && !isWildcardHost(host) ? normalizeHost(host) : loopbackAddressFor(host))}:${port}`;

/** The origin a browser on this machine uses, from the configuration the server started with. */
export const resolveConfiguredLocalOrigin = (config: {
  readonly host: string | undefined;
  readonly port: number;
  readonly privateNetworkOnly?: boolean | undefined;
}): string => resolveLocalOrigin(config.host, config.port, config.privateNetworkOnly === true);

const resolveHeadlessConnectionHost = (
  host: string | undefined,
  interfaces: NetworkInterfacesMap,
  privateNetworkOnly: boolean,
  platform: NodeJS.Platform,
  unstable: ReadonlySet<string>,
  bridges: LinuxBridges,
): string => {
  if (!host) {
    return loopbackAddressFor(host);
  }

  if (!isWildcardHost(host)) {
    return normalizeHost(host);
  }

  // The private-network filter keeps non-Docker `br-*` bridges, and an isolated one can be listed
  // before the NIC. Unfiltered, a host bridge must stay ahead of `docker0`.
  const isLastResort = (name: string) => privateNetworkOnly && name.startsWith("br-");
  const interfaceEntries = Object.entries(interfaces)
    .toSorted(([a], [b]) => Number(isLastResort(a)) - Number(isLastResort(b)))
    .flatMap(([name, entries]) =>
      privateNetworkOnly && isVirtualInterface(name, platform) ? [] : (entries ?? []),
    );
  const eligibleIpv4Entries = interfaceEntries.filter(
    (entry) =>
      !entry.internal &&
      isIpv4Family(entry.family) &&
      (!privateNetworkOnly ||
        (isPrivateNetworkAddress(entry.address) &&
          !(platform === "win32" && WINDOWS_HOST_ADAPTER_MAC.test(entry.mac)))),
  );
  // Proxy TUN adapters use 198.18.0.0/15 for fake-IP routing; use one only when nothing else is
  // external, since falling back to loopback would point the scanning device at itself.
  const routableIpv4Entries = eligibleIpv4Entries.filter(
    (entry) => !isBenchmarkingAddressHost(entry.address),
  );
  const externalIpv4Entries =
    routableIpv4Entries.length > 0 ? routableIpv4Entries : eligibleIpv4Entries;
  // A tailnet or other CGNAT address reaches fewer devices than the LAN one.
  const externalIpv4 = privateNetworkOnly
    ? (externalIpv4Entries.find((entry) => !isSharedAddressSpaceHost(entry.address)) ??
      externalIpv4Entries[0])
    : externalIpv4Entries[0];
  if (externalIpv4) {
    return externalIpv4.address;
  }
  if (privateNetworkOnly) {
    // Only a `::` listener takes IPv6 peers, so only then is an IPv6-only network's unique-local
    // address a name the listener answers. The address is of a real, non-tunnel interface.
    const privateIpv6 = isIpv6WildcardHost(host)
      ? realInterfaceGroups(interfaces, platform, bridges)
          .filter(({ tunnel }) => !tunnel)
          .flatMap(({ entries }) => entries)
          .find(
            (entry) =>
              isIpv6Family(entry.family) &&
              !entry.internal &&
              isUniqueLocalIpv6(entry.address) &&
              isStableUnique(entry.address, unstable),
          )
      : undefined;
    return privateIpv6 ? normalizeHost(privateIpv6.address) : loopbackAddressFor(host);
  }

  // An IPv4 listener takes no IPv6 peer, and a link-local address names no network without a
  // zone, so only a `::` listener is named by one of the host's other IPv6 addresses.
  const externalIpv6 = isIpv6WildcardHost(host)
    ? interfaceEntries.find(
        (entry) => !entry.internal && isIpv6Family(entry.family) && !isLinkLocalIpv6(entry.address),
      )
    : undefined;
  return externalIpv6 ? normalizeHost(externalIpv6.address) : loopbackAddressFor(host);
};

/** The interfaces and Linux facts a connection string is worked out from, read now. */
export const readHostNetworkFacts = Effect.fn("startupAccess.readHostNetworkFacts")(function* () {
  const platform = yield* HostProcess.Platform;
  const fs = yield* FileSystem.FileSystem;
  const interfaces = (yield* HostProcess.NetworkInterfaces)();
  const linux = platform === "linux";
  return {
    platform,
    interfaces,
    unstableIpv6: linux ? yield* readUnstableIpv6() : new Set<string>(),
    bridges: linux
      ? yield* readLinuxBridges(Object.keys(interfaces)).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
        )
      : NO_LINUX_BRIDGES,
  };
});

export const resolveHeadlessConnectionString = (
  host: string | undefined,
  port: number,
  options: {
    readonly interfaces?: NetworkInterfacesMap;
    readonly privateNetworkOnly?: boolean | undefined;
    readonly platform: NodeJS.Platform;
    /** Canonical IPv6 addresses the kernel flags as temporary or deprecated; see `readUnstableIpv6`. */
    readonly unstableIpv6?: ReadonlySet<string>;
    /** Linux bridge facts, so an isolated bridge or bridge port is not a network. */
    readonly bridges?: LinuxBridges;
  },
): string => {
  const connectionHost = resolveHeadlessConnectionHost(
    host,
    options.interfaces ?? NodeOS.networkInterfaces(),
    options.privateNetworkOnly === true,
    options.platform,
    options.unstableIpv6 ?? new Set(),
    options.bridges ?? NO_LINUX_BRIDGES,
  );
  return `http://${formatHostForUrl(connectionHost)}:${port}`;
};

const resolveListeningPort = (address: unknown, fallbackPort: number): number => {
  if (
    typeof address === "object" &&
    address !== null &&
    "port" in address &&
    typeof address.port === "number"
  ) {
    return address.port;
  }
  return fallbackPort;
};

export const buildPairingUrl = (connectionString: string, token: string): string => {
  const url = new URL(connectionString);
  url.pathname = "/pair";
  url.searchParams.delete("token");
  url.hash = new URLSearchParams([["token", token]]).toString();
  return url.toString();
};

export const renderTerminalQrCode = (value: string, margin = 2): string => {
  const qrCode = QrCode.encodeText(value, QrCode.Ecc.MEDIUM);
  const rows: Array<string> = [];
  const isDark = (x: number, y: number): boolean =>
    x >= 0 && x < qrCode.size && y >= 0 && y < qrCode.size && qrCode.getModule(x, y);

  for (let y = -margin; y < qrCode.size + margin; y += 2) {
    let row = "";

    for (let x = -margin; x < qrCode.size + margin; x += 1) {
      const topDark = isDark(x, y);
      const bottomDark = isDark(x, y + 1);

      row += topDark ? (bottomDark ? "█" : "▀") : bottomDark ? "▄" : " ";
    }

    rows.push(row);
  }

  return rows.join("\n");
};

const formatHeadlessServeOutput = (accessInfo: HeadlessServeAccessInfo): string =>
  [
    "T3 Code server is ready.",
    `Connection string: ${accessInfo.connectionString}`,
    `Token: ${accessInfo.token}`,
    `Pairing URL: ${accessInfo.pairingUrl}`,
    `App link: ${buildPairingAppLink(accessInfo.pairingUrl)}`,
    ...(accessInfo.connectionString.startsWith("https://") ||
    isLoopbackHost(new URL(accessInfo.connectionString).hostname)
      ? []
      : [
          "",
          "Warning: this address uses plain HTTP. Anyone on the same network can read the",
          "token and control this machine. Use it over a VPN or tailnet you trust.",
        ]),
    "",
    renderTerminalQrCode(accessInfo.pairingUrl),
    "",
  ].join("\n");

const resolveServeConnectionString = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const httpServer = yield* HttpServer.HttpServer;
  return resolveHeadlessConnectionString(
    serverConfig.host,
    resolveListeningPort(httpServer.address, serverConfig.port),
    {
      privateNetworkOnly: serverConfig.privateNetworkOnly,
      ...(yield* readHostNetworkFacts()),
    },
  );
});

// Tailscale's first HTTPS request may take seconds to provision a certificate.
const TAILSCALE_SERVE_ENDPOINT_ATTEMPTS = 5;
const TAILSCALE_SERVE_ENDPOINT_RETRY_DELAY = Duration.seconds(1);

/**
 * The Tailscale Serve HTTPS origin once Serve setup has ended and the address answers as this
 * server. Setup runs beside startup, so reading the address before it ends finds nothing.
 */
const resolveTailscaleServeConnectionString = Effect.fn("resolveTailscaleServeConnectionString")(
  function* (awaitPublished: Effect.Effect<boolean>) {
    const serverConfig = yield* ServerConfig.ServerConfig;
    if (!serverConfig.tailscaleServeEnabled || !(yield* awaitPublished)) {
      return undefined;
    }
    const directEndpoints = yield* DirectEndpoints.DirectEndpoints;
    for (let attempt = 0; attempt < TAILSCALE_SERVE_ENDPOINT_ATTEMPTS; attempt += 1) {
      if (attempt > 0) {
        yield* Effect.sleep(TAILSCALE_SERVE_ENDPOINT_RETRY_DELAY);
      }
      const served = (yield* directEndpoints.resolve()).find(
        (endpoint) => endpoint.kind === "tailnet" && endpoint.httpBaseUrl.startsWith("https://"),
      );
      if (served) {
        return new URL(served.httpBaseUrl).origin;
      }
    }
    return undefined;
  },
);

const issueHeadlessServeAccessInfo = Effect.fn("issueHeadlessServeAccessInfo")(function* (
  awaitTailscaleServePublished: Effect.Effect<boolean>,
) {
  const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const connectionString =
    (yield* resolveTailscaleServeConnectionString(awaitTailscaleServePublished)) ??
    (yield* resolveServeConnectionString);
  const issued = yield* serverAuth.issueStartupPairingCredential();

  return {
    connectionString,
    token: issued.credential,
    pairingUrl: buildPairingUrl(connectionString, issued.credential),
  } satisfies HeadlessServeAccessInfo;
});

/**
 * What `t3 serve` prints once it is ready. A terminal gets pairing details. The background
 * service's output is its log file, so it gets the address and the command that pairs a device.
 */
export const headlessServeOutput = Effect.fn("headlessServeOutput")(function* (options: {
  readonly serviceManaged: boolean;
  /** Ends with whether Tailscale Serve setup published this server. */
  readonly awaitTailscaleServePublished?: Effect.Effect<boolean>;
}) {
  if (!options.serviceManaged) {
    return formatHeadlessServeOutput(
      yield* issueHeadlessServeAccessInfo(
        options.awaitTailscaleServePublished ?? Effect.succeed(true),
      ),
    );
  }
  const { baseDir } = yield* ServerConfig.ServerConfig;
  const pairCommand =
    baseDir === (yield* resolveBaseDir(undefined))
      ? "t3 pair"
      : `t3 pair --base-dir ${hostShellWord(yield* HostProcess.Platform, baseDir)}`;
  return [
    "T3 Code server is ready.",
    `Connection string: ${yield* resolveServeConnectionString}`,
    `Run \`${pairCommand}\` on this machine to connect a device.`,
    "",
  ].join("\n");
});
