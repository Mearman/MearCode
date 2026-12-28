import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";

import { environmentEndpointUrl } from "./endpoint.ts";
import {
  executePatientEnvironmentHttpRequest,
  hedgeIdempotentRequest,
  makeEnvironmentHttpApiGroupClient,
} from "../rpc/http.ts";

const DEFAULT_REMOTE_REQUEST_TIMEOUT_MS = 10_000;

export const fetchRemoteEnvironmentDescriptor = Effect.fn(
  "clientRuntime.environment.fetchRemoteEnvironmentDescriptor",
)(function* (input: {
  readonly httpBaseUrl: string;
  readonly timeoutMs?: number;
  readonly hedge?: boolean;
}) {
  const client = yield* makeEnvironmentHttpApiGroupClient(input.httpBaseUrl, "metadata");
  // A page on another origin is asked for a preflight only because of the trace headers.
  const request = client
    .descriptor()
    .pipe(Effect.provideService(HttpClient.TracerPropagationEnabled, false));
  return yield* executePatientEnvironmentHttpRequest(
    environmentEndpointUrl(input.httpBaseUrl, "/.well-known/t3/environment"),
    input.timeoutMs ?? DEFAULT_REMOTE_REQUEST_TIMEOUT_MS,
    input.hedge === false ? request : hedgeIdempotentRequest(request),
  );
});
