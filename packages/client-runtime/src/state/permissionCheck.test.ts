import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "@effect/vitest";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentPresentation } from "../connection/presentation.ts";
import { createPermissionCheck, permissionCheckRows } from "./permissionCheck.ts";

const machine = EnvironmentId.make("machine");
const nowMs = Date.UTC(2026, 0, 1);
const presentation = (phase: "connected" | "reconnecting") =>
  ({
    entry: { enabled: true, target: { label: "Mac mini" } },
    connection: { phase },
    serverConfig: {
      environment: {
        platform: { os: "darwin" },
        capabilities: { permissionCheck: true },
      },
    },
  }) as unknown as EnvironmentPresentation;

const setUp = (readDevice: () => Promise<{ readonly denied: [] }>) => {
  const presentations = Atom.make(new Map([[machine, presentation("connected")]])).pipe(
    Atom.keepAlive,
  );
  const check = createPermissionCheck({
    presentationsAtom: presentations,
    checkMachine: async () => AsyncResult.success({ complete: true, blockedPaths: [] }),
    readDevice,
  });
  const registry = AtomRegistry.make();
  const rows = () =>
    permissionCheckRows(registry.get(check.stateAtom), registry.get(presentations), nowMs);
  return { check, registry, presentations, rows };
};

describe("permission check run", () => {
  it("forgets that a machine had nothing missing once it reconnects", async () => {
    const { check, registry, presentations, rows } = setUp(async () => ({ denied: [] }));
    await check.run(registry);
    expect(rows().at(-1)?.status).toBe("Nothing is missing.");
    registry.set(presentations, new Map([[machine, presentation("reconnecting")]]));
    registry.set(presentations, new Map([[machine, presentation("connected")]]));
    expect(rows().at(-1)?.status).toBe("Not checked yet.");
  });

  it("gives up on a device read that never settles, and can be run again", async () => {
    vi.useFakeTimers();
    try {
      const { check, registry, rows } = setUp(() => new Promise(() => undefined));
      const run = check.run(registry);
      await vi.advanceTimersByTimeAsync(60_000);
      await run;
      expect(registry.get(check.stateAtom).running).toBe(false);
      expect(rows()[0]?.status).toContain("could not be checked");
    } finally {
      vi.useRealTimers();
    }
  });
});
