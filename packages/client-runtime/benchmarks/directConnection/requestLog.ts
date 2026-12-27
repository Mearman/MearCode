// oxlint-disable effecttsgo/global-fetch -- The client's `HttpClient` runs on the `fetch` made here.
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

/** Says nothing until a preview opens. */
const SILENT_SUBSCRIPTION = "subscribePreviewEvents";

const BODYLESS_STATUS = new Set([204, 205, 304]);

/**
 * The network of one client: `fetch` and `WebSocket` that reach real servers and write down each
 * request. `browser` sends the preflights a page sends, which Node does not.
 */
export const makeRequestLog = (options: {
  readonly environmentsByOrigin: ReadonlyMap<string, string>;
  readonly browser: boolean;
}) => {
  const requests: Array<{ -readonly [Key in keyof LoggedRequest]: LoggedRequest[Key] }> = [];
  const answeredRounds = new Map<string, number>();
  let unansweredPings = 0;
  let onAnswered: Array<() => void> = [];
  const allAnswered = () =>
    unansweredPings === 0 &&
    requests.every(({ answered, name }) => answered || name === SILENT_SUBSCRIPTION);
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

  const send = (environment: string, name: string) => {
    const request = {
      environment,
      name,
      round: (answeredRounds.get(environment) ?? 0) + 1,
      answerBytes: 0,
      answered: false,
    };
    requests.push(request);
    return (bytes: number) => {
      request.answered = true;
      request.answerBytes += bytes;
      answeredRounds.set(
        environment,
        Math.max(answeredRounds.get(environment) ?? 0, request.round),
      );
      noticeAnswers();
    };
  };

  const allowed = new Set<string>();
  const preflight = async (environment: string, url: URL, request: Request) => {
    const headers = headersToAskFor(request);
    if (headers.every((header) => allowed.has(`${url.href} ${header}`))) return;
    const answer = send(environment, `OPTIONS ${url.pathname}`);
    const response = await globalThis.fetch(url, {
      method: "OPTIONS",
      headers: {
        origin: "https://app.example.test",
        "access-control-request-method": request.method,
        "access-control-request-headers": headers.join(","),
      },
    });
    await response.arrayBuffer();
    answer(0);
    if (!response.ok) throw new TypeError(`The preflight for ${url.pathname} was refused.`);
    if (Number(response.headers.get("access-control-max-age")) > 0) {
      for (const header of headers) allowed.add(`${url.href} ${header}`);
    }
  };

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const environment = environmentAt(url);
    if (options.browser) await preflight(environment, url, request);
    const answer = send(environment, `${request.method} ${url.pathname}`);
    const response = await globalThis.fetch(request);
    const body = await response.arrayBuffer();
    answer(body.byteLength);
    return new Response(BODYLESS_STATUS.has(response.status) ? null : body, response);
  };

  const openSocket = (url: string, headers: Readonly<Record<string, string>> | undefined) => {
    const environment = environmentAt(new URL(url));
    const opened = send(environment, "WebSocket");
    const answers = new Map<string, (bytes: number) => void>();
    const socket = new WebSocket(url, headers === undefined ? {} : { headers });
    socket.once("open", () => opened(0));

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
        if (isRpcRequest(message)) answers.set(String(message.id), send(environment, message.tag));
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
