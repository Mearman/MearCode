import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopKeychainEncryption from "../../app/DesktopKeychainEncryption.ts";
import * as DesktopLifecycle from "../../app/DesktopLifecycle.ts";
import * as DesktopAppSettings from "../../settings/DesktopAppSettings.ts";
import * as IpcChannels from "../channels.ts";
import { makeIpcMethod } from "../DesktopIpc.ts";

export const getKeychainEncryption = makeIpcMethod({
  channel: IpcChannels.GET_KEYCHAIN_ENCRYPTION_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(Schema.Boolean),
  handler: Effect.fn("desktop.ipc.keychainEncryption.get")(function* () {
    if ((yield* HostProcess.Platform) !== "darwin") return null;
    const settings = yield* DesktopAppSettings.DesktopAppSettings;
    return (yield* settings.get).keychainEncryption;
  }),
});

export const setKeychainEncryption = makeIpcMethod({
  channel: IpcChannels.SET_KEYCHAIN_ENCRYPTION_CHANNEL,
  payload: Schema.Boolean,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.keychainEncryption.set")(function* (enabled) {
    const changed = yield* DesktopKeychainEncryption.setKeychainEncryption(enabled);
    if (changed) {
      const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
      yield* lifecycle.relaunch(`keychainEncryption=${enabled}`);
    }
  }),
});
