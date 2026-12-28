import {
  isBenchmarkingAddressHost,
  isLocalLoopbackHost,
  isPrivateNetworkHost,
  isSharedAddressSpaceHost,
  isTailnetHost,
  normalizeHostname,
} from "@t3tools/shared/hostClassification";
import { parseUrl } from "@t3tools/shared/url";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * What on this device can stop a request before the host answers. An app reads an untrusted
 * certificate from the system. The others are likely or possible, and are worded so.
 */
export const RequestBlockCause = Schema.Literals([
  "certificate_untrusted",
  "certificate_possible",
  "local_network_macos",
  "local_network_ios",
  "local_network_browser",
]);
export type RequestBlockCause = typeof RequestBlockCause.Type;

export const RequestBlock = Schema.Struct({
  cause: RequestBlockCause,
  /** The origin that was asked. */
  address: Schema.String,
});
export type RequestBlock = typeof RequestBlock.Type;

export interface RequestBlockTarget {
  /** The origin that was asked, without a path. */
  readonly address: string;
  readonly secure: boolean;
  /** The address may be on this device's own network, where the system can refuse access. */
  readonly localNetwork: boolean;
}

/**
 * Asks the platform why a request that got no answer failed. The default knows nothing, so a client
 * without one keeps the general cause.
 */
export class RequestBlockProbe extends Context.Reference<{
  readonly read: (target: RequestBlockTarget) => Effect.Effect<RequestBlockCause | null>;
}>("@t3tools/client-runtime/rpc/requestBlock/RequestBlockProbe", {
  defaultValue: () => ({ read: () => Effect.succeed(null) }),
}) {}

/** Longer than each platform's own limit, for one that never settles. */
const PROBE_LIMIT_MS = 1_500;

function isThisDevice(hostname: string): boolean {
  return isLocalLoopbackHost(hostname) || normalizeHostname(hostname).endsWith(".localhost");
}

function isLocalNetworkHost(hostname: string): boolean {
  return (
    (isPrivateNetworkHost(hostname) || normalizeHostname(hostname).endsWith(".lan")) &&
    // VPN addresses, which the systems' local network permissions do not cover.
    !isTailnetHost(hostname) &&
    !isSharedAddressSpaceHost(hostname) &&
    !isBenchmarkingAddressHost(hostname)
  );
}

/** Null when nothing on this device is known to stop a request to `requestUrl`. */
export function requestBlockTarget(requestUrl: string): RequestBlockTarget | null {
  const url = parseUrl(requestUrl);
  if (url === null || (url.protocol !== "http:" && url.protocol !== "https:")) return null;
  if (isThisDevice(url.hostname)) return null;
  const secure = url.protocol === "https:";
  const localNetwork = isLocalNetworkHost(url.hostname);
  return secure || localNetwork
    ? { address: `${url.protocol}//${url.host}`, secure, localNetwork }
    : null;
}

/** What stopped a request that ended without an answer, or null when the platform cannot say. */
export const readRequestBlock = Effect.fn("clientRuntime.rpc.readRequestBlock")(function* (
  requestUrl: string,
  /** The most time this may take. A caller waits for it before it tries another route. */
  limitMs: number,
): Effect.fn.Return<RequestBlock | null> {
  const target = requestBlockTarget(requestUrl);
  if (target === null || limitMs <= 0) return null;
  const probe = yield* RequestBlockProbe;
  const cause = yield* probe.read(target).pipe(
    Effect.timeoutOption(Math.min(limitMs, PROBE_LIMIT_MS)),
    Effect.map(Option.getOrNull),
    // The request's own failure is what the caller reports, whatever happens to the probe.
    Effect.catchDefect((defect) =>
      Effect.logWarning("Could not read why a request was stopped.", { defect }).pipe(
        Effect.as(null),
      ),
    ),
  );
  return cause === null ? null : { cause, address: target.address };
});

/** The cause for what a mobile app's native `readRequestBlock` answered. Only iOS names the network. */
export function nativeRequestBlock(block: string | null | undefined): RequestBlockCause | null {
  switch (block) {
    case "certificate":
      return "certificate_untrusted";
    case "local-network":
      return "local_network_ios";
    default:
      return null;
  }
}

/**
 * What may have stopped a web page's request. A page is told only that it failed, so this is never
 * more than a possible cause.
 */
export function browserRequestBlock(
  target: RequestBlockTarget,
  browser: {
    /** The browser's own answer about this page and the local network. */
    readonly localNetworkDenied: boolean;
    /** The system asks before this browser may use the local network. */
    readonly needsSystemPermission: boolean;
    readonly pageOrigin: string;
  },
): RequestBlockCause | null {
  // The page came from there, so the browser may reach it and trusts its certificate.
  if (target.address === browser.pageOrigin) return null;
  if (target.localNetwork && browser.localNetworkDenied) return "local_network_browser";
  if (target.secure) return "certificate_possible";
  // A page that came over HTTPS may not ask most plain HTTP addresses, whatever the permission.
  return target.localNetwork &&
    browser.needsSystemPermission &&
    !browser.pageOrigin.startsWith("https:")
    ? "local_network_browser"
    : null;
}
