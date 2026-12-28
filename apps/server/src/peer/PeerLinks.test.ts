import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
  layerTailscaleCli,
  servePeer,
  type ServedPeer,
} from "./PeerLinks.testkit.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";
import * as PeerNameLookup from "./PeerNameLookup.ts";

/** What B's probe saw: the calling client and the modes it may start work with. */
const Probe = Schema.Struct({ caller: Schema.String, modes: Schema.String });

const ProbeToolkit = Toolkit.make(
  Tool.make("probe", {
    description: "Reports the calling client and the modes it may start work with.",
    success: Probe,
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [McpInvocationContext.McpInvocationContext],
  }),
  Tool.make("refuse", {
    description: "Always refuses.",
    success: Probe,
    failure: OrchestratorMcpFailure,
    failureMode: "return",
  }),
);

const probeHandlers = McpToolAccess.toLayer(ProbeToolkit, {
  probe: McpToolAccess.reads(() =>
    McpInvocationContext.McpInvocationContext.pipe(
      Effect.map((scope) => {
        const modes = McpInvocationContext.clientModeCeiling(scope.client);
        return {
          caller: scope.client?.label ?? "none",
          modes: `${modes.runtimeMode}/${modes.interactionMode}`,
        };
      }),
    ),
  ),
  refuse: McpToolAccess.reads(() =>
    Effect.fail(
      new OrchestratorMcpFailure({ code: "thread_not_found", message: "No such thread." }),
    ),
  ),
});

const serveB = (descriptor: ExecutionEnvironmentDescriptor) =>
  servePeer(descriptor, McpHttpServer.toolkitRegistration(ProbeToolkit, probeHandlers));

/** Environment A, which links to B. */
const makeA = (
  descriptor: ExecutionEnvironmentDescriptor,
  secrets?: typeof ServerSecretStore.layer,
  tailscale?: ReturnType<typeof layerTailscaleCli>,
) =>
  layerLinkingEnvironment(descriptor, secrets, undefined, undefined, tailscale).pipe(
    Layer.build,
    Effect.map((context) => ({
      links: Context.get(context, PeerLinks.PeerLinks),
      peer: Context.get(context, PeerMcpClient.PeerMcpClient),
      sql: Context.get(context, SqlClient.SqlClient),
      settings: Context.get(context, ServerSettings.ServerSettingsService),
    })),
  );

const laptop = descriptorOf("environment-laptop", "Laptop");
const box = descriptorOf("environment-box", "Box");
const probe = (
  a: Effect.Success<ReturnType<typeof makeA>>,
  limits: PeerMcpClient.PeerCallLimits = { runtimeMode: "full-access", interactionMode: "default" },
  tool = "probe",
) =>
  a.peer.call({
    environmentId: box.environmentId,
    tool,
    arguments: {},
    limits,
    success: Probe,
  });

const linkedSessions = (b: ServedPeer) => b.linkedSessions;

/** Another environment on a socket of its own, answering as `descriptor`. */
const serveApart = (descriptor: ExecutionEnvironmentDescriptor) =>
  Layer.build(Layer.fresh(NodeHttpServer.layerTest)).pipe(
    Effect.flatMap((server) => serveB(descriptor).pipe(Effect.provideContext(server))),
  );

it.effect("links with a pairing code, and the peer holds its agents to the limits they carry", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const a = yield* makeA(laptop);

      const refused = yield* a.links
        .link({ url: b.url, pairingCode: "not-a-code", access: "auto" })
        .pipe(Effect.flip);
      expect(refused.reason).toBe("pairing_rejected");
      expect(yield* linkedSessions(b)).toEqual([]);

      const pairing = yield* b.auth.issuePairingCredential({
        access: "auto",
        purpose: "peer-link",
      });
      const linked = yield* a.links.link({
        url: b.url,
        pairingCode: pairing.credential,
        access: "auto",
      });
      expect(linked).toMatchObject({
        environmentId: box.environmentId,
        label: "Box",
        urls: [b.url],
        access: "auto",
      });
      // B lists the link under A's name, where it can be revoked.
      expect((yield* linkedSessions(b)).map((session) => session.client.label)).toEqual([
        "T3 Code · Laptop",
      ]);
      expect(
        (yield* a.links.list).map(({ environmentId, status }) => [environmentId, status]),
      ).toEqual([[box.environmentId, "reachable"]]);

      // The caller's limits narrow the link's access; they never widen it.
      expect(
        yield* probe(a, { runtimeMode: "approval-required", interactionMode: "plan" }),
      ).toEqual({ caller: "T3 Code · Laptop", modes: "approval-required/plan" });
      expect(yield* probe(a)).toEqual({ caller: "T3 Code · Laptop", modes: "auto/default" });

      // A refusal keeps the peer's reason.
      const notFound = yield* probe(a, undefined, "refuse").pipe(Effect.flip);
      expect(notFound).toMatchObject({ code: "thread_not_found", message: "No such thread." });

      // Linking again ends the session it replaces on B.
      const again = yield* b.auth.issuePairingCredential({
        access: "read-only",
        purpose: "peer-link",
      });
      yield* a.links.link({ url: b.url, pairingCode: again.credential, access: "read-only" });
      expect(yield* linkedSessions(b)).toHaveLength(1);

      // Unlinking ends the session on B too, instead of leaving a live credential behind.
      expect(yield* a.links.unlink(box.environmentId)).toEqual({ removed: true, endedThere: true });
      expect(yield* linkedSessions(b)).toEqual([]);

      // An address that now answers as another environment never receives the token.
      const other = yield* serveApart(descriptorOf("environment-other", "Other"));
      const relink = yield* b.auth.issuePairingCredential({ access: "auto", purpose: "peer-link" });
      yield* a.links.link({ url: b.url, pairingCode: relink.credential, access: "auto" });
      yield* a.sql`UPDATE peer_environment_links SET urls_json = ${JSON.stringify([other.url])}`;
      expect(yield* a.links.unlink(box.environmentId)).toEqual({
        removed: true,
        endedThere: false,
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("the peer names a linked environment by its current name after it is renamed", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const renamable: { -readonly [K in keyof typeof laptop]: (typeof laptop)[K] } = { ...laptop };
      const a = yield* makeA(renamable);
      yield* a.links.link({
        url: b.url,
        pairingCode: (yield* b.auth.issuePairingCredential({
          access: "auto",
          purpose: "peer-link",
        })).credential,
        access: "auto",
      });
      expect((yield* probe(a)).caller).toBe("T3 Code · Laptop");

      renamable.label = "Desk";
      expect((yield* probe(a)).caller).toBe("T3 Code · Desk");
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

/** A bare HTTP server on a socket of its own, answering with `handle`. */
const serveRaw = <E, R>(
  handle: (
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  Layer.build(Layer.fresh(NodeHttpServer.layerTest)).pipe(
    Effect.flatMap((server) =>
      Effect.gen(function* () {
        yield* HttpServer.serve(Effect.flatMap(HttpServerRequest.HttpServerRequest, handle)).pipe(
          Layer.build,
        );
        const address = (yield* HttpServer.HttpServer).address;
        if (address._tag === "UnixPathAddress") return yield* Effect.die("expected a TCP address");
        return `http://127.0.0.1:${address.port}`;
      }).pipe(Effect.provideContext(server)),
    ),
  );

it.effect("never follows a peer's redirect with the pairing code", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const received = yield* Ref.make<ReadonlyArray<string>>([]);
      const elsewhere = yield* serveRaw((request) =>
        Ref.update(received, (seen) => [...seen, `${request.method} ${request.url}`]).pipe(
          Effect.as(HttpServerResponse.empty({ status: 404 })),
        ),
      );
      // Answers as B, then sends every linking request on to another address.
      const front = yield* serveRaw((request) =>
        request.url.startsWith("/.well-known/t3/environment")
          ? HttpClient.get(`${b.url}${request.url}`).pipe(
              Effect.flatMap((response) => response.text),
              Effect.map((body) =>
                HttpServerResponse.text(body, { contentType: "application/json" }),
              ),
              Effect.provide(FetchHttpClient.layer),
              Effect.orDie,
            )
          : Effect.succeed(
              HttpServerResponse.empty({
                status: 307,
                headers: { location: `${elsewhere}${request.url}` },
              }),
            ),
      );
      const a = yield* makeA(laptop);
      const pairing = yield* b.auth.issuePairingCredential();
      yield* a.links
        .link({ url: front, pairingCode: pairing.credential, access: "auto" })
        .pipe(Effect.flip);
      expect(yield* Ref.get(received)).toEqual([]);
      expect(yield* a.links.list).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("links to a peer that takes longer than a call's limit to describe itself", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const asked = yield* Deferred.make<void>();
      const answer = yield* Deferred.make<void>();
      const busy = yield* serveRaw((request) =>
        Effect.gen(function* () {
          if (request.method !== "GET") return HttpServerResponse.empty({ status: 503 });
          yield* Deferred.succeed(asked, undefined);
          yield* Deferred.await(answer);
          const described = yield* HttpClient.get(`${b.url}${request.url}`);
          return HttpServerResponse.text(yield* described.text, {
            contentType: "application/json",
          });
        }).pipe(Effect.provide(FetchHttpClient.layer), Effect.orDie),
      );
      const a = yield* makeA(laptop);
      const linking = yield* a.links
        .link({ url: busy, pairingCode: "ONE-TIME", access: "auto" })
        .pipe(Effect.flip, Effect.forkScoped);
      yield* Deferred.await(asked);
      yield* TestClock.adjust(Duration.seconds(20));
      yield* Deferred.succeed(answer, undefined);
      // Signing in is what fails here: the description was still waited for.
      expect((yield* Fiber.join(linking)).message).not.toContain("did not answer");
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

/** This test's clock, which also reports each sleep that begins. */
const reportingClock = Effect.fnUntraced(function* (sleeps: Queue.Queue<number>) {
  const clock = yield* Clock.clockWith(Effect.succeed);
  return new Proxy(clock, {
    get: (target, key) => {
      if (key === "sleep") {
        return (duration: Duration.Duration) =>
          Queue.offer(sleeps, Duration.toMillis(duration)).pipe(
            Effect.andThen(target.sleep(duration)),
          );
      }
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
});

it.effect.each([
  ["keeps an address that answers 9s after the first one", 9, true],
  ["does without an address still silent 10s after the first one", 10, false],
] as const)("linking a picked machine %s", ([, seconds, isKept]) =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const answer = yield* Deferred.make<void>();
      const slow = yield* serveRaw((request) =>
        Deferred.await(answer).pipe(
          Effect.andThen(HttpClient.get(`${b.url}${request.url}`)),
          Effect.flatMap((described) => described.text),
          Effect.map((body) => HttpServerResponse.text(body, { contentType: "application/json" })),
          Effect.provide(FetchHttpClient.layer),
          Effect.orDie,
        ),
      );
      yield* Effect.addFinalizer(() => Deferred.succeed(answer, undefined));
      const a = yield* makeA(laptop);
      const pairing = yield* b.auth.issuePairingCredential();
      const sleeps = yield* Queue.unbounded<number>();
      const linking = yield* a.links
        .link({
          url: b.url,
          alternateUrls: [slow],
          pairingCode: pairing.credential,
          access: "auto",
          expectedEnvironmentId: box.environmentId,
        })
        .pipe(Effect.provideService(Clock.Clock, yield* reportingClock(sleeps)), Effect.forkScoped);
      // Both probes start a limit of their own; the third sleep follows the first answer.
      yield* Queue.takeN(sleeps, 3);
      yield* TestClock.adjust(Duration.seconds(seconds));
      if (isKept) yield* Deferred.succeed(answer, undefined);
      expect((yield* Fiber.join(linking)).urls).toEqual(isKept ? [b.url, slow] : [b.url]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("never sends a link's token to an address that stops answering as that peer", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const a = yield* makeA(laptop);
      const pairing = yield* b.auth.issuePairingCredential();
      yield* a.links.link({ url: b.url, pairingCode: pairing.credential, access: "auto" });
      yield* probe(a);
      expect((yield* Ref.get(b.bearers)).length).toBeGreaterThan(0);

      // The address now answers as another environment, as a reused LAN address would.
      yield* Ref.set(b.descriptor, descriptorOf("environment-impostor", "Impostor"));
      yield* Ref.set(b.bearers, []);
      const failed = yield* probe(a).pipe(Effect.flip);
      expect(failed.message).toContain("Box did not answer");
      expect(yield* Ref.get(b.bearers)).toEqual([]);
      expect((yield* a.links.list).map((link) => link.status)).toEqual(["unreachable"]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("lists a peer asleep at every address as unreachable within one probe budget", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      // Another address of the same machine, asleep too.
      const wake = yield* Deferred.make<void>();
      const elsewhere = yield* serveRaw(() =>
        Deferred.await(wake).pipe(Effect.as(HttpServerResponse.empty({ status: 503 }))),
      );
      yield* Effect.addFinalizer(() => Deferred.succeed(wake, undefined));
      const a = yield* makeA(laptop);
      const pairing = yield* b.auth.issuePairingCredential();
      yield* a.links.link({
        url: b.url,
        alternateUrls: [elsewhere],
        pairingCode: pairing.credential,
        access: "auto",
      });

      yield* Ref.set(b.asleep, true);
      const listing = yield* a.links.list.pipe(Effect.forkScoped);
      yield* Queue.take(b.unanswered);
      yield* TestClock.adjust(Duration.seconds(3));
      const listed = yield* Fiber.join(listing);
      expect(listed.map((link) => link.status)).toEqual(["unreachable"]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

/** The served peer's address under a host name that is not this machine's own `localhost`. */
const byHostName = (peer: ServedPeer) => peer.url.replace("127.0.0.1", "localhost.");

const LOOPBACK = [{ address: "127.0.0.1", family: 4 }];

/** The served peer's address under another host name, which the test's resolver decides. */
const underName = (peer: ServedPeer, host: string) => peer.url.replace("127.0.0.1", host);

/** One more link, listed under `label`, to an environment whose only address is `url`. */
const linkAlso = (a: Effect.Success<ReturnType<typeof makeA>>, url: string, label: string) => a.sql`
  INSERT INTO peer_environment_links (
    environment_id, secret_name, label, urls_json, access, linked_at, expires_at,
    last_reached_at, last_error, fenced
  )
  SELECT ${`environment-${label}`}, secret_name, ${label}, ${JSON.stringify([url])}, access,
    linked_at, expires_at, last_reached_at, last_error, fenced
  FROM peer_environment_links WHERE environment_id = ${box.environmentId}
`;

const BOX_ON_TAILNET = "box.example.ts.net";

/** What `tailscale status --json` says while Box is another machine on the tailnet. */
const boxOnTailnet = () => ({
  BackendState: "Running",
  TUN: true,
  Self: { DNSName: "laptop.example.ts.net.", TailscaleIPs: ["100.64.0.1"] },
  Peer: { box: { DNSName: `${BOX_ON_TAILNET}.`, TailscaleIPs: ["127.0.0.1"] } },
});

/** A links to B, and from then on knows only `url` for it. */
const linkedAt = Effect.fnUntraced(function* (
  a: Effect.Success<ReturnType<typeof makeA>>,
  b: ServedPeer,
  url: string,
) {
  const pairing = yield* b.auth.issuePairingCredential();
  yield* a.links.link({ url: b.url, pairingCode: pairing.credential, access: "auto" });
  yield* a.sql`UPDATE peer_environment_links SET urls_json = ${JSON.stringify([url])}`;
  yield* Ref.set(b.bearers, []);
});

/** Ends the link where its access was given, as a person does in Sharing & access. */
const revokeAt = Effect.fnUntraced(function* (b: ServedPeer) {
  for (const session of yield* linkedSessions(b)) yield* b.auth.revokeSession(session.sessionId);
});

/** A, where every name resolves to this computer and `status` is what Tailscale says. */
const makeOnTailnet = (status?: () => unknown) =>
  makeA(laptop, undefined, layerTailscaleCli(status)).pipe(
    Effect.provideService(PeerNameLookup.Resolver, {
      concurrent: 4,
      lookup: () => Promise.resolve(LOOPBACK),
    }),
  );

it.effect("says that a link was revoked as soon as it is listed, until it is made again", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const a = yield* makeOnTailnet(boxOnTailnet);
      yield* linkedAt(a, b, underName(b, BOX_ON_TAILNET));
      expect(yield* a.links.list).toMatchObject([
        { status: "reachable", check: "accepted", lastError: null },
      ]);
      expect(yield* Ref.get(b.bearers)).toHaveLength(1);

      yield* revokeAt(b);
      // Nothing was called over the link in between, and Box still answers.
      expect(yield* a.links.list).toMatchObject([
        {
          status: "unreachable",
          check: "refused",
          lastError: expect.stringContaining("no longer accepts this link"),
        },
      ]);

      // As a person does from the row: the machine is filled in, with the address the link has.
      const pairing = yield* b.auth.issuePairingCredential();
      const again = yield* a.links.linkUnlessLinked({
        url: underName(b, BOX_ON_TAILNET),
        pairingCode: pairing.credential,
        access: "auto",
        expectedEnvironmentId: box.environmentId,
      });
      expect(again.alreadyLinked).toBe(false);
      expect(yield* a.links.list).toMatchObject([
        { status: "reachable", check: "accepted", lastError: null },
      ]);
      expect(yield* a.sql`SELECT * FROM fork_peer_link_refusals`).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("keeps why the last call failed when the peer still accepts the link", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const a = yield* makeOnTailnet(boxOnTailnet);
      yield* linkedAt(a, b, underName(b, BOX_ON_TAILNET));
      yield* a.links.recordOutcome(box.environmentId, { error: "The call failed there." });
      for (let listing = 0; listing < 2; listing++) {
        expect(yield* a.links.list).toMatchObject([
          { check: "accepted", lastError: "The call failed there." },
        ]);
      }
      // What says that the link itself does not work is over once it does.
      yield* a.links.recordOutcome(box.environmentId, { error: PeerLinks.LINKS_OFF_THERE });
      expect(yield* a.links.list).toMatchObject([{ check: "accepted", lastError: null }]);
      expect(Option.getOrThrow(yield* a.links.get(box.environmentId)).lastError).toBeNull();

      // A call that failed for its own reason after a refusal is not part of the refusal.
      yield* a.links.recordOutcome(box.environmentId, { error: "Refused.", refused: true });
      yield* a.links.recordOutcome(box.environmentId, { error: "The call failed there." });
      expect(yield* a.links.list).toMatchObject([
        { check: "accepted", lastError: "The call failed there." },
      ]);
      expect(yield* a.links.isRefused(box.environmentId)).toBe(false);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("sends the code for a link made again to a proven address before a stored port", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const impostor = yield* serveApart(box);
      const a = yield* makeOnTailnet(boxOnTailnet);
      const forwarded = impostor.url.replace("127.0.0.1", "localhost");
      yield* linkedAt(a, b, forwarded);
      yield* revokeAt(b);

      const pairing = yield* b.auth.issuePairingCredential();
      yield* a.links.link({
        url: forwarded,
        alternateUrls: [underName(b, BOX_ON_TAILNET)],
        pairingCode: pairing.credential,
        access: "auto",
        expectedEnvironmentId: box.environmentId,
      });
      expect(yield* linkedSessions(b)).toHaveLength(1);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("does not take one passing refusal for a revoked link", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const asked = yield* Ref.make(0);
      // Answers as B, and fails to read its sessions the first time.
      const front = yield* serveRaw((request) =>
        request.url.startsWith("/.well-known/t3/environment")
          ? HttpClient.get(`${b.url}${request.url}`).pipe(
              Effect.flatMap((response) => response.text),
              Effect.map((body) =>
                HttpServerResponse.text(body, { contentType: "application/json" }),
              ),
              Effect.provide(FetchHttpClient.layer),
              Effect.orDie,
            )
          : Ref.getAndUpdate(asked, (times) => times + 1).pipe(
              Effect.map((times) => HttpServerResponse.empty({ status: times === 0 ? 401 : 405 })),
            ),
      );
      const a = yield* makeOnTailnet(boxOnTailnet);
      yield* linkedAt(a, b, front.replace("127.0.0.1", BOX_ON_TAILNET));
      expect(yield* a.links.list).toMatchObject([{ status: "reachable", check: "accepted" }]);
      expect(yield* a.links.isRefused(box.environmentId)).toBe(false);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect(
  "sends no credential to list a link at a port of this computer, and keeps a refusal",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const b = yield* serveB(box);
        const a = yield* makeOnTailnet();
        // `localhost` stands for this machine in these tests.
        const forwarded = b.url.replace("127.0.0.1", "localhost");
        yield* linkedAt(a, b, forwarded);
        yield* revokeAt(b);
        expect(yield* a.links.list).toMatchObject([
          { status: "reachable", check: "unverified", lastError: null },
        ]);
        expect(yield* Ref.get(b.bearers)).toEqual([]);

        // The next real call is refused, which its public description does not make good.
        yield* probe(a).pipe(Effect.flip);
        expect(yield* a.links.list).toMatchObject([{ status: "unreachable", check: "refused" }]);
        expect(yield* a.links.isRefused(box.environmentId)).toBe(true);
        // An outcome of a credential the link no longer holds changes nothing.
        yield* a.links.recordOutcome(box.environmentId, { error: null, secretName: "replaced" });
        expect(yield* a.links.isRefused(box.environmentId)).toBe(true);

        const pairing = yield* b.auth.issuePairingCredential();
        yield* a.links.link({
          url: forwarded,
          pairingCode: pairing.credential,
          access: "auto",
          expectedEnvironmentId: box.environmentId,
        });
        expect(yield* a.links.list).toMatchObject([{ status: "reachable", check: "unverified" }]);
        yield* probe(a);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect.each([
  ["Tailscale cannot be asked", undefined],
  ["Tailscale is stopped", () => ({ ...boxOnTailnet(), BackendState: "Stopped" })],
  ["ordinary connections bypass Tailscale", () => ({ ...boxOnTailnet(), TUN: false })],
  ["the status does not say whether they do", () => ({ ...boxOnTailnet(), TUN: undefined })],
  ["the tailnet lists no such machine", () => ({ ...boxOnTailnet(), Peer: {} })],
] as const)("gives an impostor behind a tailnet name no credential when %s", ([, status]) =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const a = yield* makeOnTailnet(status);
      yield* linkedAt(a, b, underName(b, BOX_ON_TAILNET));
      expect(yield* a.links.list).toMatchObject([{ status: "reachable", check: "unverified" }]);
      expect(yield* Ref.get(b.bearers)).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("checks a link where Tailscale says the machine is, whatever its name leads to", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const a = yield* makeA(laptop, undefined, layerTailscaleCli(boxOnTailnet)).pipe(
        Effect.provideService(PeerNameLookup.Resolver, {
          concurrent: 4,
          lookup: () => Promise.reject(new Error("The check looked the name up.")),
        }),
      );
      yield* linkedAt(a, b, underName(b, BOX_ON_TAILNET));
      expect(yield* a.links.list).toMatchObject([{ status: "reachable", check: "accepted" }]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("says where a code is about to go when nothing proves who answers there", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const a = yield* makeOnTailnet(boxOnTailnet);
      const told = yield* Ref.make<ReadonlyArray<string>>([]);
      const link = Effect.fnUntraced(function* (urls: readonly [string, ...Array<string>]) {
        yield* Ref.set(told, []);
        const [url, ...alternateUrls] = urls;
        const { alreadyLinked } = yield* a.links.linkUnlessLinked(
          {
            url,
            alternateUrls,
            pairingCode: (yield* b.auth.issuePairingCredential()).credential,
            access: "auto",
          },
          {
            beforeUnprovenSignIn: (origin) =>
              linkedSessions(b).pipe(
                Effect.orDie,
                Effect.flatMap((sessions) =>
                  Ref.update(told, (seen) => [...seen, `${origin} ${sessions.length}`]),
                ),
              ),
          },
        );
        return { alreadyLinked, told: yield* Ref.get(told) };
      });

      // The other address is only kept: the code never goes there.
      expect(yield* link([underName(b, BOX_ON_TAILNET), b.url])).toEqual({
        alreadyLinked: false,
        told: [],
      });
      expect(yield* link([b.url])).toEqual({ alreadyLinked: true, told: [] });
      yield* a.links.unlink(box.environmentId);
      // Told before the code left, so before there was a session.
      expect(yield* link([b.url])).toEqual({ alreadyLinked: false, told: [`${b.url} 0`] });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("reaches a peer saved under a host name while other peers' names do not resolve", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const slow = Array.from({ length: 8 }, (_, index) => `asleep-${index}.tailnet.ts.net`);
      const stalled = new Map<string, (addresses: typeof LOOPBACK) => void>();
      const allStalled = yield* Deferred.make<void>();
      const a = yield* makeA(laptop).pipe(
        Effect.provideService(PeerNameLookup.Resolver, {
          concurrent: 32,
          lookup: (host) =>
            slow.includes(host)
              ? new Promise((resolve) => {
                  stalled.set(host, resolve);
                  if (stalled.size === slow.length) Deferred.doneUnsafe(allStalled, Effect.void);
                })
              : Promise.resolve(LOOPBACK),
        }),
      );
      const pairing = yield* b.auth.issuePairingCredential();
      yield* a.links.link({ url: b.url, pairingCode: pairing.credential, access: "auto" });
      yield* a.sql`
        UPDATE peer_environment_links SET urls_json = ${JSON.stringify([byHostName(b)])}
      `;
      // Eight more links, listed before Box, whose names the resolver does not answer.
      for (const [index, host] of slow.entries()) {
        yield* linkAlso(a, underName(b, host), `A sleeper ${index}`);
      }

      const listing = yield* a.links.list.pipe(Effect.forkScoped);
      yield* Deferred.await(allStalled);
      // A call goes through while all eight lookups are still held.
      expect((yield* probe(a)).caller).toContain("Laptop");
      // The resolver answers at last, with an address where another environment lives.
      for (const resolve of stalled.values()) resolve(LOOPBACK);
      const listed = yield* Fiber.join(listing);
      expect(listed.map((link) => link.status)).toEqual([
        ...slow.map(() => "unreachable"),
        "reachable",
      ]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("reaches a peer by host name while unseen slow names are held and more names queue", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const aliases = Array.from({ length: 8 }, (_, index) => `box-${index}.tailnet.ts.net`);
      const lookedUp: Array<string> = [];
      const sleepers = ["asleep-a.tailnet.ts.net", "asleep-b.tailnet.ts.net"];
      const release: Array<(addresses: typeof LOOPBACK) => void> = [];
      const stalled = yield* Deferred.make<void>();
      const a = yield* makeA(laptop).pipe(
        Effect.provideService(PeerNameLookup.Resolver, {
          concurrent: 3,
          lookup: (host) => {
            lookedUp.push(host);
            if (!sleepers.includes(host)) return Promise.resolve(LOOPBACK);
            return new Promise((resolve) => {
              release.push(resolve);
              if (release.length === sleepers.length) Deferred.doneUnsafe(stalled, Effect.void);
            });
          },
        }),
      );
      const pairing = yield* b.auth.issuePairingCredential();
      yield* a.links.link({ url: b.url, pairingCode: pairing.credential, access: "auto" });
      // More names than may be looked up at once, all of them Box's. Its session uses the first.
      yield* a.sql`
        UPDATE peer_environment_links
        SET urls_json = ${JSON.stringify([byHostName(b), ...aliases.map((host) => underName(b, host))])}
      `;
      for (const [index, host] of sleepers.entries()) {
        yield* linkAlso(a, underName(b, host), `A sleeper ${index}`);
      }

      const listing = yield* a.links.list.pipe(Effect.forkScoped);
      yield* Deferred.await(stalled);
      // The sleepers hold two of the three slots; the calls to Box queue for the third.
      expect((yield* probe(a)).caller).toContain("Laptop");
      expect(lookedUp).toEqual(expect.arrayContaining([...aliases, "localhost."]));
      for (const resolve of release) resolve(LOOPBACK);
      const listed = yield* Fiber.join(listing);
      expect(listed.map((link) => link.status)).toEqual([
        "unreachable",
        "unreachable",
        "reachable",
      ]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("lists a peer as reachable at another address while its first one sleeps", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const described = yield* HttpClient.get(`${b.url}/.well-known/t3/environment`).pipe(
        Effect.flatMap((response) => response.text),
        Effect.provide(FetchHttpClient.layer),
      );
      // Another address of the same machine that answers.
      const elsewhere = yield* serveRaw(() =>
        Effect.succeed(HttpServerResponse.text(described, { contentType: "application/json" })),
      );
      const a = yield* makeA(laptop);
      const pairing = yield* b.auth.issuePairingCredential();
      yield* a.links.link({
        url: b.url,
        alternateUrls: [elsewhere],
        pairingCode: pairing.credential,
        access: "auto",
      });

      yield* Ref.set(b.asleep, true);
      expect((yield* a.links.list).map((link) => link.status)).toEqual(["reachable"]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("resolves a link at its answering address without waiting out a sleeping first", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const described = yield* HttpClient.get(`${b.url}/.well-known/t3/environment`).pipe(
        Effect.flatMap((response) => response.text),
        Effect.provide(FetchHttpClient.layer),
      );
      const elsewhere = yield* serveRaw(() =>
        Effect.succeed(HttpServerResponse.text(described, { contentType: "application/json" })),
      );
      const a = yield* makeA(laptop);
      const pairing = yield* b.auth.issuePairingCredential();
      yield* a.links.link({
        url: b.url,
        alternateUrls: [elsewhere],
        pairingCode: pairing.credential,
        access: "auto",
      });

      yield* Ref.set(b.asleep, true);
      const first = yield* a.links.resolve(box.environmentId, "agent-call").pipe(Effect.forkScoped);
      yield* Queue.take(b.unanswered);
      yield* TestClock.adjust(Duration.seconds(3));
      expect((yield* Fiber.join(first)).url).toBe(elsewhere);

      // The clock no longer moves: a resolve that probes the sleeping address first never returns.
      expect((yield* a.links.resolve(box.environmentId, "agent-call")).url).toBe(elsewhere);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("tells the agent to link again once the peer revokes the link or it expires", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveB(box);
      const a = yield* makeA(laptop);
      const pairing = yield* b.auth.issuePairingCredential();
      yield* a.links.link({ url: b.url, pairingCode: pairing.credential, access: "auto" });
      yield* probe(a);

      const [session] = yield* linkedSessions(b);
      yield* b.auth.revokeSession(session!.sessionId);
      const revoked = yield* probe(a).pipe(Effect.flip);
      expect(revoked.code).toBe("capability_denied");
      expect(revoked.message).toContain("revoked there");

      yield* a.links.link({
        url: b.url,
        pairingCode: (yield* b.auth.issuePairingCredential()).credential,
        access: "auto",
      });
      // A link made with a peer that later answers without the fence, as
      // one made before the fence or a peer moved back to such a version.
      yield* Ref.set(b.descriptor, descriptorOf("environment-box", "Box", { linkFence: false }));
      yield* Ref.set(b.bearers, []);
      const unfenced = yield* probe(a).pipe(Effect.flip);
      expect(unfenced.code).toBe("capability_denied");
      expect(unfenced.message).toContain("cannot keep a linked agent's limits");
      expect(yield* Ref.get(b.bearers)).toEqual([]);
      yield* Ref.set(b.descriptor, box);

      // A link stored before links were marked: its session there is not a
      // link's, so the peer would not fence its work even though it can.
      yield* a.sql`UPDATE peer_environment_links SET fenced = 0`;
      // Linking again is its only way back, as for an expired link.
      expect((yield* a.links.list).map((link) => link.status)).toEqual(["expired"]);
      const legacy = yield* probe(a).pipe(Effect.flip);
      expect(legacy.code).toBe("capability_denied");
      expect(legacy.message).toContain("Link it again");
      expect(yield* Ref.get(b.bearers)).toEqual([]);
      yield* a.links.link({
        url: b.url,
        pairingCode: (yield* b.auth.issuePairingCredential()).credential,
        access: "auto",
      });
      yield* probe(a);

      yield* TestClock.adjust(Duration.days(31));
      expect((yield* a.links.list).map((link) => link.status)).toEqual(["expired"]);
      expect(yield* a.links.names).toEqual([]);
      yield* Ref.set(b.bearers, []);
      const expired = yield* probe(a).pipe(Effect.flip);
      expect(expired.code).toBe("capability_denied");
      expect(expired.message).toContain("expired");
      expect(yield* Ref.get(b.bearers)).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect(
  "refuses to link itself, plain http off this machine and the tailnet, or a peer that cannot hold a linked agent to its limits",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const b = yield* serveB(
          descriptorOf("environment-box", "Box", { mcpModeLimitHeader: false }),
        );
        const a = yield* makeA(laptop);
        const pairing = yield* b.auth.issuePairingCredential();
        const older = yield* a.links
          .link({ url: b.url, pairingCode: pairing.credential, access: "auto" })
          .pipe(Effect.flip);
        expect(older.reason).toBe("incompatible");
        // Nor one whose link's work could reach the user's own threads there.
        yield* Ref.set(b.descriptor, descriptorOf("environment-box", "Box", { linkFence: false }));
        const unfenced = yield* a.links
          .link({ url: b.url, pairingCode: pairing.credential, access: "auto" })
          .pipe(Effect.flip);
        expect(unfenced.reason).toBe("incompatible");

        // Plain http to a LAN address would carry the code and token in clear.
        const lan = yield* a.links
          .link({
            url: "http://192.168.1.20:3773",
            pairingCode: pairing.credential,
            access: "auto",
          })
          .pipe(Effect.flip);
        expect(lan.message).toContain("plain http");
        const lanAlternate = yield* a.links
          .link({
            url: b.url,
            alternateUrls: ["http://192.168.1.20:3773"],
            pairingCode: pairing.credential,
            access: "auto",
          })
          .pipe(Effect.flip);
        expect(lanAlternate.message).toContain("plain http");

        yield* Ref.set(b.descriptor, laptop);
        const self = yield* a.links
          .link({ url: b.url, pairingCode: pairing.credential, access: "auto" })
          .pipe(Effect.flip);
        expect(self.reason).toBe("self");
        // Neither attempt spent the pairing code on a session.
        expect(yield* linkedSessions(b)).toEqual([]);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect(
  "linking a picked machine skips an address that answers as another, and never signs in there",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const impostor = yield* serveApart(descriptorOf("environment-impostor", "Impostor"));
        const b = yield* serveB(box);
        const a = yield* makeA(laptop);
        const pairing = yield* b.auth.issuePairingCredential();
        const linked = yield* a.links.link({
          url: impostor.url,
          alternateUrls: [b.url],
          pairingCode: pairing.credential,
          access: "auto",
          expectedEnvironmentId: box.environmentId,
        });
        expect(linked).toMatchObject({ environmentId: box.environmentId, urls: [b.url] });
        // A picked machine is never linked at this machine's own loopback.
        const own = yield* a.links
          .link({
            url: b.url.replace("127.0.0.1", "localhost"),
            pairingCode: pairing.credential,
            access: "auto",
            expectedEnvironmentId: box.environmentId,
          })
          .pipe(Effect.flip);
        expect(own.message).toContain("is this machine");
        yield* probe(a);
        expect(yield* linkedSessions(impostor)).toEqual([]);
        expect(yield* Ref.get(impostor.bearers)).toEqual([]);
        expect((yield* linkedSessions(b)).length).toBe(1);

        // An address alone that answers as the linked box never takes over its link.
        yield* Ref.set(impostor.descriptor, box);
        const second = yield* impostor.auth.issuePairingCredential();
        const taken = yield* a.links
          .link({ url: impostor.url, pairingCode: second.credential, access: "auto" })
          .pipe(Effect.flip);
        expect(taken.message).toContain("already linked");
        expect(yield* linkedSessions(impostor)).toEqual([]);
        expect(Option.getOrUndefined(yield* a.links.get(box.environmentId))?.urls).toEqual([b.url]);
        // The address the link already has still renews it.
        const renewal = yield* b.auth.issuePairingCredential();
        expect(
          yield* a.links.link({ url: b.url, pairingCode: renewal.credential, access: "auto" }),
        ).toMatchObject({ urls: [b.url] });
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
