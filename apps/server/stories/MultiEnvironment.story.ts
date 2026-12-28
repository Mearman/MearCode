/* A scripted WebSocket server stands behind one link. */
// oxlint-disable-next-line effecttsgo/node-builtin-import
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { assert, describe, it } from "@effect/vitest";
import { CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts/environment";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";

import { CLOUD_HOST_REQUEST_SECRET } from "../src/cloud/config.ts";
import { LocalHostRequest } from "../src/cloud/HostEnrollment.ts";
import { makeLink } from "../testkit/topology/Link.ts";
import * as Topology from "../testkit/topology/Topology.ts";

const listen = (server: NodeNet.Server) =>
  Effect.acquireRelease(
    Effect.callback<number>((resume) => {
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (address !== null && typeof address === "object") {
          resume(Effect.succeed(address.port));
        }
      });
    }),
    () => Effect.sync(() => server.close()),
  );

const connect = Effect.fnUntraced(function* (url: string) {
  const reads = yield* Queue.unbounded<string>();
  const failed = yield* Deferred.make<string>();
  const socket = yield* Effect.acquireRelease(
    Effect.callback<NodeNet.Socket>((resume) => {
      const { hostname, port } = new URL(url);
      const opening = NodeNet.connect(Number(port), hostname, () =>
        resume(Effect.succeed(opening)),
      );
      opening.on("data", (bytes) => Queue.offerUnsafe(reads, bytes.toString()));
      opening.on("error", (error: NodeJS.ErrnoException) =>
        Deferred.doneUnsafe(failed, Effect.succeed(error.code ?? "unknown")),
      );
    }),
    (opened) => Effect.sync(() => opened.destroy()),
  );
  return { socket, reads, failed: Deferred.await(failed) };
});

/** A server that hands over every read and answers only when told to. */
const scriptedServer = Effect.gen(function* () {
  const received = yield* Queue.unbounded<string>();
  const sockets: Array<NodeNet.Socket> = [];
  const port = yield* listen(
    NodeNet.createServer((socket) => {
      sockets.push(socket);
      socket.on("error", () => {});
      socket.on("data", (bytes) => Queue.offerUnsafe(received, bytes.toString()));
    }),
  );
  return {
    port,
    received,
    answer: (text: string) => Effect.sync(() => sockets.at(-1)?.write(text)),
  };
});

describe("a link", () => {
  it.effect("delivers after its delay, its rate and the segments it lost", () =>
    Effect.gen(function* () {
      const server = yield* scriptedServer;
      const link = yield* makeLink(Effect.succeed(server.port));
      yield* link.setConditions({ delay: "50 millis", loss: 0.5, bytesPerSecond: 2_896 });
      const held = yield* link.hold("toServer");
      const { socket } = yield* connect(link.url);
      const request = "x".repeat(2_896);
      socket.write(request);
      yield* held.arrived;
      yield* held.release;

      // Connecting 100, sending 1,000, the lost half again 500, noticing it 100, the way there 50.
      yield* TestClock.adjust("1749 millis");
      assert.strictEqual((yield* link.counts).toServer.wireBytes, 0);
      yield* TestClock.adjust("1 millis");
      assert.strictEqual(yield* Queue.take(server.received), request);
      const { toServer } = yield* link.counts;
      assert.strictEqual(toServer.wireBytes, 2_896);
      assert.strictEqual(toServer.resentBytes, 1_448);
    }).pipe(Effect.scoped),
  );

  it.effect("counts connections, round trips, frames and compressed bytes", () =>
    Effect.gen(function* () {
      const http = NodeHttp.createServer();
      const sockets = new NodeWS.WebSocketServer({ server: http, perMessageDeflate: true });
      const received = yield* Queue.unbounded<number>();
      let serverRead = () => 0;
      sockets.on("connection", (socket, request) => {
        serverRead = () => request.socket.bytesRead;
        socket.on("message", (data) => {
          Queue.offerUnsafe(received, data.toString().length);
          socket.send("answer");
        });
      });
      const port = yield* listen(http);
      const link = yield* makeLink(Effect.succeed(port));
      const unused = yield* makeLink(Effect.succeed(port));

      const answers = yield* Queue.unbounded<number>();
      const client = yield* Effect.acquireRelease(
        Effect.sync(() => new NodeWS.WebSocket(link.url.replace("http", "ws"))),
        (socket) => Effect.sync(() => socket.terminate()),
      );
      let clientRead = () => 0;
      client.on("upgrade", (response) => {
        clientRead = () => response.socket.bytesRead;
      });
      client.on("message", () => Queue.offerUnsafe(answers, 1));
      yield* Effect.callback<void>((resume) => {
        client.once("open", () => resume(Effect.void));
      });
      for (const size of [10, 60_000, 200_000]) {
        client.send("x".repeat(size));
        assert.strictEqual(yield* Queue.take(received), size);
        yield* Queue.take(answers);
      }

      const counts = yield* link.counts;
      assert.strictEqual(counts.connections, 1);
      // Connecting, upgrading, and three messages.
      assert.strictEqual(counts.roundTrips, 5);
      assert.strictEqual(counts.toServer.frames, 3);
      assert.strictEqual(counts.toClient.frames, 3);
      assert.strictEqual(counts.toServer.wireBytes, serverRead());
      assert.strictEqual(counts.toClient.wireBytes, clientRead());
      assert.isBelow(counts.toServer.wireBytes, 5_000);
      assert.strictEqual((yield* unused.counts).connections, 0);
    }).pipe(Effect.scoped),
  );

  it.effect("holds an answer back, loses it when cut, and lets a middle change the next one", () =>
    Effect.gen(function* () {
      const server = yield* scriptedServer;
      const link = yield* makeLink(Effect.succeed(server.port));
      const lost = yield* connect(link.url);
      const held = yield* link.hold("toClient");
      lost.socket.write("commit");
      assert.strictEqual(yield* Queue.take(server.received), "commit");
      yield* server.answer("done");
      yield* held.arrived;
      // The other direction stays open, and an answer that was not held would be there first.
      lost.socket.write("still there?");
      assert.strictEqual(yield* Queue.take(server.received), "still there?");
      assert.strictEqual((yield* link.counts).toClient.wireBytes, 0);
      yield* link.cut;
      yield* held.release;
      assert.strictEqual(yield* lost.failed, "ECONNRESET");
      assert.strictEqual((yield* link.counts).toClient.wireBytes, 0);
      assert.strictEqual(yield* (yield* connect(link.url)).failed, "ECONNRESET");

      yield* link.heal;
      yield* link.setMiddle(({ direction, bytes }) =>
        direction === "toServer" ? bytes : Buffer.from("forged"),
      );
      const again = yield* connect(link.url);
      again.socket.write("retry");
      assert.strictEqual(yield* Queue.take(server.received), "retry");
      yield* server.answer("honest");
      assert.strictEqual(yield* Queue.take(again.reads), "forged");
    }).pipe(Effect.scoped),
  );
});

/** Sends a request line as it is, which a URL would normalise, and waits for what comes back. */
const ask = Effect.fnUntraced(function* (
  origin: string,
  target: string,
  headers: ReadonlyArray<string>,
) {
  const { socket, reads } = yield* connect(origin);
  const lines = [`${target} HTTP/1.1`, "Host: 127.0.0.1", "Content-Length: 0", ...headers];
  socket.write(`${lines.join("\r\n")}\r\n\r\n`);
  return yield* Queue.take(reads).pipe(Effect.forkScoped);
});

const stateOf = Effect.fnUntraced(function* (pid: number) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const ps = yield* spawner.spawn(ChildProcess.make("ps", ["-o", "stat=", "-p", String(pid)]));
  return (yield* Stream.mkString(Stream.decodeText(ps.stdout))).trim();
}, Effect.scoped);

const decodePairing = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ credential: Schema.String })),
);

const encodeHostRequest = Schema.encodeEffect(Schema.fromJsonString(LocalHostRequest));

// Suspending needs a signal that Windows does not have.
const isWindows = HostProcess.Platform.defaultValue() === "win32";

describe("a topology", () => {
  it.live.skipIf(isWindows)(
    "refuses a base directory outside the temporary folder and touches nothing",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const checkout = yield* path.fromFileUrl(new URL("../node_modules", import.meta.url));
        const outside = path.join(checkout, ".topology-refused");
        const temporary = yield* fs.makeTempDirectoryScoped({ prefix: "t3-topology-guard-" });
        const disguise = path.join(temporary, "looks-temporary");
        const inside = path.join(temporary, "inside");
        yield* fs.symlink(checkout, disguise);
        // Without the guard a server starts there, so the folder goes whatever happens.
        yield* Effect.addFinalizer(() =>
          Effect.ignore(fs.remove(outside, { recursive: true, force: true })),
        );

        for (const baseDir of [outside, path.join(disguise, ".topology-refused")]) {
          const refusal = yield* Effect.flip(
            Topology.make({ allowed: { baseDir: inside }, refused: { baseDir } }),
          );
          assert.strictEqual(refusal._tag, "NotTemporaryError");
        }
        assert.isFalse(yield* fs.exists(outside));
        assert.isFalse(yield* fs.exists(inside));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live.skipIf(isWindows)(
    "refuses a temporary base directory with a link to data outside the temporary folder",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const checkout = yield* path.fromFileUrl(new URL("../node_modules", import.meta.url));
        const outside = yield* fs.makeTempDirectoryScoped({
          directory: checkout,
          prefix: ".topology-data-",
        });
        const temporary = yield* fs.makeTempDirectoryScoped({ prefix: "t3-topology-guard-" });
        const inside = path.join(temporary, "inside");

        for (const [index, linked] of [
          "userdata",
          "home",
          "workspace",
          "userdata/settings.json",
          "userdata/statev2.sqlite",
          "userdata/secrets",
        ].entries()) {
          for (const target of [outside, path.join(outside, "not-there-yet")]) {
            const baseDir = path.join(temporary, `${index}-${path.basename(target)}`);
            const link = path.join(baseDir, linked);
            yield* fs.makeDirectory(path.dirname(link), { recursive: true });
            yield* fs.symlink(target, link);
            const refusal = yield* Effect.flip(
              Topology.make({ allowed: { baseDir: inside }, refused: { baseDir } }),
            );
            assert.strictEqual(refusal._tag, "NotTemporaryError", linked);
          }
        }
        assert.deepStrictEqual(yield* fs.readDirectory(outside), []);
        assert.isFalse(yield* fs.exists(inside));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live.skipIf(isWindows)("joins real servers, one of which is only read and falls asleep", () =>
    Effect.gen(function* () {
      const { environments, link, deadRoute } = yield* Topology.make({ laptop: {}, desktop: {} });
      const { laptop, desktop } = environments;
      const toDesktop = yield* link(desktop);
      const reader = yield* desktop.client({
        through: toDesktop,
        scopes: Topology.READ_ONLY_SCOPES,
      });
      const writer = yield* desktop.client({ through: toDesktop });
      const project = {
        type: "project.create",
        commandId: CommandId.make("create-shared"),
        projectId: ProjectId.make("shared"),
        title: "Shared",
        workspaceRoot: desktop.workspace,
      } as const;
      const refusal = yield* Effect.flip(
        reader.api.projects.mutate({ headers: reader.headers, payload: project }),
      );
      assert.strictEqual(refusal._tag, "EnvironmentScopeRequiredError");
      yield* writer.api.projects.mutate({ headers: writer.headers, payload: project });
      const seen = yield* reader.api.projects.snapshot({ headers: reader.headers });
      assert.deepStrictEqual(
        seen.projects.map(({ title }) => title),
        ["Shared"],
      );

      const before = yield* toDesktop.counts;
      const pairing = yield* decodePairing(
        yield* desktop.cli(["auth", "pairing", "create", "--json"]),
      );
      yield* laptop.cli([
        "environment",
        "link",
        toDesktop.url,
        "--pairing-code",
        pairing.credential,
      ]);
      const after = yield* toDesktop.counts;
      assert.isAbove(after.connections, before.connections);
      assert.isAbove(after.toClient.wireBytes, before.toClient.wireBytes);

      yield* desktop.suspend;
      assert.match(yield* stateOf(yield* desktop.pid), /^T/);
      const asleep = yield* Effect.forkScoped(
        reader.api.projects.snapshot({ headers: reader.headers }),
      );
      const awake = yield* laptop.client({ through: yield* link(laptop) });
      yield* awake.api.projects.snapshot({ headers: awake.headers });
      assert.isUndefined(asleep.pollUnsafe());
      yield* desktop.wake;
      assert.lengthOf((yield* Fiber.join(asleep)).projects, 1);

      const dead = yield* deadRoute;
      const asked = yield* Deferred.make<void>();
      yield* dead.setMiddle(({ bytes }) => {
        Deferred.doneUnsafe(asked, Effect.void);
        return bytes;
      });
      const { socket } = yield* connect(dead.url);
      socket.write("GET / HTTP/1.1\r\n\r\n");
      yield* Deferred.await(asked);
      const { connections, roundTrips } = yield* dead.counts;
      assert.deepStrictEqual({ connections, roundTrips }, { connections: 1, roundTrips: 0 });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live.skipIf(isWindows)("starts, pairs and links while T3 Connect does not answer", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const relay = yield* makeLink(undefined);
      const asked = yield* Deferred.make<void>();
      yield* relay.setMiddle(({ bytes }) => {
        Deferred.doneUnsafe(asked, Effect.void);
        return bytes;
      });
      const relayUrl = relay.url.replace("http:", "https:");
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-topology-connect-" });
      const secrets = path.join(baseDir, "userdata", "secrets");
      yield* fs.makeDirectory(secrets, { recursive: true });
      // An open request to join an account makes the server call the relay as it starts.
      yield* fs.writeFileString(
        path.join(secrets, `${CLOUD_HOST_REQUEST_SECRET}.bin`),
        yield* encodeHostRequest({
          requestId: "request",
          relayUrl,
          hostKeyThumbprint: "thumbprint",
          maskedAddress: "m***@example.com",
          status: "pending",
          expiresAt: "2999-01-01T00:00:00.000Z",
          lastError: null,
        }),
      );

      const { desktop } = (yield* Topology.make({ desktop: { baseDir, relayUrl } })).environments;
      // A start that waited for the relay would have given a request up before it was ready.
      assert.strictEqual((yield* relay.counts).closed, 0);
      yield* Deferred.await(asked);
      const { laptop } = (yield* Topology.make({ laptop: {} })).environments;
      const client = yield* desktop.client({});
      yield* client.api.projects.mutate({
        headers: client.headers,
        payload: {
          type: "project.create",
          commandId: CommandId.make("create-local"),
          projectId: ProjectId.make("local"),
          title: "Local",
          workspaceRoot: desktop.workspace,
        },
      });
      const { projects } = yield* client.api.projects.snapshot({ headers: client.headers });
      assert.deepStrictEqual(
        projects.map(({ title }) => title),
        ["Local"],
      );
      const pairing = yield* decodePairing(
        yield* desktop.cli(["auth", "pairing", "create", "--json"]),
      );
      yield* laptop.cli([
        "environment",
        "link",
        desktop.origin,
        "--pairing-code",
        pairing.credential,
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live.skipIf(isWindows)("starts again after a kill, and on an earlier database", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { environments, link } = yield* Topology.make({ desktop: {} });
      const { desktop } = environments;
      const client = yield* desktop.client({ through: yield* link(desktop) });
      const create = Effect.fnUntraced(function* (title: string) {
        const workspaceRoot = path.join(desktop.workspace, title);
        yield* fs.makeDirectory(workspaceRoot);
        yield* client.api.projects.mutate({
          headers: client.headers,
          payload: {
            type: "project.create",
            commandId: CommandId.make(`create-${title}`),
            projectId: ProjectId.make(title),
            title,
            workspaceRoot,
          },
        });
      });
      const titles = client.api.projects
        .snapshot({ headers: client.headers })
        .pipe(Effect.map(({ projects }) => projects.map(({ title }) => title).toSorted()));

      yield* create("kept");
      yield* desktop.stop;
      const backup = yield* desktop.backUpDatabase;
      yield* desktop.start;
      yield* create("lost");
      yield* desktop.kill;
      assert.isTrue(Exit.isFailure(yield* Effect.exit(titles)));
      yield* desktop.start;
      assert.deepStrictEqual(yield* titles, ["kept", "lost"]);

      yield* desktop.stop;
      yield* desktop.restoreDatabase(backup);
      yield* desktop.start;
      assert.deepStrictEqual(yield* titles, ["kept"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("a server that is still starting", () => {
  it.live.skipIf(isWindows)("describes itself while its startup is held", () =>
    Effect.gen(function* () {
      const { environments } = yield* Topology.make({ starting: { holdStartup: true } });
      const { starting } = environments;
      const http = yield* HttpClient.HttpClient;

      // Asked first, and left waiting: this route takes a server that is ready.
      const gated = yield* http.get(`${starting.origin}/api/auth/session`).pipe(Effect.forkScoped);
      const description = yield* http.get(`${starting.origin}/.well-known/t3/environment`).pipe(
        Effect.timeoutOrElse({
          duration: "60 seconds",
          orElse: () => Effect.die("the description waited for the held startup"),
        }),
      );
      assert.strictEqual(description.status, 200);
      assert.isUndefined(gated.pollUnsafe());

      yield* starting.releaseStartup;
      assert.strictEqual((yield* Fiber.join(gated)).status, 200);
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)),
    ),
  );

  it.live.skipIf(isWindows)("refuses a token it never signed while its startup is held", () =>
    Effect.gen(function* () {
      const { environments } = yield* Topology.make({ starting: { holdStartup: true } });
      const { starting } = environments;
      const http = yield* HttpClient.HttpClient;
      const { api, headers: signed } = yield* starting.client({});
      const forge = (token: string) => `${token.split(".")[0]}.${"A".repeat(43)}`;
      const badlySigned = forge(signed.authorization);
      // Only a server that takes commands issues a ticket, so it starts once before the held start.
      yield* starting.releaseStartup;
      const issued = yield* api.auth.webSocketTicketFor({
        headers: signed,
        params: { use: "rpc" },
      });
      const signedTicket = Redacted.value(issued.ticket);
      yield* starting.kill;
      yield* starting.holdNextStart;
      yield* starting.start;
      // Issued by the command line while the server runs, which hears of it from the first request.
      const { headers: unseen } = yield* starting.client({});
      const projects = `${starting.origin}/api/projects`;
      const session = `${starting.origin}/api/auth/session`;
      const answered = <A, E, R>(what: string, request: Effect.Effect<A, E, R>) =>
        request.pipe(
          Effect.timeoutOrElse({
            duration: "60 seconds",
            orElse: () => Effect.die(`${what} waited for the held startup`),
          }),
        );

      // Asked first, and left waiting: a token this server signed is judged from its row, and
      // neither a request without a token nor a route that needs none is a refusal.
      const accepted = yield* http.get(projects, { headers: unseen }).pipe(Effect.forkScoped);
      const anonymous = yield* http.get(session).pipe(Effect.forkScoped);
      const open = yield* http
        .get(`${starting.origin}/.well-known/oauth-protected-resource`, {
          headers: { authorization: badlySigned },
        })
        .pipe(Effect.forkScoped);
      // None of these reaches a route that refuses, although each looks like one that does: the
      // router ends a path at a ";", and matches no long parameter and no malformed escape.
      const disguises = [
        { target: "POST /oauth/token;/../../api/projects/mutate", answer: /^HTTP\/1\.1 4(00|15) / },
        {
          target: "GET /.well-known/oauth-protected-resource;/../t3/environment",
          answer: /^HTTP\/1\.1 200 /,
        },
        { target: "GET /api/voice/synthesis/a;/models", answer: /^HTTP\/1\.1 404 / },
        {
          target: `GET /api/orchestration/threads/${"a".repeat(513)}`,
          answer: /^HTTP\/1\.1 404 /,
        },
        { target: "GET /api/orchestration/threads/%ZZ", answer: /^HTTP\/1\.1 404 / },
      ];
      const disguised = yield* Effect.forEach(disguises, ({ target }) =>
        ask(starting.origin, target, ["Authorization: Bearer malformed"]),
      );
      const socketUrl = `/ws?${ORCHESTRATION_PROTOCOL_QUERY_PARAM}=${ORCHESTRATION_PROTOCOL_VERSION}`;
      const upgrades = yield* Effect.forEach(
        [
          { target: `${socketUrl}&wsTicket=${signedTicket}`, headers: [] },
          { target: socketUrl, headers: [`Authorization: ${signed.authorization}`] },
        ],
        ({ target, headers }) =>
          ask(starting.origin, `GET ${target}`, [
            "Connection: Upgrade",
            "Upgrade: websocket",
            "Sec-WebSocket-Version: 13",
            "Sec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==",
            ...headers,
          ]),
      );

      for (const authorization of ["Bearer malformed", badlySigned]) {
        const headers = { authorization };
        const refused = yield* answered("a refusal", http.get(projects, { headers }));
        assert.strictEqual(refused.status, 401);
        const ticket = yield* answered(
          "a ticket refusal",
          http.post(`${starting.origin}/api/auth/websocket-ticket/rpc`, { headers }),
        );
        assert.strictEqual(ticket.status, 401);
        const state = yield* answered("a session state", http.get(session, { headers }));
        assert.propertyVal(yield* state.json, "authenticated", false);
      }
      // The router takes these for a route that refuses: a parameter within the server's own limit,
      // a path that ends at its ";", and a HEAD, which it serves as a GET.
      const malformed = { headers: { authorization: "Bearer malformed" } };
      for (const request of [
        http.get(`${starting.origin}/api/orchestration/threads/${"a".repeat(512)}`, malformed),
        http.get(`${projects};x`, malformed),
        http.head(projects, malformed),
      ]) {
        assert.strictEqual((yield* answered("a refusal", request)).status, 401);
      }
      const described = yield* answered(
        "the description",
        http.head(`${starting.origin}/.well-known/t3/environment`),
      );
      assert.strictEqual(described.status, 200);
      const { auth } = yield* answered(
        "a session state",
        api.auth.session({ headers: { authorization: badlySigned } }),
      );
      const refusedSockets: ReadonlyArray<{ query: string; headers: Record<string, string> }> = [
        { query: "&wsTicket=malformed", headers: {} },
        { query: `&wsTicket=${forge(signedTicket)}`, headers: {} },
        { query: "", headers: { authorization: badlySigned } },
        { query: "", headers: { cookie: `${auth.sessionCookieName}=malformed` } },
      ];
      for (const { query, headers } of refusedSockets) {
        const socket = yield* answered(
          "a socket refusal",
          http.get(`${starting.origin}${socketUrl}${query}`, { headers }),
        );
        assert.strictEqual(socket.status, 401);
      }
      for (const waiting of [accepted, anonymous, open]) assert.isUndefined(waiting.pollUnsafe());
      for (const waiting of [...disguised, ...upgrades]) assert.isUndefined(waiting.pollUnsafe());

      yield* starting.releaseStartup;
      for (const waiting of [accepted, anonymous, open]) {
        assert.strictEqual((yield* Fiber.join(waiting)).status, 200);
      }
      for (const [index, { target, answer }] of disguises.entries()) {
        assert.match(yield* Fiber.join(disguised[index]!), answer, target);
      }
      for (const waiting of upgrades) assert.match(yield* Fiber.join(waiting), /^HTTP\/1\.1 101 /);
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)),
    ),
  );
});
