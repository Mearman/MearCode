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

// Android says "denied" of notifications that were never asked for too, but can still ask then.
// A permission that cannot be read is not known to be denied.
const isDenied = (read: Promise<{ readonly status: string; readonly canAskAgain: boolean }>) =>
  read.then(
    ({ status, canAskAgain }) => status === "denied" && !canAskAgain,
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
  readDenied: async (entries) => {
    const [localNetwork, notifications, microphone, camera] = await Promise.all([
      readLocalNetworkBlock(localNetworkAddresses(entries), (address) =>
        readNativeRequestBlock(address, true).then(nativeRequestBlock, () => null),
      ),
      isDenied(Notifications.getPermissionsAsync()),
      isDenied(getRecordingPermissionsAsync()),
      isDenied(Camera.getCameraPermissionsAsync()),
    ]);
    const denied: DeniedPermission[] = [];
    if (localNetwork !== null) denied.push(localNetwork);
    if (notifications) denied.push("notifications");
    if (microphone) denied.push("microphone");
    if (camera) denied.push("camera");
    return denied;
  },
});
