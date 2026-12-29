import { DesktopRequestBlockInputSchema, DesktopRequestBlockSchema } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Electron from "electron";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import { probeRequestBlock } from "./requestBlockProbe.ts";

export const readRequestBlock = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.READ_REQUEST_BLOCK_CHANNEL,
  payload: DesktopRequestBlockInputSchema,
  result: DesktopRequestBlockSchema,
  handler: Effect.fn("desktop.ipc.requestBlock.read")(function* (input) {
    const { platform } = yield* DesktopEnvironment.DesktopEnvironment;
    return yield* probeRequestBlock(input, platform, (url, init) => Electron.net.fetch(url, init));
  }),
});
