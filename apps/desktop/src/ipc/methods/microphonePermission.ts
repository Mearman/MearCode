import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

/** Reads the system's own setting: Electron answers the page's question from its own handlers. */
export const isMicrophoneDenied = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.IS_MICROPHONE_DENIED_CHANNEL,
  payload: Schema.Void,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.microphonePermission.isDenied")(function* () {
    const { platform } = yield* DesktopEnvironment.DesktopEnvironment;
    // Electron has no such setting to read on Linux.
    if (platform === "linux") return false;
    const status = Electron.systemPreferences.getMediaAccessStatus("microphone");
    return status === "denied" || status === "restricted";
  }),
});
