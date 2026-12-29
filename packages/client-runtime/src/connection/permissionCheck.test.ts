import type { ServerConfig } from "@t3tools/contracts/server";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as Option from "effect/Option";

import { BearerConnectionProfile, type ConnectionCatalogEntry } from "./catalog.ts";
import { BearerConnectionTarget } from "./model.ts";
import {
  devicePermissionNotices,
  localNetworkAddresses,
  machineCheckView,
  type MachineCheckOutcome,
  type MachineCheckTarget,
  readLocalNetworkBlock,
} from "./permissionCheck.ts";

const nowMs = Date.UTC(2026, 0, 1);
const machine = (more: {
  readonly permissionCheck?: boolean;
  readonly blockedPaths?: ServerConfig["blockedPaths"];
  readonly phase?: MachineCheckTarget["phase"];
}): MachineCheckTarget => ({
  hostLabel: "Mac mini",
  phase: more.phase ?? "connected",
  serverConfig: {
    environment: {
      platform: { os: "darwin", arch: "arm64" },
      capabilities: {
        repositoryIdentity: true,
        ...(more.permissionCheck === false ? {} : { permissionCheck: true }),
      },
    } as ServerConfig["environment"],
    ...(more.blockedPaths === undefined ? {} : { blockedPaths: more.blockedPaths }),
  },
});

describe("permission check", () => {
  it("lists only the permission this device denied, with its fix", () => {
    const notices = devicePermissionNotices(["camera"]);
    expect(notices).toHaveLength(1);
    expect(notices[0]!.title).toContain("camera");
    expect(notices[0]!.fix).toContain("allow the camera");
  });

  // A Mac answers for a machine that is off as it does for one it blocks.
  it("clears a Mac once one local address was not refused, and believes iOS", async () => {
    const causes = {
      blocked: "local_network_macos",
      denied: "local_network_ios",
      reached: null,
    } as const;
    const read = (...addresses: ReadonlyArray<keyof typeof causes>) =>
      readLocalNetworkBlock(addresses, async (address) => causes[address as keyof typeof causes]);
    expect(await read("blocked", "blocked")).toBe("local_network_macos");
    expect(await read("blocked", "reached")).toBeNull();
    expect(await read("denied", "reached")).toBe("local_network_ios");
    expect(await read()).toBeNull();
  });

  it("says that nothing is missing only after a complete check", () => {
    const status = (target: MachineCheckTarget, outcome: MachineCheckOutcome | undefined) =>
      machineCheckView(target, outcome === undefined ? undefined : { outcome }, nowMs).status;
    expect(status(machine({}), "complete")).toBe("Nothing is missing.");
    const others = [
      status(machine({}), "incomplete"),
      status(machine({}), "failed"),
      status(machine({}), undefined),
      status(machine({ permissionCheck: false }), undefined),
      status(machine({ phase: "reconnecting" }), "complete"),
    ];
    expect(new Set(others).size).toBe(others.length);
    expect(others).not.toContain("Nothing is missing.");
    expect(others).not.toContain(null);
  });

  it("drops a place from the list as soon as the machine reports that it recovered", () => {
    const blocked = {
      path: "/work/app",
      operation: "read-folder",
      cause: "privacy",
      since: "2026-01-01T00:00:00.000Z",
    } as const;
    const before = machineCheckView(
      machine({ blockedPaths: [blocked] }),
      { outcome: "complete" },
      nowMs,
    );
    expect(before.notices).toHaveLength(1);
    expect(before.status).toBeNull();
    expect(machineCheckView(machine({}), { outcome: "complete" }, nowMs).notices).toEqual([]);
  });

  it("does not say that nothing is missing when the reply names a place the list lacks", () => {
    const view = machineCheckView(
      machine({}),
      {
        outcome: "complete",
        reply: [
          {
            path: "/work/app",
            operation: "read-folder",
            cause: "privacy",
            since: "2026-01-01T00:00:00.000Z",
          },
        ],
      },
      nowMs,
    );
    expect(view.status).toBeNull();
    expect(view.notices).toHaveLength(1);
  });

  // A stock server has no check, so an update or a restart would not give it one.
  it("does not tell a machine without the check to update or restart", () => {
    const { status } = machineCheckView(machine({ permissionCheck: false }), undefined, nowMs);
    expect(status).not.toMatch(/update|restart/i);
  });

  it("asks every saved address before it calls a Mac blocked", async () => {
    const entry = (index: number) => {
      const environmentId = EnvironmentId.make(`m${index}`);
      const connectionId = `c${index}`;
      const httpBaseUrl = `http://192.168.1.${index}:3773/`;
      return {
        enabled: true,
        target: new BearerConnectionTarget({ environmentId, label: "Desk", connectionId }),
        profile: Option.some(
          new BearerConnectionProfile({
            connectionId,
            environmentId,
            label: "Desk",
            httpBaseUrl,
            wsBaseUrl: httpBaseUrl.replace("http", "ws"),
          }),
        ),
      } as ConnectionCatalogEntry;
    };
    const addresses = localNetworkAddresses(Array.from({ length: 9 }, (_, index) => entry(index)));
    expect(
      await readLocalNetworkBlock(addresses, async (address) =>
        address.startsWith("http://192.168.1.8:") ? null : "local_network_macos",
      ),
    ).toBeNull();
  });
});
