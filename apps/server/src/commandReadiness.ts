import { ENVIRONMENT_DESCRIPTOR_PATH } from "@t3tools/contracts/environmentHttp";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import * as AuthHttp from "./auth/http.ts";
import { requestUrl } from "./requestUrl.ts";
import * as ServerRuntimeStartup from "./serverRuntimeStartup.ts";

/**
 * The path of a request, or undefined unless the router is sure to match that same path. The router takes the target as sent and ends its path at a ";", so a target that a URL normalises, such as "/a;/../b", would be judged here as one route and served as another.
 */
const routedPath = (request: HttpServerRequest.HttpServerRequest) => {
  const raw = request.url.split("?", 1)[0];
  const url = requestUrl(request);
  return Option.isSome(url) && url.value.pathname === raw && !raw.includes(";") ? raw : undefined;
};

/**
 * Holds requests until the server takes commands. A starting server describes itself, so that it is told apart from one that is gone, and refuses a token that no stored session can make good. Every other request, the desktop's readiness proof among them, waits. The route itself refuses, so only those that authenticate first are let through.
 */
export const layer = HttpRouter.middleware(
  (httpEffect) =>
    Effect.gen(function* () {
      const startup = yield* ServerRuntimeStartup.ServerRuntimeStartup;
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const path = routedPath(request);
      const refuses = Effect.gen(function* () {
        if (path === undefined || !(yield* startup.isStarting)) return false;
        if (request.method === "GET" && path === "/ws") {
          return yield* serverAuth.refusesOnSight(request, "websocket-upgrade");
        }
        if (!AuthHttp.refusesBeforeWorking(request.method, path)) return false;
        return yield* serverAuth.refusesOnSight(request, "http");
      });
      const answersEarly = path === ENVIRONMENT_DESCRIPTOR_PATH || (yield* refuses);
      yield* Effect.orDie(answersEarly ? startup.awaitDescribable : startup.awaitCommandReady);
      return yield* httpEffect;
    }),
  { global: true },
);
