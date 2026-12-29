import {
  type DeniedPermission,
  localNetworkAddresses,
  readLocalNetworkBlock,
} from "@t3tools/client-runtime/connection";
import { createPermissionCheck } from "@t3tools/client-runtime/state/permission-check";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";

import { isLocalNetworkDenied } from "../connection/requestBlock";
import { getClientSettings } from "../hooks/useSettings";
import { hasDesktopNotifications } from "../threadNotifications";
import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";

async function isMicrophoneDenied() {
  try {
    const { state } = await navigator.permissions.query({ name: "microphone" as PermissionName });
    return state === "denied";
  } catch {
    // A browser rejects a name it does not know, and some have no permissions to ask over HTTP.
    return false;
  }
}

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
    const bridge = window.desktopBridge;
    const readBlock = bridge?.readRequestBlock;
    const [localNetwork, microphoneDenied] = await Promise.all([
      readBlock === undefined
        ? isLocalNetworkDenied(navigator).then((denied) =>
            denied ? ("local_network_browser" as const) : null,
          )
        : readLocalNetworkBlock(localNetworkAddresses(entries), async (address) =>
            (await readBlock({ address, localNetwork: true })) === "local-network"
              ? "local_network_macos"
              : null,
          ),
      bridge?.isMicrophoneDenied?.() ?? isMicrophoneDenied(),
    ]);
    const denied: DeniedPermission[] = [];
    if (localNetwork !== null) denied.push(localNetwork);
    // Only while this device is set to use them. Electron grants them to every page itself.
    const notifies = hasDesktopNotifications(getClientSettings().notificationMode);
    if (notifies && typeof Notification !== "undefined" && Notification.permission === "denied") {
      denied.push("notifications");
    }
    if (microphoneDenied) denied.push("microphone");
    return { denied, ...(notifies && bridge !== undefined ? { notificationsUnknown: true } : {}) };
  },
});
