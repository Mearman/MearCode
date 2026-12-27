import {
  type DesktopRequestBlock,
  DesktopRequestBlockInputSchema,
  DesktopRequestBlockSchema,
} from "@t3tools/contracts/ipc";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Electron from "electron";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

const PROBE_TIMEOUT_MS = 1_000;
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

export const readRequestBlock = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.READ_REQUEST_BLOCK_CHANNEL,
  payload: DesktopRequestBlockInputSchema,
  result: DesktopRequestBlockSchema,
  handler: Effect.fn("desktop.ipc.requestBlock.read")(function* ({ address, localNetwork }) {
    const url = URL.parse(address);
    if (url === null || (url.protocol !== "http:" && url.protocol !== "https:")) return null;
    const { platform } = yield* DesktopEnvironment.DesktopEnvironment;
    const startedAt = yield* Clock.currentTimeMillis;
    const error = yield* Effect.promise(() =>
      Electron.net
        .fetch(url.origin, {
          method: "HEAD",
          credentials: "omit",
          cache: "no-store",
          redirect: "manual",
          signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        })
        .then(
          () => null,
          (cause: unknown) => String(cause),
        ),
    );
    if (error === null) return null;
    const elapsedMs = (yield* Clock.currentTimeMillis) - startedAt;
    return requestBlockFromError({ error, elapsedMs, localNetwork, platform });
  }),
});
