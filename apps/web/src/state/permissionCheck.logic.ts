import {
  type DeniedPermission,
  type DevicePermissions,
  readLocalNetworkBlock,
} from "@t3tools/client-runtime/connection";
import type { DesktopBridge } from "@t3tools/contracts/ipc";

export interface WebDevice {
  readonly isSecureContext: boolean;
  readonly bridge: Pick<DesktopBridge, "readRequestBlock" | "isMicrophoneDenied"> | undefined;
  /** The saved addresses on the local network, without the one this page came from. */
  readonly localAddresses: ReadonlyArray<string>;
  /** The app is set to send notifications on this device. */
  readonly notifies: boolean;
  readonly notificationPermission: () => string | undefined;
  readonly isMicrophoneDenied: () => Promise<boolean>;
  readonly isLocalNetworkDenied: () => Promise<boolean>;
}

export async function readWebDevice(device: WebDevice): Promise<DevicePermissions> {
  const { bridge, notifies } = device;
  // Chromium answers "denied" to an insecure page whatever was chosen, and no setting changes it.
  if (bridge === undefined && !device.isSecureContext) {
    return { denied: [], unreadable: "insecure-origin" };
  }
  const readBlock = bridge?.readRequestBlock;
  const [localNetwork, microphoneDenied] = await Promise.all([
    readBlock === undefined
      ? device.localAddresses.length === 0
        ? Promise.resolve(null)
        : device
            .isLocalNetworkDenied()
            .then((denied) => (denied ? ("local_network_browser" as const) : null))
      : readLocalNetworkBlock(device.localAddresses, async (address) =>
          (await readBlock({ address, localNetwork: true })) === "local-network"
            ? "local_network_macos"
            : null,
        ),
    bridge?.isMicrophoneDenied?.() ?? device.isMicrophoneDenied(),
  ]);
  const denied: DeniedPermission[] = [];
  if (localNetwork !== null) denied.push(localNetwork);
  // Only while this device is set to use them. Electron grants them to every page itself.
  if (notifies && device.notificationPermission() === "denied") denied.push("notifications");
  if (microphoneDenied) denied.push("microphone");
  return { denied, ...(notifies && bridge !== undefined ? { notificationsUnknown: true } : {}) };
}
