import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import * as Story from "../testkit/story/Story.ts";

const { Auth, Connection, Onboarding } = Story;

describe("Spec: Onboarding, Pairing, SSH, and Direct Pairing", () => {
  it.effect(
    "negotiates DPoP pairing with restricted scopes, adds multi-route LAN pairing, and normalizes bearer URL updates",
    () => {
      const hostA = Story.Host.define("env-pair-a", {
        label: "Studio Mac",
        httpBaseUrl: "https://studio.example.test",
        aliasOrigins: ["http://192.168.1.40:3773"],
        dpopEnabled: true,
        capabilities: {
          repositoryIdentity: true,
          connectionProbe: true,
          accessTokenRenewal: true,
          sessionKeyPairing: true,
        },
        pairingTokens: {
          "read-only-code": { scopes: ["orchestration:read"] },
        },
      });

      return Story.make({ name: "pairing-dpop-multiroute-and-url-update", hosts: [hostA] })(
        Story.Client.pair(hostA, { pairingCode: "read-only-code" }),
        Story.Client.awaitConnected(hostA, { minGeneration: 1 }),
        Onboarding.expectTokenExchangeRequest(hostA, {
          subjectToken: "read-only-code",
          omitScope: true,
          clientLabel: "Test Client",
          clientDeviceType: "desktop",
          clientOs: "macos",
        }),
        Onboarding.expectStorage(hostA, { credential: { tag: "DpopConnectionCredential" } }),

        // Targeted multi-route pairing adds LAN route.
        Story.Client.pair(hostA, {
          host: "http://192.168.1.40:3773",
          pairingCode: "lan-code",
          expectedEnvironmentId: hostA.environmentId,
        }),
        Onboarding.expectStorage(hostA, { routeCount: 2 }),

        // Pure URL update preserves connectionId, label, environmentId, and existing credential.
        Onboarding.expectBearerUrlUpdate(hostA, {
          httpBaseUrl: "https://moved.example.test/some/path",
          expectedHttpBaseUrl: "https://moved.example.test/",
          expectedWsBaseUrl: "wss://moved.example.test/",
        }),
      );
    },
  );

  it.effect("pairs with a machine that takes 12s over every answer", () => {
    const busy = Story.Host.define("env-pair-busy", {
      label: "Busy Box",
      httpBaseUrl: "https://busy.example.test",
    });

    return Story.make({ name: "pairing-with-a-busy-machine", hosts: [busy] })(
      Connection.setEndpoint(busy, { httpDelay: "12 seconds" }),
      Story.do("pair while the clock runs", (state) =>
        Effect.gen(function* () {
          const pairing = yield* state
            .onboarding()
            .registerPairing({ host: busy.options.httpBaseUrl, pairingCode: "one-time" })
            .pipe(Effect.forkChild);
          for (let answers = 0; answers < 3; answers += 1) yield* TestClock.adjust("12 seconds");
          expect(yield* Fiber.join(pairing)).toBe(busy.environmentId);
          // The one-time code is spent by the first request that arrives.
          expect(
            state.host(busy).httpRequests.filter(({ pathname }) => pathname === "/oauth/token"),
          ).toHaveLength(1);
        }),
      ),
    );
  });

  it.effect(
    "blocks pairing for protocol-incompatible, hijacked, or 401-rejected hosts while allowing self-updatable outdated hosts",
    () => {
      const hostA = Story.Host.define("env-pair-a", {
        label: "Studio Mac",
        httpBaseUrl: "https://studio.example.test",
        dpopEnabled: true,
      });
      const attacker = Story.Host.define("env-attacker-backing", {
        label: "Attacker",
        httpBaseUrl: "https://attacker.example.test",
      });
      const outdated = Story.Host.define("env-outdated-pair", {
        label: "Future Server",
        httpBaseUrl: "https://future.example.test",
        orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION + 1,
      });
      const selfUpdatable = Story.Host.define("env-self-update", {
        label: "Older Self-Updatable",
        httpBaseUrl: "https://older.example.test",
        orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION - 1,
        capabilities: {
          repositoryIdentity: true,
          connectionProbe: true,
          serverSelfUpdate: "boot-service",
        },
      });

      return Story.make({
        name: "pairing-security-and-compatibility-guards",
        hosts: [hostA, attacker, outdated, selfUpdatable],
      })(
        Story.Client.pair(hostA, { pairingCode: "init-code" }),
        Story.Client.awaitConnected(hostA, { minGeneration: 1 }),

        // Protocol-incompatible host refuses before calling /oauth/token.
        Onboarding.expectPairBlocked(outdated, {
          pairingCode: "unused-code",
          reason: "unsupported",
          expectZeroTokenExchanges: true,
        }),

        // Untargeted hijack: attacker advertising hostA's environmentId is rejected without calling /oauth/token.
        Auth.setIdentity(attacker, hostA.environmentId),
        Onboarding.expectPairBlocked(attacker, {
          pairingCode: "hijack-code",
          reason: "configuration",
          expectZeroTokenExchanges: true,
        }),

        // Failed 401 preserves traceId and leaves disabled entry untouched.
        Story.Client.setEnabled(hostA, false),
        Story.Host.configure(hostA, "401 /oauth/token once", (h) =>
          h.setTokenExchangeBehavior({ status: 401, traceId: "trace-bad-code", once: true }),
        ),
        Onboarding.expectPairBlocked(hostA, {
          pairingCode: "bad-code",
          expectedEnvironmentId: hostA.environmentId,
          reason: "authentication",
          traceId: "trace-bad-code",
        }),
        Connection.expectStorage(hostA, { disabled: true }),

        // Outdated self-updatable host can be paired without unsupported rejection.
        Story.Client.pair(selfUpdatable, { pairingCode: "self-update-code" }),
        Connection.expectEntry(selfUpdatable, { unsupported: false }),
      );
    },
  );

  it.effect(
    "upgrades learned LAN route via pairDirectly and revokes pairing link on wrong-machine impersonation",
    () => {
      const relayHost = Story.Host.define("env-pair-relay", {
        label: "Relay Studio",
        httpBaseUrl: "https://relay-studio.example.test",
        aliasOrigins: ["http://192.168.1.44:3773"],
        dpopEnabled: true,
        capabilities: {
          repositoryIdentity: true,
          connectionProbe: true,
          accessTokenRenewal: true,
          sessionKeyPairing: true,
        },
      });

      return Story.make({
        name: "pair-directly-over-t3-connect",
        initialCloudAccount: { accountId: "account-1" },
        hosts: [relayHost],
      })(
        Story.Relay.linkHost(relayHost, { httpBaseUrl: "https://relay-studio.example.test" }),
        Story.Client.registerRelay(relayHost),
        Story.Client.awaitConnected(relayHost, { minGeneration: 1 }),
        Connection.pushDiscovery(relayHost, {
          directEndpoints: [{ httpBaseUrl: "http://192.168.1.44:3773", kind: "lan" }],
        }),
        Story.settle(12),

        Auth.setIdentity(relayHost, "someone-else", { origin: "http://192.168.1.44:3773" }),
        Onboarding.pairDirectly(relayHost, {
          expectFailure: true,
          expectRevokedPairingLinks: ["link-1"],
        }),

        Auth.setIdentity(relayHost, null, { origin: "http://192.168.1.44:3773" }),
        Onboarding.pairDirectly(relayHost),
        Onboarding.expectRoutes(relayHost, { pairedOverConnect: true }),
      );
    },
  );

  it.effect(
    "rolls back mismatched SSH provision and connects after 4-minute slow prepare rotating bearer token",
    () => {
      const sshHost = Story.Host.define("env-ssh-1", {
        label: "SSH Devbox",
        httpBaseUrl: "http://127.0.0.1:4100",
        acceptedBearerTokens: ["ssh-token-1", "ssh-token-2"],
      });

      return Story.make({ name: "ssh-provision-rollback-and-slow-prepare", hosts: [sshHost] })(
        // Provision mismatch rolls back and calls finishTunnelClaim(false).
        Onboarding.configureSsh(sshHost, {
          provision: {
            environmentId: "wrong-ssh-env",
            label: "Wrong SSH",
            bearerToken: "unused-ssh-token",
          },
        }),
        Onboarding.registerSsh({
          expectedEnvironmentId: sshHost.environmentId,
          expectFailure: true,
        }),
        Onboarding.expectSsh({ tunnelClaims: [false] }),
        Onboarding.expectStorage(sshHost, { routeCount: 0 }),

        // Successful provision retains tunnel claim and connects after 4-minute slow prepare rotating token.
        Onboarding.configureSsh(sshHost, {
          provision: { label: "SSH Devbox", bearerToken: "ssh-token-1" },
          prepare: { firstAttemptDelay: "4 minutes", firstAttemptBearerToken: "ssh-token-2" },
        }),
        Onboarding.registerSsh(),
        Onboarding.expectSsh({ tunnelClaims: [false, true] }),
        Story.advance("4 minutes"),
        Story.advance("1 second"),
        Story.Client.awaitConnected(sshHost, { minGeneration: 1 }),
        Onboarding.expectSsh({ prepareOffer: [0, "ssh-token-1"] }),
        Onboarding.expectStorage(sshHost, { storedBearerToken: "ssh-token-2" }),
      );
    },
  );

  it.effect(
    "revokes PR routing consent atomically on SSH hostname change and cleans up state on removal",
    () => {
      const sshHost = Story.Host.define("env-ssh-pr", {
        label: "SSH Devbox",
        httpBaseUrl: "http://127.0.0.1:4101",
        acceptedBearerTokens: ["ssh-token-1", "ssh-token-2"],
      });

      return Story.make({ name: "ssh-pr-consent-revocation-and-teardown", hosts: [sshHost] })(
        Onboarding.configureSsh(sshHost, {
          provision: { label: "SSH Devbox", bearerToken: "ssh-token-1" },
          prepare: {
            firstAttemptBearerToken: "ssh-token-2",
            renameHostnameAtAttempt: { attempt: 3, hostname: "renamed-devbox.internal" },
          },
        }),
        Onboarding.registerSsh(),
        Story.Client.awaitConnected(sshHost, { minGeneration: 1 }),

        Connection.setPrRoutingPermission(sshHost, "read-write"),
        Connection.expectEntry(sshHost, { prRoutingPermission: "read-write" }),

        // Attempt 2: unchanged hostname preserves read-write permission.
        Onboarding.prepareRoute(sshHost),
        Connection.expectEntry(sshHost, { prRoutingPermission: "read-write" }),
        Onboarding.expectSsh({ prepareOffer: [1, "ssh-token-2"] }),

        // Attempt 3: hostname change while permission store fails rolls back profile and keeps read-write.
        Connection.injectStorageFault({
          hook: "prPermissionWrite",
          message: "permission store locked",
        }),
        Onboarding.prepareRoute(sshHost, { expectFailure: true }),
        Connection.expectEntry(sshHost, { prRoutingPermission: "read-write" }),
        Onboarding.expectStorage(sshHost, { sshProfileHostname: "devbox.internal" }),

        // Attempt 4: recovered permission store revokes consent to "off" and updates profile hostname.
        Connection.injectStorageFault({ hook: "prPermissionWrite", clear: true }),
        Onboarding.prepareRoute(sshHost),
        Connection.expectEntry(sshHost, { prRoutingPermission: "off" }),
        Onboarding.expectStorage(sshHost, { sshProfileHostname: "renamed-devbox.internal" }),

        // Explicit removal deletes profile, credential, DPoP cache, and calls ssh.disconnect.
        Onboarding.seedStaleDpopToken(sshHost),
        Story.Client.remove(sshHost),
        Onboarding.expectStorage(sshHost, { removedCleanly: { expectedSshDisconnects: 1 } }),
      );
    },
  );

  it.effect(
    "falls back to bearer on legacy hosts, clears flags on re-pair, protects platform primary, and rejects duplicate SSH",
    () => {
      const legacyHost = Story.Host.define("env-legacy-no-renew", {
        label: "Legacy No-Renew",
        httpBaseUrl: "https://legacy-norenew.example.test",
        capabilities: {
          repositoryIdentity: true,
          sessionKeyPairing: false,
          accessTokenRenewal: false,
        },
      });
      const primaryHost = Story.Host.define("env-platform-primary", {
        label: "Local Primary",
        httpBaseUrl: "http://127.0.0.1:4100",
      });

      return Story.make({
        name: "onboarding-fallbacks-and-duplicate-guards",
        hosts: [legacyHost, primaryHost],
      })(
        // Older host without accessTokenRenewal falls back to BearerConnectionCredential.
        Story.Client.pair(legacyHost, { pairingCode: "legacy-code" }),
        Onboarding.expectStorage(legacyHost, { someCredentialTag: "BearerConnectionCredential" }),

        // Re-pairing a disabled + unsupported environment re-enables it and clears compatibility flags.
        Story.Client.setEnabled(legacyHost, false),
        Connection.setCompatibility(legacyHost, {
          reason: "unsupported",
          detail: "Update server",
          serverUpdateRequired: true,
        }),
        Story.Client.pair(legacyHost, { pairingCode: "re-pair-code" }),
        Connection.expectEntry(legacyHost, { enabled: true, unsupported: false }),
        Onboarding.expectRoutes(legacyHost, { serverUpdateRequiredCleared: true }),

        // Pairing an ID owned by a platform-managed primary leaves it untouched.
        Story.Client.setPlatformPrimary(primaryHost),
        Story.Client.awaitConnected(primaryHost),
        Story.Client.pair(primaryHost, { pairingCode: "primary-code" }),
        Connection.expectEntry(primaryHost, {
          targetTag: "PrimaryConnectionTarget",
          alternateRouteCount: 0,
        }),

        // Untargeted registerSsh matching an already-saved env blocks without mutating and releases tunnel claim.
        Onboarding.configureSsh(legacyHost, {
          provision: {
            label: "Legacy SSH",
            bearerToken: "ssh-dup-token",
            wsBaseUrl: "wss://legacy-norenew.example.test",
            pairingToken: "ssh-dup-pair",
            tunnelClaim: "claim-dup",
          },
        }),
        Onboarding.registerSsh({ alias: "legacy-ssh", expectFailure: true }),
        Onboarding.expectSsh({ tunnelClaims: [false] }),
      );
    },
  );

  it.effect(
    "refuses pairDirectly without minting pairing tokens when sessionKeyPairing is absent or manual route is active",
    () => {
      const hybridHost = Story.Host.define("env-hybrid", {
        label: "Hybrid Box",
        httpBaseUrl: "https://hybrid-relay.example.test",
        aliasOrigins: ["http://192.168.1.88:3773", "http://192.168.1.98:3773"],
        dpopEnabled: true,
        capabilities: {
          repositoryIdentity: true,
          connectionProbe: true,
          accessTokenRenewal: true,
          sessionKeyPairing: true,
        },
      });

      return Story.make({
        name: "pair-directly-security-boundaries",
        initialCloudAccount: { accountId: "account-1" },
        hosts: [hybridHost],
      })(
        Story.Relay.linkHost(hybridHost, { httpBaseUrl: "https://hybrid-relay.example.test" }),
        Story.Client.registerRelay(hybridHost),
        Story.Client.awaitConnected(hybridHost, { minGeneration: 1 }),
        Connection.pushDiscovery(hybridHost, {
          directEndpoints: [{ httpBaseUrl: "http://192.168.1.88:3773", kind: "lan" }],
        }),
        Story.settle(12),

        // Host without sessionKeyPairing capability refuses pairDirectly without minting a token.
        Story.Host.configure(hybridHost, "disable sessionKeyPairing", (h) => {
          h.descriptor = {
            ...h.descriptor,
            capabilities: { ...h.descriptor.capabilities, sessionKeyPairing: false },
          };
        }),
        Story.advance("7 seconds"),
        Story.Client.reconnect(hybridHost),
        Onboarding.pairDirectly(hybridHost, { expectFailure: true, expectZeroPairingMints: true }),

        // Active manual bearer route also refuses pairDirectly without minting a token.
        Story.Host.configure(hybridHost, "enable sessionKeyPairing", (h) => {
          h.descriptor = {
            ...h.descriptor,
            capabilities: { ...h.descriptor.capabilities, sessionKeyPairing: true },
          };
        }),
        Story.Client.registerBearer(hybridHost, {
          connectionId: `bearer:manual:${hybridHost.environmentId}`,
          httpBaseUrl: "http://192.168.1.98:3773",
          wsBaseUrl: "ws://192.168.1.98:3773",
          bearerToken: "manual-tok",
          label: "Hybrid Box",
        }),
        Story.Client.awaitConnected(hybridHost),
        Onboarding.pairDirectly(hybridHost, { expectFailure: true, expectZeroPairingMints: true }),
      );
    },
  );

  it.effect(
    "preserves manual routes on hybrid sign-out, removes t3-connect paired env, and rejects stale directPairing generations",
    () => {
      const hybridHost = Story.Host.define("env-hybrid", {
        label: "Hybrid Box",
        httpBaseUrl: "https://hybrid-relay.example.test",
        aliasOrigins: ["http://192.168.1.98:3773"],
        dpopEnabled: true,
        capabilities: {
          repositoryIdentity: true,
          connectionProbe: true,
          accessTokenRenewal: true,
          sessionKeyPairing: true,
        },
      });
      const pairedConnectHost = Story.Host.define("env-paired-connect", {
        label: "Paired-Over-Connect",
        httpBaseUrl: "https://paired-connect.example.test",
        aliasOrigins: ["http://192.168.1.89:3773"],
        dpopEnabled: true,
        capabilities: {
          repositoryIdentity: true,
          connectionProbe: true,
          accessTokenRenewal: true,
          sessionKeyPairing: true,
        },
      });

      return Story.make({
        name: "hybrid-signout-and-stale-direct-pairing",
        initialCloudAccount: { accountId: "account-1" },
        hosts: [hybridHost, pairedConnectHost],
      })(
        Story.Relay.linkHost(hybridHost, { httpBaseUrl: "https://hybrid-relay.example.test" }),
        Story.Relay.linkHost(pairedConnectHost, {
          httpBaseUrl: "https://paired-connect.example.test",
        }),
        Story.Client.registerRelay(hybridHost),
        Story.Client.registerBearer(hybridHost, {
          connectionId: `bearer:manual:${hybridHost.environmentId}`,
          httpBaseUrl: "http://192.168.1.98:3773",
          wsBaseUrl: "ws://192.168.1.98:3773",
          bearerToken: "manual-tok",
          label: "Hybrid Box",
        }),
        Story.Client.registerRelay(pairedConnectHost),
        Story.Client.awaitConnected(pairedConnectHost, { minGeneration: 1 }),
        Connection.pushDiscovery(pairedConnectHost, {
          directEndpoints: [{ httpBaseUrl: "http://192.168.1.89:3773", kind: "lan" }],
        }),
        Story.settle(12),
        Onboarding.rememberRelayGeneration(pairedConnectHost, "before-signout"),
        Onboarding.pairDirectly(pairedConnectHost),

        Story.Relay.signOut(),
        Connection.expectEntry(pairedConnectHost, { present: false }),
        Onboarding.expectRoutes(hybridHost, {
          includes: ["BearerConnectionTarget"],
          excludes: ["RelayConnectionTarget"],
        }),

        Story.Relay.signIn("account-1"),
        Story.Client.registerRelay(pairedConnectHost),
        Onboarding.expectStaleDirectPairingRejected(pairedConnectHost, {
          rememberedKey: "before-signout",
          httpBaseUrl: "http://192.168.1.89:3773",
          wsBaseUrl: "ws://192.168.1.89:3773",
        }),
      );
    },
  );

  it.effect("saves where each paired address came from, or nothing when it is not known", () => {
    const pasted = Story.Host.define("env-source-pasted", {
      label: "Pasted Box",
      httpBaseUrl: "https://pasted.example.test",
    });
    const typed = Story.Host.define("env-source-typed", {
      label: "Typed Box",
      httpBaseUrl: "https://typed.example.test",
    });
    const prefilled = Story.Host.define("env-source-unknown", {
      label: "Prefilled Box",
      httpBaseUrl: "https://prefilled.example.test",
    });

    return Story.make({ name: "route-sources", hosts: [pasted, typed, prefilled] })(
      Story.Client.pair(pasted, { source: "pairing-link" }),
      Story.Client.pair(typed, { source: "typed" }),
      Story.Client.pair(prefilled),
      Story.settle(),
      Onboarding.expectRouteSources(pasted, { "https://pasted.example.test": "pairing-link" }),
      Onboarding.expectRouteSources(typed, { "https://typed.example.test": "typed" }),
      Onboarding.expectRouteSources(prefilled, { "https://prefilled.example.test": null }),
    );
  });

  // Neither saved route connects: one never answers, and the host refuses this device at the other.
  for (const choice of ["add-route", "pair-again"] as const) {
    it.effect(`a refused pairing link for a saved machine still works for "${choice}"`, () => {
      const silent = "http://192.168.1.90:3773";
      const refusing = "http://100.101.102.90:3773";
      const paired = "https://saved-again.example.test";
      const box = Story.Host.define(`env-saved-${choice}`, {
        label: "Study Box",
        httpBaseUrl: silent,
        aliasOrigins: [refusing, paired],
      });

      return Story.make({
        name: `pairing-link-for-a-saved-machine-${choice}`,
        initialNetworkStatus: "offline",
        hosts: [box],
      })(
        Connection.setEndpoint(box, { origin: silent, httpSilent: true }),
        Connection.refuseSignIn(box, refusing),
        Story.Client.registerBearer(box, { httpBaseUrl: silent, bearerToken: "saved-silent" }),
        Story.Client.registerBearer(box, { httpBaseUrl: refusing, bearerToken: "saved-refused" }),
        Story.settle(),
        Story.Network.setStatus("online"),
        Story.settle(),
        Story.advance("1 second"),
        Story.advance("5 seconds"),
        Story.settle(),

        Story.Host.configure(box, "rename itself", (host) => {
          host.descriptor = { ...host.descriptor, label: "Renamed Box" };
        }),
        Onboarding.expectPairBlocked(box, {
          host: paired,
          pairingCode: "link-code",
          reason: "configuration",
          expectZeroTokenExchanges: true,
          savedEnvironment: {
            environmentId: box.environmentId,
            label: "Study Box",
            claimedLabel: "Renamed Box",
            address: paired,
          },
        }),
        Onboarding.expectRouteTokens(box, {
          [silent]: "saved-silent",
          [refusing]: "saved-refused",
        }),

        Story.Client.pair(box, {
          host: paired,
          pairingCode: "link-code",
          expectedEnvironmentId: box.environmentId,
          ...(choice === "pair-again" ? { replaceRefusedRoutes: true } : {}),
        }),
        Story.settle(),
        Story.advance("1 second"),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),
        Onboarding.expectRouteTokens(box, {
          [silent]: "saved-silent",
          ...(choice === "add-route" ? { [refusing]: "saved-refused" } : {}),
          [paired]: `access-1-${box.environmentId}`,
        }),
        Onboarding.expectRedeemedOnce(box, {
          code: "link-code",
          origin: paired,
          savedTokens: ["saved-silent", "saved-refused"],
        }),
      );
    });
  }

  it.effect.each([
    ["with ticket sockets", false],
    ["with header sockets", true],
  ] as const)(
    "pairing again after a restart removes a refused route %s",
    ([, directWebSocketHeaders]) => {
      const accepting = "https://still-paired.example.test";
      const refusing = "http://100.101.102.91:3773";
      const paired = "https://after-restart.example.test";
      const box = Story.Host.define("env-saved-restart", {
        label: "Study Box",
        httpBaseUrl: accepting,
        aliasOrigins: [refusing, paired],
      });

      return Story.make({
        name: "pair-again-after-restart",
        connection: { directWebSocketHeaders },
        initialNetworkStatus: "offline",
        hosts: [box],
      })(
        Connection.refuseSignIn(box, refusing),
        Story.Client.registerBearer(box, { httpBaseUrl: accepting, bearerToken: "saved-accepted" }),
        Story.Client.registerBearer(box, { httpBaseUrl: refusing, bearerToken: "saved-refused" }),
        Story.Client.restart(),

        Story.Client.pair(box, {
          host: paired,
          pairingCode: "restart-code",
          expectedEnvironmentId: box.environmentId,
          replaceRefusedRoutes: true,
        }),
        Onboarding.expectRouteTokens(box, {
          [accepting]: "saved-accepted",
          [paired]: `access-1-${box.environmentId}`,
        }),
        Story.settle(),
        Story.Network.setStatus("online"),
        Story.settle(),
        Story.advance("1 second"),
        Story.Client.awaitConnected(box),
        Onboarding.expectRedeemedOnce(box, {
          code: "restart-code",
          origin: paired,
          savedTokens: ["saved-accepted", "saved-refused"],
        }),
      );
    },
  );

  // An edited route keeps the id of the address it was first paired at.
  for (const [answer, options, edited] of [
    ["added as a route", {}, "accepted"],
    ["paired again", { replaceRefusedRoutes: true }, "accepted"],
    ["paired again", { replaceRefusedRoutes: true }, "refused"],
  ] as const) {
    it.effect(`a link to the first address of an edited, ${edited} route is ${answer}`, () => {
      const first = "https://first-address.example.test";
      const second = "https://second-address.example.test";
      const box = Story.Host.define(`env-edited-${edited}-${answer.replaceAll(" ", "-")}`, {
        label: "Study Box",
        httpBaseUrl: first,
        aliasOrigins: [second],
      });

      return Story.make({ name: `pair-at-an-edited-away-address-${edited}`, hosts: [box] })(
        Story.Client.pair(box, { host: first, pairingCode: "first-code" }),
        Onboarding.editAddress(box, second),
        edited === "refused" && Connection.refuseSignIn(box, second),
        edited === "refused" && Story.Client.restart(),
        Story.Client.pair(box, {
          host: first,
          pairingCode: "second-code",
          expectedEnvironmentId: box.environmentId,
          ...options,
        }),
        Onboarding.expectRouteTokens(box, {
          ...(edited === "accepted" ? { [second]: `access-1-${box.environmentId}` } : {}),
          [first]: `access-2-${box.environmentId}`,
        }),
      );
    });
  }

  // The learned route signs in with the token of the route it was learned over.
  for (const again of ["first", "current"] as const) {
    it.effect(`pairing again at an edited route's ${again} address keeps its learned route`, () => {
      const first = "http://192.168.1.95:3773";
      const second = "http://192.168.1.96:3773";
      const learned = "http://192.168.1.97:3773";
      const pairedAgain = again === "first" ? first : second;
      const box = Story.Host.define(`env-edited-learned-${again}`, {
        label: "Study Box",
        httpBaseUrl: first,
        aliasOrigins: [second, learned],
      });
      const pairAgain = (pairingCode: string) =>
        Story.Client.pair(box, {
          host: pairedAgain,
          pairingCode,
          expectedEnvironmentId: box.environmentId,
        });

      return Story.make({ name: `pair-again-keeps-learned-${again}`, hosts: [box] })(
        Story.Client.pair(box, { host: first, pairingCode: "first-code" }),
        Onboarding.editAddress(box, second),
        again === "first" && pairAgain("second-code"),
        Story.settle(),
        Story.advance("1 second"),
        Story.Client.awaitConnected(box),
        Connection.pushDiscovery(box, {
          directEndpoints: [{ httpBaseUrl: learned, kind: "lan" }],
        }),
        Story.settle(2),
        Onboarding.expectLearnedRouteToken(
          box,
          learned,
          `access-${again === "first" ? 2 : 1}-${box.environmentId}`,
        ),

        pairAgain("last-code"),
        Onboarding.expectLearnedRouteToken(
          box,
          learned,
          `access-${again === "first" ? 3 : 2}-${box.environmentId}`,
        ),
      );
    });
  }

  it.effect("a silent saved route holds up the question to it, never a code already sent", () => {
    const silent = "http://192.168.1.94:3773";
    const paired = "https://past-the-silent.example.test";
    const box = Story.Host.define("env-saved-silent", {
      label: "Study Box",
      httpBaseUrl: silent,
      aliasOrigins: [paired],
    });

    return Story.make({
      name: "pair-again-past-a-silent-route",
      initialNetworkStatus: "offline",
      hosts: [box],
    })(
      Connection.setEndpoint(box, { origin: silent, httpSilent: true }),
      Story.Client.registerBearer(box, { httpBaseUrl: silent, bearerToken: "saved-silent" }),
      Onboarding.startPairing(box, {
        host: paired,
        pairingCode: "held-code",
        expectedEnvironmentId: box.environmentId,
        replaceRefusedRoutes: true,
      }),
      Story.advance("1 second"),
      Onboarding.expectTokenExchanges(box, 0),
      Story.advance("2 seconds"),
      Story.settle(12),
      Onboarding.expectTokenExchanges(box, 1),
      Onboarding.expectRouteTokens(box, {
        [silent]: "saved-silent",
        [paired]: `access-1-${box.environmentId}`,
      }),
    );
  });

  it.effect(
    "a machine saved while its code is being exchanged offers no answer for the spent code",
    () => {
      const saved = "https://saved-first.example.test";
      const paired = "https://saved-second.example.test";
      const box = Story.Host.define("env-overtaken", {
        label: "Study Box",
        httpBaseUrl: saved,
        aliasOrigins: [paired],
      });

      return Story.make({ name: "pairing-overtaken-by-another-save", hosts: [box] })(
        Onboarding.expectPairOvertaken(box, {
          host: paired,
          pairingCode: "overtaken-code",
          saving: Story.Client.registerBearer(box, {
            httpBaseUrl: saved,
            bearerToken: "saved-first",
          }),
        }),
        Onboarding.expectRouteTokens(box, { [saved]: "saved-first" }),
      );
    },
  );

  it.effect("adding a saved machine over SSH asks before the host issues a session", () => {
    const saved = "https://saved-over-ssh.example.test";
    const box = Story.Host.define("env-saved-ssh", { label: "Study Box", httpBaseUrl: saved });

    return Story.make({ name: "ssh-to-a-saved-machine", hosts: [box] })(
      Story.Client.registerBearer(box, { bearerToken: "saved-bearer" }),
      Onboarding.configureSsh(box, {
        provision: { label: "Renamed Box", bearerToken: "ssh-token", tunnelClaim: "claim" },
        prepare: {},
      }),
      Onboarding.registerSsh({
        expectSavedEnvironment: {
          environmentId: box.environmentId,
          label: "Study Box",
          claimedLabel: "Renamed Box",
          address: "devbox",
        },
      }),
      Onboarding.expectSsh({ issuedTokens: [], tunnelClaims: [false] }),

      Onboarding.registerSsh({ expectedEnvironmentId: box.environmentId }),
      Onboarding.expectSsh({ issuedTokens: ["ssh-token"], tunnelClaims: [false, true] }),
      Onboarding.expectStorage(box, { routeCount: 2 }),
    );
  });

  it.effect("pairing again removes a refused SSH route and closes only its tunnel", () => {
    const tunnel = "http://127.0.0.1:4310";
    const paired = "https://replaces-ssh.example.test";
    const box = Story.Host.define("env-refused-ssh", {
      label: "Study Box",
      httpBaseUrl: tunnel,
      aliasOrigins: [paired],
    });

    return Story.make({
      name: "pair-again-removes-ssh",
      initialNetworkStatus: "offline",
      hosts: [box],
    })(
      Onboarding.configureSsh(box, {
        provision: { label: "Study Box", bearerToken: "ssh-token" },
        prepare: {},
      }),
      Onboarding.registerSsh(),
      Connection.refuseSignIn(box, tunnel),
      Story.settle(),
      Story.Network.setStatus("online"),
      Story.settle(),
      Story.advance("1 second"),
      Story.advance("5 seconds"),
      Story.settle(),
      Connection.expectState(box, { phase: "blocked" }),

      Story.Client.pair(box, {
        host: paired,
        pairingCode: "ssh-again-code",
        expectedEnvironmentId: box.environmentId,
        replaceRefusedRoutes: true,
      }),
      Onboarding.expectRouteTokens(box, { [paired]: `access-1-${box.environmentId}` }),
      Onboarding.expectSsh({ disconnects: 1, serverStops: 0 }),
    );
  });

  it.effect("pairing again removes a learned route that signs in with a removed credential", () => {
    const refusing = "http://192.168.1.93:3773";
    const learned = "http://192.168.1.92:3773";
    const paired = "https://replaces-learned.example.test";
    const box = Story.Host.define("env-refused-learned", {
      label: "Study Box",
      httpBaseUrl: refusing,
      aliasOrigins: [learned, paired],
    });

    return Story.make({ name: "pair-again-removes-learned", hosts: [box] })(
      Story.Client.registerBearer(box, { httpBaseUrl: refusing, bearerToken: "saved-refused" }),
      Story.Client.awaitConnected(box, { minGeneration: 1 }),
      Connection.pushDiscovery(box, {
        directEndpoints: [{ httpBaseUrl: learned, kind: "lan" }],
      }),
      Story.settle(2),
      Connection.expectStorage(box, { learnedProfile: { httpBaseUrlPrefix: learned } }),
      Story.Network.setStatus("offline"),
      Connection.refuseSignIn(box, refusing),
      Story.Client.restart(),

      Story.Client.pair(box, {
        host: paired,
        pairingCode: "learned-again-code",
        expectedEnvironmentId: box.environmentId,
        replaceRefusedRoutes: true,
      }),
      Onboarding.expectRouteTokens(box, { [paired]: `access-1-${box.environmentId}` }),
    );
  });
});
