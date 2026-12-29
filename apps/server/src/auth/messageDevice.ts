import type { AuthClientMetadata } from "@t3tools/contracts/auth";
import {
  isLocalLoopbackHost,
  isPrivateNetworkHost,
  isSharedAddressSpaceHost,
} from "@t3tools/shared/hostClassification";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { SocketRoute } from "@t3tools/shared/socketRoute";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as NodeDnsPromises from "node:dns/promises";

import type { MessageDevice } from "../orchestration-v2/MessageDevices.ts";
import { isForwarded, resolveClientIpAddress } from "./utils.ts";

/** Where a client is, from what the server can see and what a current client says of its route. */
export function clientMachine(input: {
  readonly client: Pick<AuthClientMetadata, "deviceType" | "os">;
  /** The session of the desktop app that runs this server. */
  readonly ownDesktop: boolean;
  /** Undefined for a client too old to say. */
  readonly route: SocketRoute | undefined;
  readonly electron: boolean;
  /** A proxy in front of the server, whose own address says nothing of the client's. */
  readonly forwarded: boolean;
  readonly address: string | undefined;
  readonly hostAddresses: ReadonlySet<string>;
  readonly hostPlatform: NodeJS.Platform;
}): MessageDevice["machine"] {
  if (input.ownDesktop) return "this";
  if (input.client.deviceType === "mobile" || input.client.deviceType === "tablet") return "other";
  if (input.route === "ssh") return "other";
  const hostOs = HOST_OS[input.hostPlatform];
  const sameOs =
    hostOs === undefined || input.client.os === undefined || input.client.os === hostOs;
  // A server in WSL is on the Windows computer that reaches it here.
  const otherOs = hostOs === "Linux" && input.client.os === "Windows" ? "unknown" : "other";
  // The hosted app reaches its own machine through T3 Connect too.
  if (input.route === "relay") return sameOs ? "unknown" : otherOs;
  if (input.address === undefined) return "unknown";
  if (!isLocalLoopbackHost(input.address)) {
    return input.hostAddresses.has(input.address) ? "this" : "other";
  }
  if (input.forwarded) return "unknown";
  // An SSH tunnel also ends on loopback. An older desktop app does not say when it opened one, and
  // a hand-made one shows only when the client's system is not the server's.
  if (input.electron && input.route === undefined) return "unknown";
  return sameOs ? "this" : otherOs;
}

export const HOST_OS: Partial<Record<NodeJS.Platform, string>> = {
  darwin: "macOS",
  win32: "Windows",
  linux: "Linux",
};

/** The first label of a host name, when it reads as a name and not as an address. */
export const deviceName = (hostName: string | undefined): string | undefined => {
  const label = hostName?.split(".")[0] ?? "";
  return /^[a-z0-9-]{1,63}$/i.test(label) && /[a-z]/i.test(label) && !/\d+-\d+-\d+/.test(label)
    ? label
    : undefined;
};

class DeviceNameLookupError extends Schema.TaggedError<DeviceNameLookupError>()(
  "DeviceNameLookupError",
  { cause: Schema.Defect() },
) {}

/** Names a device on this network or tailnet; a public address would only name its provider. */
const readDeviceName = (address: string) =>
  isPrivateNetworkHost(address) || isSharedAddressSpaceHost(address)
    ? Effect.tryPromise({
        try: () => NodeDnsPromises.reverse(address),
        catch: (cause) => new DeviceNameLookupError({ cause }),
      }).pipe(
        // The first message on a connection waits for this.
        Effect.timeout("300 millis"),
        Effect.map((names) => deviceName(names[0])),
        Effect.orElseSucceed(() => undefined),
      )
    : Effect.undefined;

/** The device behind a client connection. Undefined for a script or an agent, which is no device. */
export const resolveMessageDevice = Effect.fn("resolveMessageDevice")(function* (input: {
  readonly request: HttpServerRequest.HttpServerRequest;
  readonly client: AuthClientMetadata;
  readonly ownDesktop: boolean;
  readonly route: SocketRoute | undefined;
}): Effect.fn.Return<MessageDevice | undefined> {
  const { client, request } = input;
  if (client.deviceType === "bot") return undefined;
  const tunnelled = request.headers["cf-ray"] !== undefined;
  const interfaces = Object.values((yield* HostProcess.NetworkInterfaces)()).flat();
  const address = resolveClientIpAddress(request);
  const machine = clientMachine({
    client,
    ownDesktop: input.ownDesktop,
    route: tunnelled ? "relay" : input.route,
    electron: /electron\//i.test(request.headers["user-agent"] ?? ""),
    forwarded: isForwarded(request),
    address,
    hostAddresses: new Set(interfaces.flatMap((entry) => (entry ? [entry.address] : []))),
    hostPlatform: yield* HostProcess.Platform,
  });
  const name =
    machine !== "other" || tunnelled || address === undefined || isLocalLoopbackHost(address)
      ? undefined
      : yield* readDeviceName(address);
  return {
    machine,
    deviceType: client.deviceType,
    ...(client.os === undefined ? {} : { os: client.os }),
    ...(name === undefined ? {} : { name }),
  };
});
