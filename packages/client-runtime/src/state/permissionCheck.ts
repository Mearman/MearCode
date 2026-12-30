import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerPermissionCheckResult } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import {
  canCheckPermissions,
  type DevicePermissions,
  devicePermissionNotices,
  machineCheckView,
  type MachineCheckView,
  type MachineCheck,
  type MachineCheckTarget,
} from "../connection/permissionCheck.ts";
import type { EnvironmentPresentation } from "../connection/presentation.ts";
import type { AtomCommandResult } from "./runtime.ts";

export interface PermissionCheckState {
  readonly running: boolean;
  /** Null until a check has read it. */
  readonly device: DevicePermissions | "failed" | null;
  readonly machines: ReadonlyMap<EnvironmentId, MachineCheck>;
}

/** Each read the platform makes is bounded in seconds; one that never settles must not hold the check. */
const DEVICE_READ_LIMIT_MS = 10_000;

const NOT_CHECKED: PermissionCheckState = {
  running: false,
  device: null,
  machines: new Map(),
};

const machineCheckTarget = ({
  entry,
  connection,
  serverConfig,
}: Pick<EnvironmentPresentation, "entry" | "connection" | "serverConfig">): MachineCheckTarget => ({
  hostLabel: entry.target.label,
  phase: connection.phase,
  serverConfig,
});

/**
 * The permission check of this app: what the device denies it, and what every connected machine
 * cannot use. It runs only when asked to, and asks for none of this device's permissions. A machine
 * looks into its project folders, which can raise a system prompt there.
 */
export function createPermissionCheck<E>(input: {
  readonly presentationsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, EnvironmentPresentation>>;
  readonly checkMachine: (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
  ) => Promise<AtomCommandResult<ServerPermissionCheckResult, E>>;
  readonly readDevice: (
    entries: ReadonlyArray<ConnectionCatalogEntry>,
  ) => Promise<DevicePermissions>;
}) {
  const stateAtom = Atom.make(NOT_CHECKED).pipe(Atom.keepAlive, Atom.withLabel("permission-check"));

  const unwatch = new Map<EnvironmentId, () => void>();
  const setMachine = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    check: MachineCheck | undefined,
  ) =>
    registry.update(stateAtom, (state) => {
      const machines = new Map(state.machines);
      if (check === undefined) machines.delete(environmentId);
      else machines.set(environmentId, check);
      return { ...state, machines };
    });
  /**
   * Keeps an answer only while it can still be true: it goes when the connection does, and the
   * places it named give way to the machine's live list as soon as that changes.
   */
  const settle = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    check: MachineCheck,
  ) => {
    const current = () => registry.get(input.presentationsAtom).get(environmentId);
    const seen = current()?.serverConfig?.blockedPaths;
    let reply = check.reply;
    setMachine(registry, environmentId, check);
    const follow = () => {
      const presentation = current();
      if (presentation?.connection.phase !== "connected") {
        unwatch.get(environmentId)?.();
        unwatch.delete(environmentId);
        setMachine(registry, environmentId, undefined);
      } else if (reply !== undefined && presentation.serverConfig?.blockedPaths !== seen) {
        reply = undefined;
        setMachine(registry, environmentId, { outcome: check.outcome });
      }
    };
    unwatch.set(environmentId, registry.subscribe(input.presentationsAtom, follow));
    follow();
  };

  /** Checks this device and `only`, or every connected machine. One check runs at a time. */
  const run = async (registry: AtomRegistry.AtomRegistry, only?: EnvironmentId): Promise<void> => {
    if (registry.get(stateAtom).running) return;
    const presentations = [...registry.get(input.presentationsAtom)];
    const machines = presentations.flatMap(([environmentId, presentation]) =>
      (only === undefined || environmentId === only) &&
      canCheckPermissions(machineCheckTarget(presentation))
        ? [environmentId]
        : [],
    );
    for (const stop of unwatch.values()) stop();
    unwatch.clear();
    registry.update(stateAtom, (state) => ({
      ...state,
      running: true,
      machines: new Map(
        machines.map((environmentId) => [environmentId, { outcome: "checking" as const }]),
      ),
    }));
    const entries = presentations.map(([, { entry }]) => entry);
    const readDevice = Effect.tryPromise({
      try: () => input.readDevice(entries),
      catch: () => "failed" as const,
    }).pipe(
      Effect.timeoutOption(DEVICE_READ_LIMIT_MS),
      Effect.map(Option.getOrElse(() => "failed" as const)),
      Effect.orElseSucceed(() => "failed" as const),
    );
    try {
      await Promise.all([
        Effect.runPromise(readDevice).then((device) =>
          registry.update(stateAtom, (state) => ({ ...state, device })),
        ),
        ...machines.map(async (environmentId) => {
          const result = await input.checkMachine(registry, environmentId);
          if (result._tag === "Failure") {
            settle(registry, environmentId, { outcome: "failed" });
            return;
          }
          const { complete, blockedPaths } = result.value;
          settle(registry, environmentId, {
            outcome: complete ? "complete" : "incomplete",
            ...(blockedPaths.length === 0 ? {} : { reply: blockedPaths }),
          });
        }),
      ]);
    } finally {
      registry.update(stateAtom, (state) => ({ ...state, running: false }));
    }
  };

  return { stateAtom, run };
}

export interface PermissionCheckRow extends MachineCheckView {
  /** The environment, or `device` for this device. */
  readonly key: string;
  readonly label: string;
}

function deviceRow(
  device: DevicePermissions | "failed",
  label: string,
  resolve: M,
): PermissionCheckRow {
  const row = (notices: PermissionCheckRow["notices"], status: string | null) => ({
    key: "device",
    label,
    notices,
    status,
  });
  if (device === "failed") {
    return row([], resolve(msg("This device could not be checked. Try again.")));
  }
  const notices = devicePermissionNotices(device.denied, resolve);
  if (device.unreadable === "insecure-origin") {
    return row(
      notices,
      resolve(
        msg(
          "A page not served over HTTPS cannot read what this device allows. Open T3 Code over HTTPS or in the desktop app to check it.",
        ),
      ),
    );
  }
  if (device.notificationsUnknown) {
    return row(
      notices,
      resolve(
        msg(
          "T3 Code cannot read whether notifications are allowed here. Check that in the settings of this device.",
        ),
      ),
    );
  }
  return row(notices, notices.length === 0 ? resolve(msg("Nothing is missing.")) : null);
}

/** The list a client shows: this device, then each machine. Before a check, only what is known. */
export function permissionCheckRows(
  state: PermissionCheckState,
  presentations: ReadonlyMap<EnvironmentId, EnvironmentPresentation>,
  nowMs: number,
  resolve: M = mSource,
): ReadonlyArray<PermissionCheckRow> {
  const label = resolve(msg("This device"));
  const device: ReadonlyArray<PermissionCheckRow> =
    state.device === null
      ? state.running
        ? [{ key: "device", label, notices: [], status: resolve(msg("Checking…")) }]
        : []
      : [deviceRow(state.device, label, resolve)];
  const started = state.running || state.device !== null;
  const machines = [...presentations].flatMap(([environmentId, presentation]) => {
    if (!presentation.entry.enabled) return [];
    const target = machineCheckTarget(presentation);
    const view = machineCheckView(target, state.machines.get(environmentId), nowMs, resolve);
    return started || view.notices.length > 0
      ? [{ key: environmentId, label: target.hostLabel, ...view }]
      : [];
  });
  return [...device, ...machines];
}
