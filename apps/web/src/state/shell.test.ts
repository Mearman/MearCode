import {
  AVAILABLE_CONNECTION_STATE,
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import {
  EMPTY_SHELL_STATE,
  type EnvironmentShellState,
  SILENT_ENVIRONMENT_GRACE_MS,
} from "@t3tools/client-runtime/state/shell";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";

import { environmentCatalog } from "../connection/catalog";
import {
  allEnvironmentShellsAnsweredAtom,
  allEnvironmentShellsBootstrappedAtom,
  allReachableShellsLiveAtom,
  awaitingShellWithinGraceAtom,
  createAllEnvironmentProjectSnapshotsReadyAtom,
  environmentShell,
  listedEnvironmentIdsAtom,
} from "./shell";

const LOCAL = EnvironmentId.make("local");
const REMOTE = EnvironmentId.make("remote");
const CONNECTED_AT = 1_800_000_000_000;

function shellState(status: EnvironmentShellState["status"]): EnvironmentShellState {
  return {
    ...EMPTY_SHELL_STATE,
    status,
    owesListSince: CONNECTED_AT,
    snapshot:
      status === "empty"
        ? Option.none()
        : Option.some({
            schemaVersion: 1,
            snapshotSequence: 1,
            projects: [],
            threads: [],
            archivedThreads: [],
          }),
    error: Option.none(),
  };
}

function catalogState(environmentIds: readonly EnvironmentId[]): EnvironmentCatalogState {
  return {
    isReady: true,
    entries: new Map(
      environmentIds.map((environmentId) => [
        environmentId,
        {
          target:
            environmentId === LOCAL
              ? new PrimaryConnectionTarget({
                  environmentId,
                  label: environmentId,
                  httpBaseUrl: `https://${environmentId}.example.test`,
                  wsBaseUrl: `wss://${environmentId}.example.test`,
                })
              : new BearerConnectionTarget({
                  environmentId,
                  connectionId: environmentId,
                  label: environmentId,
                }),
          profile: Option.none(),
          enabled: true,
        },
      ]),
    ),
  };
}

function makeHarness(requiresPrimaryEnvironment = true) {
  const catalog = Atom.make<EnvironmentCatalogState>({ isReady: false, entries: new Map() });
  const shells = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<EnvironmentShellState>(shellState("empty")),
  );
  const ready = createAllEnvironmentProjectSnapshotsReadyAtom({
    catalogValueAtom: catalog,
    shellStateValueAtom: shells,
    requiresPrimaryEnvironment,
  });
  const registry = AtomRegistry.make();
  return { catalog, shells, ready, registry };
}

describe("project snapshot readiness", () => {
  it("waits for primary discovery even if a persisted remote is already live", () => {
    const { catalog, shells, ready, registry } = makeHarness();
    registry.set(catalog, catalogState([REMOTE]));
    registry.set(shells(REMOTE), shellState("live"));
    expect(registry.get(ready)).toBe(false);

    registry.set(catalog, catalogState([LOCAL, REMOTE]));
    expect(registry.get(ready)).toBe(false);
    registry.set(shells(LOCAL), shellState("live"));
    expect(registry.get(ready)).toBe(true);
    registry.dispose();
  });

  it("allows a hosted client to load projects without a primary environment", () => {
    const { catalog, shells, ready, registry } = makeHarness(false);
    registry.set(catalog, catalogState([REMOTE]));
    expect(registry.get(ready)).toBe(false);
    registry.set(shells(REMOTE), shellState("live"));
    expect(registry.get(ready)).toBe(true);
    registry.dispose();
  });

  it("waits for live snapshots through offline startup and reconnect", () => {
    const { catalog, shells, ready, registry } = makeHarness();
    registry.set(catalog, catalogState([LOCAL, REMOTE]));
    registry.set(shells(LOCAL), shellState("live"));
    expect(registry.get(ready)).toBe(false);

    registry.set(shells(REMOTE), shellState("cached"));
    expect(registry.get(ready)).toBe(false);
    registry.set(shells(REMOTE), shellState("synchronizing"));
    expect(registry.get(ready)).toBe(false);
    registry.set(shells(REMOTE), shellState("live"));
    expect(registry.get(ready)).toBe(true);

    registry.set(shells(REMOTE), shellState("cached"));
    expect(registry.get(ready)).toBe(false);
    registry.set(shells(REMOTE), shellState("live"));
    expect(registry.get(ready)).toBe(true);
    registry.dispose();
  });
});

describe("all environment shells bootstrapped", () => {
  const connectionState = (
    phase: SupervisorConnectionState["phase"],
  ): SupervisorConnectionState => ({
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    phase,
  });

  function bootstrapped(
    catalog: EnvironmentCatalogState,
    connections: Partial<Record<EnvironmentId, SupervisorConnectionState>> = {},
    live: readonly EnvironmentId[] = [],
  ): boolean {
    const registry = AtomRegistry.make({
      initialValues: [
        [environmentCatalog.catalogAtom, AsyncResult.success(catalog)],
        ...[...catalog.entries.keys()].flatMap((environmentId) => [
          [
            environmentCatalog.stateAtom(environmentId),
            AsyncResult.success(connections[environmentId] ?? AVAILABLE_CONNECTION_STATE),
          ] as const,
          [
            environmentShell.stateValueAtom(environmentId),
            shellState(live.includes(environmentId) ? "live" : "empty"),
          ] as const,
        ]),
      ],
    });
    try {
      return registry.get(allEnvironmentShellsBootstrappedAtom);
    } finally {
      registry.dispose();
    }
  }

  it("waits for the catalog, primary discovery and each environment's first connection state", () => {
    expect(bootstrapped({ isReady: false, entries: new Map() })).toBe(false);
    expect(bootstrapped(catalogState([REMOTE]), {}, [REMOTE])).toBe(false);
    expect(bootstrapped(catalogState([LOCAL, REMOTE]), {}, [LOCAL])).toBe(false);
    expect(
      bootstrapped(catalogState([LOCAL, REMOTE]), { [REMOTE]: connectionState("connecting") }, [
        LOCAL,
      ]),
    ).toBe(false);
    expect(
      bootstrapped(catalogState([LOCAL, REMOTE]), { [REMOTE]: connectionState("offline") }, [
        LOCAL,
      ]),
    ).toBe(true);
  });

  /** Both machines connected at `CONNECTED_AT`. */
  function connectedRegistry(shells: Record<EnvironmentId, EnvironmentShellState["status"]>) {
    const connected: SupervisorConnectionState = {
      ...connectionState("connected"),
      routeHealth: { failures: new Map(), lastConnected: { routeId: "route", at: CONNECTED_AT } },
    };
    return AtomRegistry.make({
      initialValues: [
        [environmentCatalog.catalogAtom, AsyncResult.success(catalogState([LOCAL, REMOTE]))],
        ...[LOCAL, REMOTE].flatMap((environmentId) => [
          [environmentCatalog.stateAtom(environmentId), AsyncResult.success(connected)] as const,
          [
            environmentShell.stateValueAtom(environmentId),
            shellState(shells[environmentId]!),
          ] as const,
        ]),
      ],
    });
  }

  it("goes on without a connected machine that never sends its list, and says so", () => {
    vi.useFakeTimers({ now: CONNECTED_AT });
    const registry = connectedRegistry({ [LOCAL]: "live", [REMOTE]: "empty" });
    try {
      const mounted = [
        allEnvironmentShellsBootstrappedAtom,
        allEnvironmentShellsAnsweredAtom,
        allReachableShellsLiveAtom,
        awaitingShellWithinGraceAtom,
      ];
      for (const atom of mounted) registry.mount(atom);
      const read = () => mounted.map((atom) => registry.get(atom));
      expect(read()).toEqual([false, false, false, true]);

      vi.advanceTimersByTime(SILENT_ENVIRONMENT_GRACE_MS);
      expect(read()).toEqual([true, false, true, false]);
      expect([...registry.get(listedEnvironmentIdsAtom)]).toEqual([LOCAL]);
    } finally {
      registry.dispose();
      vi.useRealTimers();
    }
  });

  it("counts the grace from the connection, and goes on with saved lists alone", () => {
    // Both connected long before anything reads the atoms.
    vi.useFakeTimers({ now: CONNECTED_AT + SILENT_ENVIRONMENT_GRACE_MS });
    const saved = connectedRegistry({ [LOCAL]: "cached", [REMOTE]: "synchronizing" });
    const nothing = connectedRegistry({ [LOCAL]: "empty", [REMOTE]: "empty" });
    try {
      expect(saved.get(allReachableShellsLiveAtom)).toBe(true);
      expect(nothing.get(allReachableShellsLiveAtom)).toBe(false);
    } finally {
      saved.dispose();
      nothing.dispose();
      vi.useRealTimers();
    }
  });

  it("settles with no environments when no primary is expected", () => {
    vi.stubGlobal("window", { desktopBridge: { getLocalEnvironmentEnabled: () => false } });
    try {
      expect(bootstrapped(catalogState([]))).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
