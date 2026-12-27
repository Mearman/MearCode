import type { DesktopRequestBlock } from "@t3tools/contracts/ipc";

// macOS Local Network privacy drops the app's connections in the kernel, sometimes while System
// Settings shows the app as allowed, and Chromium then reports an unreachable address at once. A
// host the system recently failed to find fails the same way, so this stays a likely cause.
const LOCAL_NETWORK_REFUSAL_MAX_MS = 250;

/** Reads Chromium's network error, which the page that made the request never sees. */
export function requestBlockFromError(input: {
  readonly error: string;
  readonly elapsedMs: number;
  readonly localNetwork: boolean;
  readonly platform: string;
}): DesktopRequestBlock {
  if (input.error.includes("ERR_CERT_")) return "certificate";
  return input.platform === "darwin" &&
    input.localNetwork &&
    input.elapsedMs <= LOCAL_NETWORK_REFUSAL_MAX_MS &&
    input.error.includes("ERR_ADDRESS_UNREACHABLE")
    ? "local-network"
    : null;
}
