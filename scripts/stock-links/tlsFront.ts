// oxlint-disable effecttsgo/node-builtin-import -- A reverse proxy in front of a server under test, which Effect's HTTP client would decode.
/** An address with TLS for a server that has none, as Tailscale Serve or a tunnel gives it. */
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

const LOOPBACK = "127.0.0.1";

/** The certificate of every front. It names `localhost` and only a server told to trust it accepts it. */
export const certificate = Effect.gen(function* () {
  const path = yield* Path.Path;
  const at = (name: string) =>
    path.fromFileUrl(new URL(`../../apps/server/src/peer/fixtures/${name}`, import.meta.url));
  return { cert: yield* at("localhost-cert.pem"), key: yield* at("localhost-key.pem") };
});

/** Returns an https address that passes every request on to `origin` until the scope closes. */
export const tlsFront = Effect.fn("tlsFront")(function* (origin: string) {
  const fs = yield* FileSystem.FileSystem;
  const files = yield* certificate;
  const cert = yield* fs.readFileString(files.cert);
  const key = yield* fs.readFileString(files.key);
  const { port } = new URL(origin);
  const front = NodeHttps.createServer({ cert, key }, (request, response) => {
    const passed = NodeHttp.request(
      {
        host: LOOPBACK,
        port,
        method: request.method,
        path: request.url,
        // The host stays the one that was asked for, since the server names itself by it.
        headers: {
          ...request.headers,
          "x-forwarded-for": request.socket.remoteAddress,
          "x-forwarded-proto": "https",
        },
      },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        // Without this an event stream that has said nothing yet looks like no answer.
        response.flushHeaders();
        answer.pipe(response);
        answer.on("error", () => response.destroy());
      },
    );
    passed.on("error", () => response.destroy());
    response.on("close", () => passed.destroy());
    request.pipe(passed);
  });
  const listening = yield* Effect.acquireRelease(
    Effect.callback<number>((resume) => {
      front.once("error", (cause) => resume(Effect.die(cause)));
      front.listen(0, LOOPBACK, () => {
        const address = front.address();
        resume(
          address === null || typeof address === "string"
            ? Effect.die("a front listens on a TCP port")
            : Effect.succeed(address.port),
        );
      });
    }),
    () =>
      Effect.sync(() => {
        front.close();
        front.closeAllConnections();
      }),
  );
  return `https://localhost:${listening}`;
});
