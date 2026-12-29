import type { DesktopRequestBlock, DesktopRequestBlockInput } from "@t3tools/contracts/ipc";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

const PROBE_TIMEOUT_MS = 1_000;
// macOS Local Network privacy refuses the app's connections at once, sometimes while System Settings
// shows the app as allowed. A slower failure means that the system looked for the machine, so nothing
// refused it. A quick one proves nothing: once a search has failed, macOS answers for a machine that
// is off or asleep just as quickly. The wording therefore names both.
const LOCAL_NETWORK_REFUSAL_MAX_MS = 250;

// Not every ERR_CERT_ code is about the host's certificate: two say that this computer's own store or
// verifier changed during the request.
const CERTIFICATE_ERROR =
  /ERR_CERT_(?!(?:DATABASE|VERIFIER)_CHANGED)|ERR_CERTIFICATE_TRANSPARENCY_REQUIRED/;

/** Reads Chromium's network error, which the page that made the request never sees. */
function requestBlockFromError(input: {
  readonly error: string;
  readonly elapsedMs: number;
  readonly localNetwork: boolean;
  readonly platform: string;
}): DesktopRequestBlock {
  if (CERTIFICATE_ERROR.test(input.error)) return "certificate";
  return input.platform === "darwin" &&
    input.localNetwork &&
    input.elapsedMs <= LOCAL_NETWORK_REFUSAL_MAX_MS &&
    input.error.includes("ERR_ADDRESS_UNREACHABLE")
    ? "local-network"
    : null;
}

/** Asks `address` once more through `fetch`, without a credential, and reads why it fails. */
export const probeRequestBlock = Effect.fn("desktop.ipc.requestBlock.probe")(function* (
  { address, localNetwork }: DesktopRequestBlockInput,
  platform: string,
  fetch: (url: string, init: RequestInit) => Promise<unknown>,
) {
  const url = URL.parse(address);
  if (url === null || (url.protocol !== "http:" && url.protocol !== "https:")) return null;
  const startedAt = yield* Clock.currentTimeMillis;
  const error = yield* Effect.promise(() =>
    fetch(url.origin, {
      method: "HEAD",
      credentials: "omit",
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    }).then(
      () => null,
      (cause: unknown) => String(cause),
    ),
  );
  if (error === null) return null;
  const elapsedMs = (yield* Clock.currentTimeMillis) - startedAt;
  return requestBlockFromError({ error, elapsedMs, localNetwork, platform });
});
