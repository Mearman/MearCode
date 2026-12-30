import {
  type DeniedPermission,
  localNetworkAddresses,
  readLocalNetworkBlock,
} from "@t3tools/client-runtime/connection";
import { nativeRequestBlock } from "@t3tools/client-runtime/rpc";
import { createPermissionCheck } from "@t3tools/client-runtime/state/permission-check";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { getRecordingPermissionsAsync } from "expo-audio";
import { Camera } from "expo-camera";
import * as Notifications from "expo-notifications";

import { readNativeRequestBlock } from "../native/requestBlock";
import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";

// A permission that cannot be read is not known to be denied.
const isDenied = (read: Promise<{ readonly status: string }>) =>
  read.then(
    ({ status }) => status === "denied",
    () => false,
  );

export const permissionCheck = createPermissionCheck({
  presentationsAtom: environmentPresentations.presentationsAtom,
  checkMachine: (registry, environmentId) =>
    runAtomCommand(
      registry,
      serverEnvironment.checkPermissions,
      { environmentId, input: {} },
      { reportFailure: false },
    ),
  readDevice: async (entries) => {
    const [localNetwork, notifications, microphone, camera] = await Promise.all([
      readLocalNetworkBlock(localNetworkAddresses(entries), (address) =>
        readNativeRequestBlock(address, true).then(nativeRequestBlock, () => null),
      ),
      // Android also says "denied" of notifications that were never asked for, but can ask then.
      isDenied(
        Notifications.getPermissionsAsync().then((permission) =>
          permission.canAskAgain ? { status: "undetermined" } : permission,
        ),
      ),
      isDenied(getRecordingPermissionsAsync()),
      isDenied(Camera.getCameraPermissionsAsync()),
    ]);
    // Listed whenever denied: the app has no notification switch of its own on this device, so the
    // system permission is that switch.
    const denied: DeniedPermission[] = [];
    if (localNetwork !== null) denied.push(localNetwork);
    if (notifications) denied.push("notifications");
    if (microphone) denied.push("microphone");
    if (camera) denied.push("camera");
    return { denied };
  },
});
