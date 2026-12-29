// oxlint-disable effecttsgo/global-fetch, effecttsgo/global-timers -- The client's `HttpClient` runs on the `fetch` made here.
import { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";

import { WebSocket } from "../../../../apps/server/testkit/topology/node.ts";

/** One thing a client asked an environment for, in the order it was sent. */
export interface LoggedRequest {
  readonly environment: string;
  /** An HTTP method and path, an RPC method, `WebSocket`, or `OPTIONS` for a browser's preflight. */
  readonly name: string;
  /**
   * One more than the most answers in a row that the client had from this environment when it sent
   * this. A request in round 3 could not leave before two earlier ones were answered.
   */
  readonly round: number;
  /**
   * Sent a second time by one of the two attempts a client makes when an answer is slow
   * (`hedgeIdempotentRequest`). Whether it is sent at all depends on timing.
   */
  readonly hedge: boolean;
  /** Decoded bytes of the answer so far, so before compression. */
  readonly answerBytes: number;
  readonly answered: boolean;
}

const RpcRequest = Schema.TaggedStruct("Request", {
  id: Schema.Union([Schema.String, Schema.Number]),
  tag: Schema.String,
});
const RpcAnswer = Schema.Struct({
  _tag: Schema.Literals(["Chunk", "Exit"]),
  requestId: Schema.Union([Schema.String, Schema.Number]),
});
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const DescriptorJson = Schema.toCodecJson(ExecutionEnvironmentDescriptor);
const decodeDescriptor = Schema.decodeUnknownSync(Schema.fromJsonString(DescriptorJson));
const encodeDescriptor = Schema.encodeSync(DescriptorJson);
const isRpcRequest = Schema.is(RpcRequest);
const isRpcAnswer = Schema.is(RpcAnswer);
const isPing = Schema.is(Schema.TaggedStruct("Ping", {}));
const isPong = Schema.is(Schema.TaggedStruct("Pong", {}));

const messagesIn = (frame: string) => [decodeJson(frame)].flat();

/** The server marks every part of a split message but the last with a record separator. */
const PART_PREFIX = "\u001e";

/** Headers a cross-origin page may send without asking first (Fetch standard, CORS-safelisted). */
const SAFELISTED_HEADERS = new Set(["accept", "accept-language", "content-language"]);
const SAFELISTED_CONTENT_TYPES =
  /^(application\/x-www-form-urlencoded|multipart\/form-data|text\/plain)\b/;

const headersToAskFor = (request: Request) =>
  [...request.headers]
    .filter(
      ([name, value]) =>
        !SAFELISTED_HEADERS.has(name) &&
        !(name === "content-type" && SAFELISTED_CONTENT_TYPES.test(value)),
    )
    .map(([name]) => name)
    .toSorted();

/** What the first and second attempt at one HTTP request share. */
interface Attempts {
  /** The round the first one started in. */
  readonly started: number;
  /** The round of the request itself, one later once a preflight was answered. */
  sent: number;
  readonly namesSent: Set<string>;
}

/** Says nothing until a preview opens. */
export const SILENT_SUBSCRIPTION = "subscribePreviewEvents";

const BODYLESS_STATUS = new Set([204, 205, 304]);

/**
 * The network of one client: `fetch` and `WebSocket` that reach real servers and write down each
 * request. `browser` sends the preflights a page sends, which Node does not. `withoutThreadPaging`
 * turns that flag off in the descriptions that servers send.
 */
export const makeRequestLog = (options: {
  readonly environmentsByOrigin: ReadonlyMap<string, string>;
  readonly browser: boolean;
  /** Keeps back each answer to an HTTP request or preflight of this name, unless it is a `hedge`. */
  readonly slowAnswer?: { readonly name: string; readonly millis: number } | undefined;
  readonly withoutThreadPaging: boolean;
}) => {
  const requests: Array<{ -readonly [Key in keyof LoggedRequest]: LoggedRequest[Key] }> = [];
  const answeredRounds = new Map<string, number>();
  let unansweredPings = 0;
  let onAnswered: Array<() => void> = [];
  /** Requests that an answer is still expected to. */
  const open = new Set<LoggedRequest>();
  const allAnswered = () =>
    unansweredPings === 0 && [...open].every(({ name }) => name === SILENT_SUBSCRIPTION);
  const noticeAnswers = () => {
    if (!allAnswered()) return;
    for (const resolve of onAnswered) resolve();
    onAnswered = [];
  };

  const environmentAt = (url: URL) => {
    const environment = options.environmentsByOrigin.get(`http://${url.host}`);
    if (environment === undefined) throw new Error(`No measured environment at ${url.host}`);
    return environment;
  };

  const nextRound = (environment: string) => (answeredRounds.get(environment) ?? 0) + 1;

  const send = (
    environment: string,
    name: string,
    { round, hedge }: Pick<LoggedRequest, "round" | "hedge"> = {
      round: nextRound(environment),
      hedge: false,
    },
  ) => {
    const request = { environment, name, round, hedge, answerBytes: 0, answered: false };
    requests.push(request);
    open.add(request);
    return {
      answer: (bytes: number) => {
        request.answered = true;
        request.answerBytes += bytes;
        open.delete(request);
        answeredRounds.set(environment, Math.max(answeredRounds.get(environment) ?? 0, round));
        noticeAnswers();
      },
      /** No answer will come. */
      abandon: () => {
        open.delete(request);
        noticeAnswers();
      },
    };
  };

  /** Sends one HTTP request and reads its whole answer. */
  const exchange = async (
    request: Request,
    { name, round, attempts }: { name: string; round: number; attempts: Attempts },
  ): Promise<{ readonly response: Response; readonly body: ArrayBuffer }> => {
    const hedge = attempts.namesSent.has(name);
    attempts.namesSent.add(name);
    const logged = send(environmentAt(new URL(request.url)), name, { round, hedge });
    const { slowAnswer } = options;
    try {
      const response = await globalThis.fetch(request);
      if (!hedge && slowAnswer?.name === name) {
        await new Promise((resolve) => {
          setTimeout(resolve, slowAnswer.millis);
          request.signal.addEventListener("abort", resolve, { once: true });
        });
        request.signal.throwIfAborted();
      }
      const body = await response.arrayBuffer();
      logged.answer(body.byteLength);
      return { response, body };
    } catch (error) {
      logged.abandon();
      throw error;
    }
  };

  const allowed = new Set<string>();
  /** Asks as a browser does before a request with headers of its own. False if it need not. */
  const preflight = async (request: Request, attempts: Attempts): Promise<boolean> => {
    const headers = headersToAskFor(request);
    if (headers.every((header) => allowed.has(`${request.url} ${header}`))) return false;
    const { response } = await exchange(
      new Request(request.url, {
        method: "OPTIONS",
        headers: {
          origin: "https://app.example.test",
          "access-control-request-method": request.method,
          "access-control-request-headers": headers.join(","),
        },
        signal: request.signal,
      }),
      {
        name: `OPTIONS ${new URL(request.url).pathname}`,
        round: attempts.started,
        attempts,
      },
    );
    if (!response.ok) throw new TypeError(`The preflight for ${request.url} was refused.`);
    if (Number(response.headers.get("access-control-max-age")) > 0) {
      for (const header of headers) allowed.add(`${request.url} ${header}`);
    }
    // Node frees the connection a turn after the body was read. Sent sooner, the request would open
    // one more, where a browser uses the same one.
    await new Promise((resolve) => setImmediate(resolve));
    request.signal.throwIfAborted();
    return true;
  };

  /** The requests whose first attempt is still in flight. */
  const inFlight = new Map<string, Attempts>();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const key = `${request.method} ${request.url}`;
    const earlier = inFlight.get(key);
    // A second attempt shares the rounds of the first, so whichever is answered counts the same.
    const started = nextRound(environmentAt(url));
    const attempts = earlier ?? { started, sent: started, namesSent: new Set<string>() };
    if (earlier === undefined) inFlight.set(key, attempts);
    try {
      if (options.browser && (await preflight(request, attempts))) {
        attempts.sent = attempts.started + 1;
      }
      const { response, body } = await exchange(request, {
        name: `${request.method} ${url.pathname}`,
        round: attempts.sent,
        attempts,
      });
      if (options.withoutThreadPaging && url.pathname === "/.well-known/t3/environment") {
        const description = decodeDescriptor(new TextDecoder().decode(body));
        const capabilities = { ...description.capabilities, threadSnapshotPagination: false };
        return Response.json(encodeDescriptor({ ...description, capabilities }));
      }
      return new Response(BODYLESS_STATUS.has(response.status) ? null : body, response);
    } finally {
      if (earlier === undefined) inFlight.delete(key);
    }
  };

  const openSocket = (url: string, headers: Readonly<Record<string, string>> | undefined) => {
    const environment = environmentAt(new URL(url));
    const opened = send(environment, "WebSocket");
    const answers = new Map<string, (bytes: number) => void>();
    const socket = new WebSocket(url, headers === undefined ? {} : { headers });
    socket.once("open", () => opened.answer(0));

    let partBytes = 0;
    let parts = "";
    socket.on("message", (data) => {
      const frame = data.toString();
      partBytes += Buffer.byteLength(frame);
      if (frame.startsWith(PART_PREFIX)) {
        parts += frame.slice(PART_PREFIX.length);
        return;
      }
      const messages = messagesIn(parts + frame);
      for (const message of messages) {
        // A server also sends this on its own after a while, when no ping is open.
        if (isPong(message) && unansweredPings > 0) {
          unansweredPings -= 1;
          noticeAnswers();
        }
        // Messages sent together share the frame, so each gets an even part of its size.
        if (isRpcAnswer(message)) {
          answers.get(String(message.requestId))?.(Math.round(partBytes / messages.length));
        }
      }
      partBytes = 0;
      parts = "";
    });
    const write = socket.send.bind(socket);
    socket.send = (data: Parameters<typeof write>[0]) => {
      for (const message of messagesIn(String(data))) {
        if (isPing(message)) unansweredPings += 1;
        if (isRpcRequest(message)) {
          answers.set(String(message.id), send(environment, message.tag).answer);
        }
      }
      write(data);
    };
    return socket;
  };

  return {
    fetch,
    openSocket,
    /** What has been sent so far. */
    requests: (): ReadonlyArray<LoggedRequest> => requests.map((request) => ({ ...request })),
    /** Settles once every request and ping sent so far has its answer. */
    answered: () =>
      new Promise<void>((resolve) => {
        onAnswered.push(resolve);
        noticeAnswers();
      }),
  };
};
