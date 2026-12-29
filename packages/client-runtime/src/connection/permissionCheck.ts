import type { ServerConfig } from "@t3tools/contracts/server";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { type RequestBlockCause, requestBlockTarget } from "../rpc/requestBlock.ts";
import { blockedPathNotices } from "./blockedPaths.ts";
import type { ConnectionCatalogEntry } from "./catalog.ts";
import type { EnvironmentConnectionPhase } from "./presentation.ts";
import { localNetworkText } from "./requestBlockText.ts";
import { routeHttpBaseUrl, usableRoutes } from "./routes.ts";

export type LocalNetworkBlock = Extract<RequestBlockCause, `local_network_${string}`>;

/** What this device was asked to allow and did not. One it was never asked for is not denied. */
export type DeniedPermission = LocalNetworkBlock | "notifications" | "microphone" | "camera";

/** What this device answered about its own permissions. */
export interface DevicePermissions {
  readonly denied: ReadonlyArray<DeniedPermission>;
  /** The app is set to send notifications, and cannot read whether the system lets it. */
  readonly notificationsUnknown?: true;
}

export interface PermissionNotice {
  readonly key: string;
  readonly title: string;
  readonly fix: string | null;
  readonly detail: string | null;
}

/** How a check of one machine ended. */
export type MachineCheckOutcome = "checking" | "complete" | "incomplete" | "failed";

export interface MachineCheckTarget {
  readonly hostLabel: string;
  readonly phase: EnvironmentConnectionPhase;
  readonly serverConfig: Pick<ServerConfig, "blockedPaths" | "environment"> | null;
}

export interface MachineCheckView {
  readonly notices: ReadonlyArray<PermissionNotice>;
  /** What the notices leave open, such as a machine that could not be asked. */
  readonly status: string | null;
}

export const canCheckPermissions = (machine: MachineCheckTarget): boolean =>
  machine.phase === "connected" &&
  machine.serverConfig?.environment.capabilities.permissionCheck === true;

// Each address costs a request, and one per network is enough to tell.
const MAX_LOCAL_ADDRESSES = 8;

/** Saved addresses on this device's own network, which the system may keep the app from. */
export function localNetworkAddresses(
  entries: Iterable<ConnectionCatalogEntry>,
): ReadonlyArray<string> {
  const addresses = new Set<string>();
  for (const entry of entries) {
    if (!entry.enabled) continue;
    for (const route of usableRoutes(entry)) {
      const url = routeHttpBaseUrl(route);
      const target = url === null ? null : requestBlockTarget(url);
      if (target?.localNetwork === true) addresses.add(target.address);
    }
  }
  return [...addresses].slice(0, MAX_LOCAL_ADDRESSES);
}

/**
 * Asks saved local addresses whether the system keeps this app from the local network. iOS says so.
 * macOS answers for a machine that is off in the same way, so one address that is not refused there
 * clears the app. `read` has to make a request: it is not for a web page, which cannot tell.
 */
export async function readLocalNetworkBlock(
  addresses: ReadonlyArray<string>,
  read: (address: string) => Promise<RequestBlockCause | null>,
): Promise<LocalNetworkBlock | null> {
  const causes = await Promise.all(addresses.map(read));
  if (causes.includes("local_network_ios")) return "local_network_ios";
  return causes.length > 0 && causes.every((cause) => cause === "local_network_macos")
    ? "local_network_macos"
    : null;
}

function deniedPermissionText(permission: DeniedPermission, resolve: M) {
  switch (permission) {
    case "notifications":
      return {
        title: resolve(msg("T3 Code is not allowed to send notifications on this device")),
        fix: resolve(
          msg(
            "To hear when an agent needs you, allow notifications for T3 Code in the settings of this device or browser.",
          ),
        ),
      };
    case "microphone":
      return {
        title: resolve(msg("T3 Code is not allowed to use this device's microphone")),
        fix: resolve(
          msg(
            "To dictate, allow the microphone for T3 Code in the settings of this device or browser.",
          ),
        ),
      };
    case "camera":
      return {
        title: resolve(msg("T3 Code is not allowed to use this device's camera")),
        fix: resolve(
          msg(
            "To scan pairing codes and take photos, allow the camera for T3 Code in the settings of this device.",
          ),
        ),
      };
    case "local_network_macos":
    case "local_network_ios":
    case "local_network_browser":
      return localNetworkText(permission, resolve);
  }
}

/** What this device keeps the app from, each with its fix. */
export function devicePermissionNotices(
  denied: ReadonlyArray<DeniedPermission>,
  resolve: M = mSource,
): ReadonlyArray<PermissionNotice> {
  return denied.map((permission) => ({
    key: permission,
    ...deniedPermissionText(permission, resolve),
    detail: null,
  }));
}

/**
 * What one machine cannot use, and whether that is all of it. The places come from its live list, so
 * one leaves as soon as access is granted.
 */
export function machineCheckView(
  machine: MachineCheckTarget,
  outcome: MachineCheckOutcome | undefined,
  nowMs: number,
  resolve: M = mSource,
): MachineCheckView {
  const host = machine.hostLabel;
  if (machine.phase !== "connected" || machine.serverConfig === null) {
    return { notices: [], status: resolve(msg("Not connected, so it cannot be checked.")) };
  }
  const notices = blockedPathNotices(host, machine.serverConfig, nowMs, resolve);
  const status = () => {
    if (!canCheckPermissions(machine)) {
      return resolve(msg`T3 Code on ${{ host }} cannot run this check. Update it there.`);
    }
    switch (outcome) {
      case undefined:
        return notices.length === 0 ? resolve(msg("Not checked yet.")) : null;
      case "checking":
        return resolve(msg("Checking…"));
      case "failed":
        return resolve(msg("The check did not finish. Try again."));
      case "incomplete":
        return resolve(
          msg("A place does not answer, so not everything was checked. Fix it, then check again."),
        );
      case "complete":
        return notices.length === 0 ? resolve(msg("Nothing is missing.")) : null;
    }
  };
  return { notices, status: status() };
}
