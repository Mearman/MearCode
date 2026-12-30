import {
  browserRequestBlock,
  type RequestBlockCause,
  type RequestBlockTarget,
} from "@t3tools/client-runtime/rpc";
import type { AuthClientPresentationMetadata } from "@t3tools/contracts/auth";
import type { DesktopBridge } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";

interface Page {
  readonly desktopBridge?: Pick<DesktopBridge, "readRequestBlock"> | undefined;
  readonly location: { readonly origin: string };
  readonly navigator: {
    readonly permissions: {
      readonly query: (descriptor: PermissionDescriptor) => Promise<{ readonly state: string }>;
    };
  };
}

/** False when the browser has no such permission, or has not been asked. */
export async function isLocalNetworkDenied({ permissions }: Page["navigator"]): Promise<boolean> {
  // Chromium's current name and the one before it. A browser rejects a name it does not know.
  for (const name of ["local-network", "local-network-access"]) {
    try {
      // TypeScript's list of permissions lacks both names.
      const { state } = await permissions.query({ name: name as PermissionName });
      return state === "denied";
    } catch {
      continue;
    }
  }
  return false;
}

/** The desktop app reads the cause from Chromium. A page in a browser can only name a possible one. */
export const readBlockedRequest = Effect.fn("web.connectionPlatform.readBlockedRequest")(function* (
  target: RequestBlockTarget,
  client: Pick<AuthClientPresentationMetadata, "os" | "browser">,
  page: Page = window,
): Effect.fn.Return<RequestBlockCause | null> {
  const bridge = page.desktopBridge;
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
    localNetworkDenied:
      target.localNetwork && (yield* Effect.promise(() => isLocalNetworkDenied(page.navigator))),
    // macOS never asks for Safari.
    needsSystemPermission: client.os === "macOS" && client.browser !== "Safari",
    pageOrigin: page.location.origin,
  });
});
