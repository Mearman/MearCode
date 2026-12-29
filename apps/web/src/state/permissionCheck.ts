import { localNetworkAddresses } from "@t3tools/client-runtime/connection";
import { createPermissionCheck } from "@t3tools/client-runtime/state/permission-check";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";

import { isLocalNetworkDenied } from "../connection/requestBlock";
import { getClientSettings } from "../hooks/useSettings";
import { hasDesktopNotifications } from "../threadNotifications";
import { environmentPresentations } from "./presentation";
import { readWebDevice } from "./permissionCheck.logic";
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
  readDevice: (entries) =>
    readWebDevice({
      isSecureContext: window.isSecureContext,
      bridge: window.desktopBridge,
      // The page came from its own origin, so the browser may reach that one.
      localAddresses: localNetworkAddresses(entries).filter(
        (address) => address !== window.location.origin,
      ),
      notifies: hasDesktopNotifications(getClientSettings().notificationMode),
      notificationPermission: () =>
        typeof Notification === "undefined" ? undefined : Notification.permission,
      isMicrophoneDenied,
      isLocalNetworkDenied: () => isLocalNetworkDenied(navigator),
    }),
});
