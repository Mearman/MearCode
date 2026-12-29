import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopNetworkCost from "../../app/DesktopNetworkCost.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const getNetworkMetered = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.NETWORK_METERED_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(Schema.Boolean),
  handler: Effect.fn("desktop.ipc.networkCost.getMetered")(function* () {
    const networkCost = yield* DesktopNetworkCost.DesktopNetworkCost;
    return yield* networkCost.readMetered();
  }),
});
