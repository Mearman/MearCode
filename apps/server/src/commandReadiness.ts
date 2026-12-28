import {
  ENVIRONMENT_DESCRIPTOR_PATH,
  EnvironmentAuthenticatedAuth,
  EnvironmentHttpApi,
} from "@t3tools/contracts/environmentHttp";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FindMyWay from "effect/http/FindMyWay";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpApi from "effect/http-api/HttpApi";

import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import * as ServerRuntimeStartup from "./serverRuntimeStartup.ts";

/** What a route may do while the server is starting. */
type EarlyAnswer = "none" | "describe" | "refuse" | "refuse-upgrade";

const earlyAnswerOf = (
  group: string,
  endpoint: { readonly identifier: string; readonly path: string },
  authenticatesFirst: boolean,
): EarlyAnswer => {
  if (endpoint.path === ENVIRONMENT_DESCRIPTOR_PATH) return "describe";
  // The session state reports a refused credential as signed out instead of failing.
  const isSessionState = group === "auth" && endpoint.identifier === "session";
  return authenticatesFirst || isSessionState ? "refuse" : "none";
};

/**
 * Finds what the route a request reaches may do early. It matches with the server's own router and settings, so it reads a target exactly as the server does: where the path ends, how it is decoded and which parameters are too long.
 */
const makeEarlyRoutes = (config: Partial<FindMyWay.RouterConfig>) => {
  const routes = FindMyWay.make<EarlyAnswer>(config);
  HttpApi.reflect(EnvironmentHttpApi, {
    onGroup: () => {},
    onEndpoint: ({ group, endpoint, middleware }) =>
      routes.on(
        endpoint.method,
        endpoint.path as FindMyWay.PathInput,
        earlyAnswerOf(group.identifier, endpoint, middleware.has(EnvironmentAuthenticatedAuth)),
      ),
  });
  routes.on("GET", "/ws", "refuse-upgrade");
  return routes;
};

/**
 * Holds requests until the server takes commands. A starting server describes itself, so that it is told apart from one that is gone, and refuses a token that no stored session can make good. Every other request, the desktop's readiness proof among them, waits. The route itself refuses, so only those that authenticate first are let through.
 */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const earlyRoutes = makeEarlyRoutes(yield* HttpRouter.RouterConfig);
    return HttpRouter.middleware(
      (httpEffect) =>
        Effect.gen(function* () {
          const startup = yield* ServerRuntimeStartup.ServerRuntimeStartup;
          const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
          const request = yield* HttpServerRequest.HttpServerRequest;
          const answersEarly = Effect.gen(function* () {
            if (!(yield* startup.isStarting)) return false;
            const answer = earlyRoutes.find(request.method, request.url)?.handler ?? "none";
            if (answer === "none" || answer === "describe") return answer === "describe";
            return yield* serverAuth.refusesOnSight(
              request,
              answer === "refuse" ? "http" : "websocket-upgrade",
            );
          });
          yield* Effect.orDie(
            (yield* answersEarly) ? startup.awaitDescribable : startup.awaitCommandReady,
          );
          return yield* httpEffect;
        }),
      { global: true },
    );
  }),
);
