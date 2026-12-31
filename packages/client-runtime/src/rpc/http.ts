import { MarkedText, markedTextEnglish, translatableMessage } from "../errors/translatable.ts";
import { msg, type Msg } from "gt-i18n";
import { readRequestBlock, RequestBlock } from "./requestBlock.ts";
import type { EnvironmentScopeRequiredError } from "@t3tools/contracts/environmentConnectHttp";
import {
  EnvironmentHttpApi,
  EnvironmentHttpCommonError,
  type EnvironmentAuthInvalidError,
  type EnvironmentConnectApprovalPendingError,
  type EnvironmentInternalError,
  type EnvironmentOperationForbiddenError,
  type EnvironmentRequestInvalidError,
  type EnvironmentResourceNotFoundError,
} from "@t3tools/contracts/environmentHttp";
import * as HttpObservability from "@t3tools/shared/httpObservability";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpApiClient from "effect/http-api/HttpApiClient";

const isEnvironmentHttpCommonError = Schema.is(EnvironmentHttpCommonError);

export class RemoteEnvironmentAuthFetchError extends Schema.TaggedError<RemoteEnvironmentAuthFetchError>()(
  "RemoteEnvironmentAuthFetchError",
  {
    message: Schema.String,
    i18nMessage: Schema.optionalKey(MarkedText),
    cause: Schema.Defect(),
    /** What on this device stopped the request, when the platform can say. */
    block: Schema.optionalKey(RequestBlock),
  },
) {}

export class RemoteEnvironmentAuthInvalidJsonError extends Schema.TaggedError<RemoteEnvironmentAuthInvalidJsonError>()(
  "RemoteEnvironmentAuthInvalidJsonError",
  {
    message: Schema.String,
    i18nMessage: Schema.optionalKey(MarkedText),
    cause: Schema.Defect(),
  },
) {}

export class RemoteEnvironmentAuthUndeclaredStatusError extends Schema.TaggedError<RemoteEnvironmentAuthUndeclaredStatusError>()(
  "RemoteEnvironmentAuthUndeclaredStatusError",
  {
    status: Schema.Number,
    requestUrl: Schema.String,
  },
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [
      msg`Remote environment endpoint ${{ url: this.requestUrl }} returned undeclared status ${{ status: String(this.status) }}.`,
    ];
  }
}

export class RemoteEnvironmentAuthTimeoutError extends Schema.TaggedError<RemoteEnvironmentAuthTimeoutError>()(
  "RemoteEnvironmentAuthTimeoutError",
  {
    requestUrl: Schema.String,
    timeoutMs: Schema.Number,
  },
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [
      msg`Remote environment endpoint ${{ url: this.requestUrl }} timed out after ${{ timeoutMs: String(this.timeoutMs) }}ms.`,
    ];
  }
}

const isRemoteEnvironmentAuthTimeoutError = Schema.is(RemoteEnvironmentAuthTimeoutError);
const isUnansweredRequest = Schema.is(
  Schema.Union([RemoteEnvironmentAuthTimeoutError, RemoteEnvironmentAuthFetchError]),
);
const isUnexpectedAnswer = Schema.is(
  Schema.Union([RemoteEnvironmentAuthUndeclaredStatusError, RemoteEnvironmentAuthInvalidJsonError]),
);

/**
 * A request to `environment` that failed on the way, without the address and status its error is
 * worded with. Null for an error the environment itself explained.
 */
export const environmentRequestFailure = (
  error: unknown,
  environment: string,
): string | Msg | null =>
  isUnansweredRequest(error)
    ? msg`${{ environment }} didn't answer.`
    : isUnexpectedAnswer(error)
      ? msg`${{ environment }} gave an unexpected answer.`
      : null;

export type RemoteEnvironmentRequestError =
  | EnvironmentRequestInvalidError
  | EnvironmentAuthInvalidError
  | EnvironmentScopeRequiredError
  | EnvironmentOperationForbiddenError
  | EnvironmentResourceNotFoundError
  | EnvironmentInternalError
  | EnvironmentConnectApprovalPendingError
  | RemoteEnvironmentAuthFetchError
  | RemoteEnvironmentAuthInvalidJsonError
  | RemoteEnvironmentAuthUndeclaredStatusError
  | RemoteEnvironmentAuthTimeoutError;

export const layerRemoteHttpClient = (
  fetchFn: typeof globalThis.fetch,
): Layer.Layer<HttpClient.HttpClient> =>
  Layer.merge(
    FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetchFn))),
    HttpObservability.layer,
  );

const remoteApiBaseUrl = (httpBaseUrl: string): string => {
  const url = new URL(httpBaseUrl);
  url.pathname = "/";
  url.search = "";
  url.hash = "";
  return url.toString();
};

export const makeEnvironmentHttpApiClient = (httpBaseUrl: string) =>
  HttpApiClient.make(EnvironmentHttpApi, {
    baseUrl: remoteApiBaseUrl(httpBaseUrl),
  });

type EnvironmentHttpApiGroup = keyof typeof EnvironmentHttpApi.groups;

const buildGroupClient = <Group extends EnvironmentHttpApiGroup>(
  httpClient: HttpClient.HttpClient,
  group: Group,
  baseUrl: string,
) => HttpApiClient.group(EnvironmentHttpApi, { httpClient, group, baseUrl });

// Building either compiles a codec per endpoint, which on a phone costs more than the request.
// Both are reused per origin: the API registers no client middleware, so the context a group
// client captures when built is never read.
const groupClients = new WeakMap<HttpClient.HttpClient, Map<string, unknown>>();
const urlBuilders = new Map<string, HttpApiClient.UrlBuilder<typeof EnvironmentHttpApi>>();

export const makeEnvironmentHttpApiGroupClient = <Group extends EnvironmentHttpApiGroup>(
  httpBaseUrl: string,
  group: Group,
) =>
  Effect.flatMap(HttpClient.HttpClient, (httpClient) => {
    const baseUrl = remoteApiBaseUrl(httpBaseUrl);
    const key = `${group} ${baseUrl}`;
    let clients = groupClients.get(httpClient);
    if (clients === undefined) {
      clients = new Map();
      groupClients.set(httpClient, clients);
    }
    const cached = clients.get(key) as
      | Effect.Success<ReturnType<typeof buildGroupClient<Group>>>
      | undefined;
    if (cached !== undefined) return Effect.succeed(cached);
    return buildGroupClient(httpClient, group, baseUrl).pipe(
      Effect.map((client) => {
        clients.set(key, client);
        return client;
      }),
    );
  });

export const makeEnvironmentHttpApiUrlBuilder = (httpBaseUrl: string) => {
  const baseUrl = remoteApiBaseUrl(httpBaseUrl);
  let builder = urlBuilders.get(baseUrl);
  if (builder === undefined) {
    builder = HttpApiClient.urlBuilder(EnvironmentHttpApi, { baseUrl });
    urlBuilders.set(baseUrl, builder);
  }
  return builder;
};

const failRemoteRequest = (
  requestUrl: string,
  cause: unknown,
  /** What is left of the request's own time, in which the platform may be asked why it failed. */
  remainingMs: number,
): Effect.Effect<never, RemoteEnvironmentRequestError> => {
  if (isRemoteEnvironmentAuthTimeoutError(cause)) {
    return Effect.fail(cause);
  }
  if (isEnvironmentHttpCommonError(cause)) {
    return Effect.fail(cause);
  }
  if (Schema.isSchemaError(cause)) {
    return Effect.fail(
      new RemoteEnvironmentAuthInvalidJsonError({
        ...translatableMessage(
          msg`Remote environment endpoint returned an invalid response from ${{ url: requestUrl }}.`,
        ),
        cause,
      }),
    );
  }
  if (HttpClientError.isHttpClientError(cause) && cause.response !== undefined) {
    const response = cause.response;
    if (response.status < 200 || response.status >= 300) {
      return Effect.fail(
        new RemoteEnvironmentAuthUndeclaredStatusError({ requestUrl, status: response.status }),
      );
    }
    return Effect.fail(
      new RemoteEnvironmentAuthInvalidJsonError({
        ...translatableMessage(
          msg`Remote environment endpoint returned an invalid response from ${{ url: requestUrl }}.`,
        ),
        cause,
      }),
    );
  }
  return Effect.flatMap(readRequestBlock(requestUrl, remainingMs), (block) =>
    Effect.fail(
      new RemoteEnvironmentAuthFetchError({
        ...translatableMessage(
          msg`Failed to fetch remote environment endpoint ${{ url: requestUrl }} (${{ cause: String(cause) }}).`,
        ),
        cause,
        ...(block === null ? {} : { block }),
      }),
    ),
  );
};

const REMOTE_REQUEST_HEDGE_DELAY = Duration.seconds(2);

/**
 * Starts `hedge`, by default an identical attempt, if an idempotent request has not settled after
 * `REMOTE_REQUEST_HEDGE_DELAY`: Tailscale can black-hole the first connection after a wake.
 * Once both run, the first success wins; it fails only when both attempts fail.
 */
export const hedgeIdempotentRequest = <A, E, R>(
  request: Effect.Effect<A, E, R>,
  hedge: Effect.Effect<A, E, R> = request,
): Effect.Effect<A, E, R> =>
  Effect.scopedWith((scope) =>
    Effect.forkIn(request, scope, { startImmediately: true }).pipe(
      Effect.flatMap((first) =>
        Fiber.join(first).pipe(
          Effect.timeoutOrElse({
            duration: REMOTE_REQUEST_HEDGE_DELAY,
            orElse: () => Effect.race(Fiber.join(first), hedge),
          }),
        ),
      ),
    ),
  );

/**
 * Multiplies how long the descriptor and sign-in requests under it wait for an answer. A machine
 * under load takes longer than the usual limits, so waiting grows once they have ended in silence.
 */
export const RequestPatience = Context.Reference<number>(
  "@t3tools/client-runtime/rpc/http/RequestPatience",
  { defaultValue: () => 1 },
);

/**
 * For pairing: a person waits for this one machine, and nothing tries again. The sign-in cannot be
 * sent twice, because the first may have spent the one-time code.
 */
export const PAIRING_REQUEST_PATIENCE = 3;

/** `executeEnvironmentHttpRequest` with `timeoutMs` multiplied by `RequestPatience`. */
export const executePatientEnvironmentHttpRequest = <A, E, R>(
  requestUrl: string,
  timeoutMs: number,
  request: Effect.Effect<A, E, R>,
): Effect.Effect<A, RemoteEnvironmentRequestError, R> =>
  Effect.flatMap(RequestPatience, (patience) =>
    executeEnvironmentHttpRequest(requestUrl, timeoutMs * patience, request),
  );

export const executeEnvironmentHttpRequest = <A, E, R>(
  requestUrl: string,
  timeoutMs: number,
  request: Effect.Effect<A, E, R>,
): Effect.Effect<A, RemoteEnvironmentRequestError, R> =>
  Effect.flatMap(Clock.monotonicTimeNanos, (startedAt) =>
    request.pipe(
      Effect.timeoutOption(Duration.millis(timeoutMs)),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(new RemoteEnvironmentAuthTimeoutError({ requestUrl, timeoutMs })),
          onSome: Effect.succeed,
        }),
      ),
      Effect.catch((cause) =>
        Effect.flatMap(Clock.monotonicTimeNanos, (now) =>
          failRemoteRequest(requestUrl, cause, timeoutMs - Number(now - startedAt) / 1e6),
        ),
      ),
    ),
  );
