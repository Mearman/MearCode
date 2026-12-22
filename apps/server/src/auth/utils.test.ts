import { describe, expect, it } from "vite-plus/test";

import {
  deriveAuthClientMetadata,
  isDirectRouteRequest,
  isDirectSameHostRequest,
  isTailscalePeerRequest,
  resolveSessionCookieName,
} from "./utils.ts";

describe("deriveAuthClientMetadata", () => {
  it("records the forwarded client address of a request proxied by Tailscale Serve", () => {
    const metadata = deriveAuthClientMetadata({
      request: {
        headers: {
          "x-forwarded-for": "100.64.0.2",
          "x-forwarded-host": "host-a.tailnet-name.ts.net",
          "x-forwarded-proto": "https",
        },
        source: { remoteAddress: "127.0.0.1" },
      } as never,
    });

    expect(metadata.ipAddress).toBe("100.64.0.2");

    const direct = deriveAuthClientMetadata({
      request: {
        headers: { "x-forwarded-for": "100.64.0.2" },
        source: { remoteAddress: "192.168.1.20" },
      } as never,
    });
    expect(direct.ipAddress).toBe("192.168.1.20");
  });
});

describe("isDirectRouteRequest", () => {
  it.each([
    { route: "this machine", peer: "127.0.0.1", headers: {}, direct: true },
    {
      route: "a tailnet peer",
      peer: "100.101.102.103",
      headers: {},
      direct: true,
      tailscalePeer: true,
    },
    {
      route: "a tailnet IPv6 peer",
      peer: "fd7a:115c:a1e0::1",
      headers: {},
      direct: true,
      tailscalePeer: true,
    },
    // The proxy's address is on the tailnet; the client behind it may not be.
    {
      route: "a proxy on another tailnet machine",
      peer: "100.101.102.103",
      headers: { "x-forwarded-for": "203.0.113.7" },
      direct: true,
    },
    {
      route: "Tailscale Serve",
      peer: "127.0.0.1",
      headers: { "x-forwarded-for": "100.101.102.103" },
      direct: true,
    },
    // cloudflared reaches the server on loopback, so only its headers show the tunnel.
    {
      route: "a T3 Connect tunnel",
      peer: "127.0.0.1",
      headers: { "x-forwarded-for": "203.0.113.7", "cf-ray": "8f1-SJC" },
      direct: false,
    },
    {
      route: "a tunnel that hides the client address",
      peer: "127.0.0.1",
      headers: { "cf-ray": "8f1-SJC" },
      direct: false,
    },
    {
      route: "a public reverse proxy",
      peer: "127.0.0.1",
      headers: { "x-forwarded-for": "203.0.113.7" },
      direct: false,
    },
    {
      route: "a local proxy that only sets Forwarded",
      peer: "127.0.0.1",
      headers: { forwarded: "for=203.0.113.7" },
      direct: false,
    },
    { route: "a LAN peer", peer: "192.168.1.20", headers: {}, direct: true },
    {
      route: "a reverse proxy on the LAN",
      peer: "192.168.1.20",
      headers: { "x-forwarded-for": "203.0.113.7" },
      direct: false,
    },
    { route: "a public peer", peer: "203.0.113.7", headers: {}, direct: false },
  ])("$route is direct: $direct", ({ peer, headers, direct, tailscalePeer = false }) => {
    const request = { headers, source: { remoteAddress: peer } } as never;
    expect(isDirectRouteRequest(request)).toBe(direct);
    // Only a peer the server sees on Tailscale itself vouches for a name the client dialed.
    expect(isTailscalePeerRequest(request)).toBe(tailscalePeer);
  });
});

describe("session cookie isolation", () => {
  it("isolates loopback web servers by port and server state", () => {
    const first = resolveSessionCookieName({
      mode: "web",
      port: 5775,
      host: "127.0.0.1",
      instanceKey: "/tmp/t3-agent-one",
      environmentId: "environment-one",
      development: true,
    });
    const second = resolveSessionCookieName({
      mode: "web",
      port: 5775,
      host: "127.0.0.1",
      instanceKey: "/tmp/t3-agent-two",
      environmentId: "environment-two",
      development: true,
    });

    expect(first).toMatch(/^t3_session_5775_[a-f0-9]{12}$/);
    expect(second).toMatch(/^t3_session_5775_[a-f0-9]{12}$/);
    expect(first).not.toBe(second);
  });

  // regression: #8085 isolate remote web session cookies
  it("isolates remote web servers by server state", () => {
    const first = resolveSessionCookieName({
      mode: "web",
      port: 3773,
      host: "192.168.1.50",
      instanceKey: "/srv/t3-one",
      environmentId: "environment-one",
      development: false,
    });
    const second = resolveSessionCookieName({
      mode: "web",
      port: 5775,
      host: "192.168.1.50",
      instanceKey: "/srv/t3-two",
      environmentId: "environment-two",
      development: false,
    });

    expect(first).toMatch(/^t3_session_[a-f0-9]{12}$/);
    expect(second).toMatch(/^t3_session_[a-f0-9]{12}$/);
    expect(first).not.toBe(second);
  });
});

describe("isDirectSameHostRequest", () => {
  const request = (input: {
    readonly peer: string;
    readonly local?: string;
    readonly headers?: Record<string, string>;
  }) =>
    ({
      source: { socket: { remoteAddress: input.peer, localAddress: input.local ?? input.peer } },
      headers: { host: "127.0.0.1:3774", ...input.headers },
    }) as unknown as Parameters<typeof isDirectSameHostRequest>[0];

  it("accepts a loopback peer, and one at the single address the server binds", () => {
    expect(isDirectSameHostRequest(request({ peer: "127.0.0.1" }))).toBe(true);
    expect(isDirectSameHostRequest(request({ peer: "::1", headers: { host: "[::1]:3774" } }))).toBe(
      true,
    );
    expect(
      isDirectSameHostRequest(
        request({
          peer: "192.168.1.5",
          local: "192.168.1.5",
          headers: { host: "192.168.1.5:3774" },
        }),
      ),
    ).toBe(true);
  });

  it("refuses another host, a proxied request, a browser and a foreign Host", () => {
    expect(
      isDirectSameHostRequest(
        request({
          peer: "192.168.1.9",
          local: "192.168.1.5",
          headers: { host: "192.168.1.5:3774" },
        }),
      ),
    ).toBe(false);
    for (const headers of [
      { "x-forwarded-for": "10.0.0.2" },
      { forwarded: "for=10.0.0.2" },
      { origin: "https://example.com" },
      { host: "attacker.example:3774" },
    ]) {
      expect(isDirectSameHostRequest(request({ peer: "127.0.0.1", headers }))).toBe(false);
    }
  });
});
