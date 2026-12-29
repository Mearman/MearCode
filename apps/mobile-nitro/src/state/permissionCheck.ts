import {
  type DeniedPermission,
  localNetworkAddresses,
  readLocalNetworkBlock,
} from "@t3tools/client-runtime/connection";
import { nativeRequestBlock } from "@t3tools/client-runtime/rpc";
import { createPermissionCheck } from "@t3tools/client-runtime/state/permission-check";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";

import { t3Platform } from "../platform/native.ts";
import { cameraPermission } from "../ui/QrScanner.tsx";
import { environmentPresentations } from "./environments.ts";
import { serverEnvironment } from "./server.ts";
import { getNativeVoice } from "./voice.ts";

/** A permission that cannot be read is not known to be denied. */
const isDenied = (read: () => string | Promise<string>) =>
  Promise.resolve()
    .then(read)
    .then(
      (status) => status === "denied",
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
        t3Platform()
          .readRequestBlock(address, true)
          .then(nativeRequestBlock, () => null),
      ),
      isDenied(() => t3Platform().getNotificationPermission()),
      isDenied(() => getNativeVoice().microphonePermission()),
      isDenied(cameraPermission),
    ]);
    const denied: DeniedPermission[] = [];
    if (localNetwork !== null) denied.push(localNetwork);
    if (notifications) denied.push("notifications");
    if (microphone) denied.push("microphone");
    if (camera) denied.push("camera");
    return { denied };
  },
});
