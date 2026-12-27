import { DesktopRequestBlockInputSchema, DesktopRequestBlockSchema } from "@t3tools/contracts/ipc";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Electron from "electron";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import { requestBlockFromError } from "./requestBlockError.ts";

const PROBE_TIMEOUT_MS = 1_000;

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
