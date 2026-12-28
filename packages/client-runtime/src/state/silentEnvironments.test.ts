import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import {
  AVAILABLE_CONNECTION_STATE,
  BearerConnectionTarget,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import type { EnvironmentCatalogState } from "./connections.ts";
import { EMPTY_SHELL_STATE, type EnvironmentShellState } from "./environmentShells.ts";
import { v2ShellSnapshot } from "./orchestrationV2TestFixtures.ts";
import { createSilentEnvironmentAtoms, SILENT_ENVIRONMENT_GRACE_MS } from "./silentEnvironments.ts";

const CONNECTED_AT = 1_800_000_000_000;
const BOX = EnvironmentId.make("box");

const shell = (
  status: EnvironmentShellState["status"],
  owesListSince: number,
): EnvironmentShellState => ({
  ...EMPTY_SHELL_STATE,
  status,
  owesListSince,
  snapshot: Option.some(v2ShellSnapshot),
});

it("gives a machine its whole time from when its list stopped being live", () => {
  vi.useFakeTimers({ now: CONNECTED_AT });
  const registry = AtomRegistry.make();
  const catalog: EnvironmentCatalogState = {
    isReady: true,
    entries: new Map([
      [
        BOX,
        {
          target: new BearerConnectionTarget({
            environmentId: BOX,
            connectionId: "box",
            label: "Box",
          }),
          profile: Option.none(),
          enabled: true,
        },
      ],
    ]),
  };
  const connected: SupervisorConnectionState = {
    ...AVAILABLE_CONNECTION_STATE,
    phase: "connected",
    routeHealth: { failures: new Map(), lastConnected: { routeId: "route", at: CONNECTED_AT } },
  };
  const shellAtom = Atom.make(shell("live", CONNECTED_AT));
  const connectionAtom = Atom.make(AsyncResult.success(connected));
  const { silentEnvironmentIdsAtom, isWithinGraceAtom } = createSilentEnvironmentAtoms({
    catalogValueAtom: Atom.make(catalog),
    connectionStateAtom: () => connectionAtom,
    shellStateValueAtom: () => shellAtom,
  });
  const read = () => [registry.get(silentEnvironmentIdsAtom).size, registry.get(isWithinGraceAtom)];
  try {
    registry.mount(silentEnvironmentIdsAtom);
    registry.mount(isWithinGraceAtom);
    expect(read()).toEqual([0, false]);

    // The window is shown again, which asks for the list again on the same connection.
    vi.advanceTimersByTime(60_000);
    registry.set(shellAtom, shell("synchronizing", CONNECTED_AT + 60_000));
    expect(read()).toEqual([0, true]);
    vi.advanceTimersByTime(SILENT_ENVIRONMENT_GRACE_MS - 1);
    expect(read()).toEqual([0, true]);
    vi.advanceTimersByTime(1);
    expect(read()).toEqual([1, false]);

    // Suspended while the list is owed: the timer runs late, and the resume is reported after it.
    const suspendedAt = CONNECTED_AT + 60_000 + SILENT_ENVIRONMENT_GRACE_MS;
    registry.set(shellAtom, shell("synchronizing", suspendedAt));
    vi.setSystemTime(suspendedAt + 60_000);
    vi.advanceTimersByTime(SILENT_ENVIRONMENT_GRACE_MS);
    expect(read()).toEqual([0, true]);
    registry.set(
      shellAtom,
      shell("synchronizing", suspendedAt + 60_000 + SILENT_ENVIRONMENT_GRACE_MS),
    );
    vi.advanceTimersByTime(SILENT_ENVIRONMENT_GRACE_MS - 1);
    expect(read()).toEqual([0, true]);
    vi.advanceTimersByTime(1);
    expect(read()).toEqual([1, false]);
  } finally {
    registry.dispose();
    vi.useRealTimers();
  }
});
