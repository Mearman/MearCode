import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerPermissionCheckResult } from "@t3tools/contracts/server";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import {
  canCheckPermissions,
  type DeniedPermission,
  devicePermissionNotices,
  machineCheckView,
  type MachineCheckView,
  type MachineCheckOutcome,
  type MachineCheckTarget,
} from "../connection/permissionCheck.ts";
import type { EnvironmentPresentation } from "../connection/presentation.ts";
import type { AtomCommandResult } from "./runtime.ts";

export interface PermissionCheckState {
  readonly running: boolean;
  /** What this device denies the app. Null until a check has read it. */
  readonly denied: ReadonlyArray<DeniedPermission> | null;
  readonly machines: ReadonlyMap<EnvironmentId, MachineCheckOutcome>;
}

const NOT_CHECKED: PermissionCheckState = {
  running: false,
  denied: null,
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
 * cannot use. It runs only when asked to, and asks the system for nothing.
 */
export function createPermissionCheck<E>(input: {
  readonly presentationsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, EnvironmentPresentation>>;
  readonly checkMachine: (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
  ) => Promise<AtomCommandResult<ServerPermissionCheckResult, E>>;
  readonly readDenied: (
    entries: ReadonlyArray<ConnectionCatalogEntry>,
  ) => Promise<ReadonlyArray<DeniedPermission>>;
}) {
  const stateAtom = Atom.make(NOT_CHECKED).pipe(Atom.keepAlive, Atom.withLabel("permission-check"));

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
    registry.update(stateAtom, (state) => ({
      ...state,
      running: true,
      machines: new Map(machines.map((environmentId) => [environmentId, "checking" as const])),
    }));
    const settle = (environmentId: EnvironmentId, outcome: MachineCheckOutcome) =>
      registry.update(stateAtom, (state) => ({
        ...state,
        machines: new Map(state.machines).set(environmentId, outcome),
      }));
    try {
      await Promise.all([
        input
          .readDenied(presentations.map(([, { entry }]) => entry))
          .then((denied) => registry.update(stateAtom, (state) => ({ ...state, denied }))),
        ...machines.map(async (environmentId) => {
          const result = await input.checkMachine(registry, environmentId);
          settle(
            environmentId,
            result._tag === "Failure"
              ? "failed"
              : result.value.complete
                ? "complete"
                : "incomplete",
          );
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

/** The list a client shows: this device, then each machine. Before a check, only what is known. */
export function permissionCheckRows(
  state: PermissionCheckState,
  presentations: ReadonlyMap<EnvironmentId, EnvironmentPresentation>,
  nowMs: number,
  resolve: M = mSource,
): ReadonlyArray<PermissionCheckRow> {
  const label = resolve(msg("This device"));
  const device: ReadonlyArray<PermissionCheckRow> =
    state.denied === null
      ? state.running
        ? [{ key: "device", label, notices: [], status: resolve(msg("Checking…")) }]
        : []
      : [
          {
            key: "device",
            label,
            notices: devicePermissionNotices(state.denied, resolve),
            status: state.denied.length === 0 ? resolve(msg("Nothing is missing.")) : null,
          },
        ];
  const started = state.running || state.denied !== null;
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
