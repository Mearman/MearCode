import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import { BearerConnectionProfile, type ConnectionRoute } from "./catalog.ts";
import {
  BearerConnectionTarget,
  ConnectionBlockedError,
  type ConnectionFailureCause,
  ConnectionTransientError,
} from "./model.ts";
import { explainingFailure, routeHealthText, routeOrigin } from "./routeHealth.ts";
import { mergeLearnedRoutes } from "./routes.ts";

const silence = new ConnectionTransientError({ reason: "timeout", detail: "silent" });
const machine = new ConnectionTransientError({ reason: "transport", detail: "machine" });
const refusal = new ConnectionBlockedError({
  reason: "authentication",
  hop: "server",
  detail: "refused",
});
const relayRefusal = new ConnectionBlockedError({
  reason: "authentication",
  hop: "relay",
  detail: "relay refused",
});

describe("explainingFailure", () => {
  const recorded = [
    { error: silence, answered: false },
    { error: machine, answered: true },
    { error: refusal, answered: true },
  ];

  it("ranks a refusal over the machine's error over silence", () => {
    expect(explainingFailure(recorded, silence)).toBe(refusal);
    expect(explainingFailure(recorded.slice(0, 2), silence)).toBe(machine);
    expect(explainingFailure(recorded.slice(0, 1), silence)).toBe(silence);
  });

  it("does not let a T3 Connect refusal explain another route", () => {
    expect(explainingFailure([{ error: relayRefusal, answered: false }], silence)).toBe(silence);
  });

  it("ranks what the system said it blocked over silence and under a refusal", () => {
    const denied = new ConnectionTransientError({
      reason: "network",
      hop: "device",
      failureCause: "local_network_ios",
      detail: "denied",
    });
    expect(explainingFailure([{ error: denied, answered: false }], silence)).toBe(denied);
    expect(explainingFailure([{ error: denied, answered: false }, ...recorded], silence)).toBe(
      refusal,
    );
  });

  it("ranks a possible cause over silence and under one that T3 Connect reported", () => {
    const failed = (hop: "tunnel" | "server", failureCause: ConnectionFailureCause) => ({
      error: new ConnectionTransientError({ reason: "network", hop, failureCause, detail: hop }),
      answered: false,
    });
    const tunnel = failed("tunnel", "tunnel_down");
    for (const cause of [
      "local_network_macos",
      "local_network_browser",
      "certificate_possible",
    ] as const) {
      const guess = failed("server", cause);
      expect(explainingFailure([guess], silence)).toBe(guess.error);
      expect(explainingFailure([guess, tunnel], guess.error)).toBe(tunnel.error);
      expect(explainingFailure([guess, tunnel], silence)).toBe(tunnel.error);
    }
  });

  it("ranks what the system blocked on one route under what T3 Connect reported about the machine", () => {
    const transient = (
      fields: Omit<ConstructorParameters<typeof ConnectionTransientError>[0], "detail">,
    ) => ({ error: new ConnectionTransientError({ ...fields, detail: "x" }), answered: false });
    for (const failureCause of ["local_network_ios", "certificate_untrusted"] as const) {
      const blocked = transient({ reason: "network", hop: "device", failureCause });
      for (const reported of [
        transient({ reason: "endpoint-unavailable", hop: "tunnel", failureCause: "tunnel_down" }),
        transient({ reason: "timeout", hop: "tunnel", failureCause: "timeout" }),
        transient({
          reason: "endpoint-unavailable",
          hop: "server",
          failureCause: "origin_unreachable",
        }),
      ]) {
        expect(explainingFailure([blocked, reported], blocked.error)).toBe(reported.error);
        expect(explainingFailure([reported, blocked], reported.error)).toBe(reported.error);
      }
      // Another direct route that only got no answer says less.
      const unanswered = transient({ reason: "timeout", hop: "server" });
      expect(explainingFailure([unanswered, blocked], unanswered.error)).toBe(blocked.error);
      // An answer that could not be read came from the machine.
      const unreadable = transient({ reason: "remote-unavailable", hop: "server" });
      expect(explainingFailure([blocked, unreadable], blocked.error)).toBe(unreadable.error);
    }
  });

  it("ranks a failure on this device's way to T3 Connect under every direct route's", () => {
    const failed = (
      fields: Omit<ConstructorParameters<typeof ConnectionTransientError>[0], "detail">,
      answered = false,
    ) => ({ error: new ConnectionTransientError({ ...fields, detail: "x" }), answered });
    const own = [
      failed({ reason: "session-pending", hop: "device", failureCause: "sign_in_missing" }),
      failed({ reason: "relay-unavailable", hop: "relay", failureCause: "relay_error" }),
      failed({
        reason: "relay-unavailable",
        hop: "relay",
        failureCause: "relay_error",
        httpStatus: 503,
      }),
      failed({ reason: "relay-unavailable", hop: "relay", httpStatus: 429 }),
      failed({ reason: "timeout", hop: "relay" }),
      // The address answered its check, and then the token for it could not be had.
      failed({ reason: "relay-unavailable", hop: "relay", failureCause: "relay_error" }, true),
      failed({ reason: "session-pending", hop: "device", failureCause: "sign_in_missing" }, true),
    ];
    const direct = [
      failed({ reason: "network", hop: "device", failureCause: "local_network_ios" }),
      failed({ reason: "network", hop: "server", failureCause: "certificate_untrusted" }),
      failed({ reason: "network", hop: "server", failureCause: "certificate_possible" }),
      failed({ reason: "network", hop: "server" }),
    ];
    for (const relay of own) {
      for (const route of direct) {
        expect(explainingFailure([relay, route], relay.error)).toBe(route.error);
        expect(explainingFailure([relay, route], route.error)).toBe(route.error);
      }
      // Neither says more than the other, so what the attempt ended in stays.
      expect(explainingFailure([relay], silence)).toBe(silence);
    }
  });

  it("keeps a wait for approval, which says what happens next", () => {
    const pending = new ConnectionTransientError({ reason: "approval-pending", detail: "approve" });
    expect(explainingFailure(recorded, pending)).toBe(pending);
  });
});

const environmentId = EnvironmentId.make("environment-1");

function route(profile: Partial<ConstructorParameters<typeof BearerConnectionProfile>[0]>) {
  return {
    target: new BearerConnectionTarget({ environmentId, label: "Desk", connectionId: "lan" }),
    profile: Option.some(
      new BearerConnectionProfile({
        connectionId: "lan",
        environmentId,
        label: "Desk",
        httpBaseUrl: "http://192.168.1.10:3773/",
        wsBaseUrl: "ws://192.168.1.10:3773/",
        ...profile,
      }),
    ),
  } satisfies ConnectionRoute;
}

describe("routeOrigin", () => {
  it("is unknown for a route saved before it was recorded", () => {
    expect(routeOrigin(route({}))).toBe("unknown");
    expect(routeOrigin(route({ learned: true }))).toBe("reported");
  });

  it("survives the server marking the address as a Tailscale one", () => {
    const typed = route({ source: "typed" });
    const [updated] = mergeLearnedRoutes({
      entry: { target: typed.target, profile: typed.profile, enabled: true },
      activeRoute: typed,
      reported: [{ httpBaseUrl: "http://192.168.1.10:3773/", kind: "tailnet" }],
      allowInsecure: true,
    })!;
    expect(routeOrigin(updated!)).toBe("typed");
  });
});

/** The lines every client shows under a saved route. */
describe("routeHealthText", () => {
  const nowMs = 10 * 3_600_000;
  const health = {
    lastConnected: { routeId: "tailnet", at: nowMs - 3 * 3_600_000 },
    failures: new Map([["lan", { error: silence, at: nowMs - 5 * 60_000, answered: false }]]),
  };
  const text = (routeId: string, inUse = false) =>
    routeHealthText({ health, routeId, inUse, nowMs });

  it("gives a failed route its failure and the last route its time", () => {
    expect(text("lan")).toEqual({ lastWorked: null, failure: "Failed 5m ago: silent" });
    expect(text("tailnet")).toEqual({ lastWorked: "Last worked 3h ago", failure: null });
  });

  it("does not call the route in use the one that worked last", () => {
    expect(text("tailnet", true).lastWorked).toBeNull();
  });

  it("says a route worked last when its time was never recorded", () => {
    const older = { ...health, lastConnected: { routeId: "tailnet", at: null } };
    expect(
      routeHealthText({ health: older, routeId: "tailnet", inUse: false, nowMs }).lastWorked,
    ).toBe("Worked last");
  });
});
