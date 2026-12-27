import {
  browserRequestBlock,
  type RequestBlockCause,
  type RequestBlockTarget,
} from "@t3tools/client-runtime/rpc";
import type { AuthClientPresentationMetadata } from "@t3tools/contracts/auth";
import * as Effect from "effect/Effect";

/** False when the browser has no such permission, or has not been asked. */
async function isLocalNetworkDenied(): Promise<boolean> {
  try {
    const { state } = await navigator.permissions.query({
      // Chromium's name for it, which TypeScript's list of permissions lacks.
      name: "local-network-access" as PermissionName,
    });
    return state === "denied";
  } catch {
    // Other browsers reject a name they do not know.
    return false;
  }
}

/** The desktop app reads the cause from Chromium. A page in a browser can only name a possible one. */
export const readBlockedRequest = Effect.fn("web.connectionPlatform.readBlockedRequest")(function* (
  target: RequestBlockTarget,
  client: Pick<AuthClientPresentationMetadata, "os" | "browser">,
): Effect.fn.Return<RequestBlockCause | null> {
  const bridge = window.desktopBridge;
  if (bridge !== undefined) {
    const block = yield* Effect.promise(
      async () =>
        (await bridge.readRequestBlock?.({
          address: target.address,
          localNetwork: target.localNetwork,
        })) ?? null,
    );
    if (block === null) return null;
    return block === "certificate" ? "certificate_untrusted" : "local_network_macos";
  }
  return browserRequestBlock(target, {
    localNetworkDenied: target.localNetwork && (yield* Effect.promise(isLocalNetworkDenied)),
    // macOS never asks for Safari.
    needsSystemPermission: client.os === "macOS" && client.browser !== "Safari",
    pageIsSecure: window.location.protocol === "https:",
  });
});
