import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import { BearerConnectionProfile, type ConnectionRoute } from "./catalog.ts";
import {
  BearerConnectionTarget,
  ConnectionBlockedError,
  ConnectionTransientError,
} from "./model.ts";
import { explainingFailure, routeOrigin } from "./routeHealth.ts";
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
