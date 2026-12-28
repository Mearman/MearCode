import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2LinkedSender } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { PeerLinkError } from "@t3tools/contracts/peerLink";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as PeerLinks from "./PeerLinks.ts";

/** The only MCP protocol version a T3 Code `/mcp` registers. */
const PROTOCOL_VERSION = "2025-06-18";

/** A title can be any length; the header carrying it stays well under HTTP header limits. */
const SENDER_TITLE_MAX_LENGTH = 200;

/** The limits a call carries to the peer: the calling agent's modes here. */
export interface PeerCallLimits {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}

/**
 * Calls a linked environment's T3 MCP tools as this environment's outside
 * agent. Each call carries the calling agent's limits in `T3-Mode-Limit`, so
 * the peer enforces the narrower of those and the link's own access.
 */
export class PeerMcpClient extends Context.Service<
  PeerMcpClient,
  {
    /** Calls `tool` on the peer and decodes its structured result with `success`. */
    readonly call: <S extends Schema.Decoder<unknown>>(input: {
      readonly environmentId: EnvironmentId;
      readonly tool: string;
      readonly arguments: Record<string, unknown>;
      readonly limits: PeerCallLimits;
      readonly questionCursor?: string | undefined;
      /** The thread here the call is made for, sent as `T3-Sender-Thread`. */
      readonly sender?: OrchestrationV2LinkedSender;
      /**
       * For a call the peer takes once per `clientRequestId`: a lost reply is repeated once.
       * While the outcome is unknown, `onUnknown` runs and `hint` ends the failure.
       */
      readonly repeat?: { readonly hint: string; readonly onUnknown: Effect.Effect<void> };
      /** Send nothing unless the link still holds this credential. */
      readonly secretName?: string | undefined;
      readonly success: S;
    }) => Effect.Effect<S["Type"], OrchestratorMcpFailure>;
    /**
     * Streams `bytes` to `relativeUrl`, the signed URL an upload prepared there answers at. Fails
     * with the error of `bytes` when the file could not be read here.
     */
    readonly upload: <E>(input: {
      readonly environmentId: EnvironmentId;
      readonly relativeUrl: string;
      readonly bytes: Stream.Stream<Uint8Array, E>;
      readonly sizeBytes: number;
      readonly mimeType: string;
    }) => Effect.Effect<void, OrchestratorMcpFailure | E>;
  }
>()("t3/peer/PeerMcpClient") {}

/**
 * The one stored credential that everything sent in this context may leave with, for work that a
 * person agreed to over that link. Once the link is made again, nothing more is sent.
 */
export const OnlyOverLink = Context.Reference<string | undefined>(
  "t3/peer/PeerMcpClient/OnlyOverLink",
  { defaultValue: () => undefined },
);

const ToolCallResponse = Schema.Struct({
  result: Schema.optional(
    Schema.Struct({
      content: Schema.Array(
        Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) }),
      ),
      structuredContent: Schema.optional(Schema.Unknown),
      isError: Schema.optional(Schema.Boolean),
    }),
  ),
  error: Schema.optional(Schema.Struct({ code: Schema.Number, message: Schema.String })),
});
const decodeToolCallResponse = Schema.decodeUnknownEffect(Schema.fromJsonString(ToolCallResponse));
const decodeFailure = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ code: OrchestratorMcpFailure.fields.code, message: Schema.String }),
  ),
);

/** What is known about a lost transport. `unreachable` names the peer and the addresses that stayed silent. */
const TransportLoss = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("unreachable"),
    label: Schema.String,
    urls: Schema.Array(Schema.String),
  }),
  Schema.Struct({ kind: Schema.Literal("sessionNotStarted") }),
  Schema.Struct({ kind: Schema.Literal("replyLost") }),
  Schema.Struct({
    kind: Schema.Literal("gateway"),
    status: Schema.Number,
    toolRequestSent: Schema.Boolean,
  }),
]);
type TransportLoss = typeof TransportLoss.Type;

const NOT_RUN = "The call did not run there.";
const MAY_HAVE_RUN = "The call may still have run there.";

/** What happened and whether the call can have run there, in words a user reads too. */
const diagnose = (loss: TransportLoss) => {
  switch (loss.kind) {
    case "unreachable":
      return `${PeerLinks.didNotAnswer(loss)} It may be offline or asleep, or its address may have changed, and the call did not run there.`;
    case "sessionNotStarted":
      return `The linked environment answered a reachability check, then did not start a session. It may be waking up or restarting. ${NOT_RUN}`;
    case "replyLost":
      return `The connection to the linked environment dropped before its reply arrived. ${MAY_HAVE_RUN}`;
    case "gateway":
      return `The linked environment's address answered HTTP ${loss.status} instead of T3 Code. That is usually a tunnel or proxy in front of it reporting that T3 Code there is down, restarting, or took too long. ${loss.toolRequestSent ? MAY_HAVE_RUN : NOT_RUN}`;
  }
};

/**
 * What the agent that asked should do next. A user is never shown this. `next` replaces the
 * general advice for a call that may have run, when the caller knows how to repeat it safely.
 */
const advise = (loss: TransportLoss, next: string | undefined) => {
  if (loss.kind === "unreachable") {
    return "Retrying right away rarely helps: go on with other work and try again later, or tell the user it is unreachable.";
  }
  return loss.kind === "replyLost" || (loss.kind === "gateway" && loss.toolRequestSent)
    ? (next ??
        "Retry a read once. Do not repeat a change unless reading there shows it did not happen; if you cannot tell, tell the user the outcome is unknown.")
    : "Retry once in a moment; if it fails again, tell the user instead of retrying.";
};

/**
 * A lost transport. Its `message` is for the agent that asked: what kind of failure it was,
 * whether the call can have run there, and whether to retry. `diagnosis` is the same without
 * the retry advice, for a user. All stay `orchestration_error`, which `RemoteDelegation`
 * already follows again.
 */
export class PeerTransportFailure extends OrchestratorMcpFailure.extend<PeerTransportFailure>(
  "PeerTransportFailure",
)({ loss: TransportLoss, cause: Schema.optionalKey(Schema.Defect()) }) {
  /** `cause` is the link error behind an unreachable peer; the other losses name no error. */
  static from(loss: TransportLoss, cause?: PeerLinkError, next?: string) {
    return new PeerTransportFailure({
      code: "orchestration_error",
      message: `${diagnose(loss)} ${advise(loss, next)}`,
      loss,
      ...(cause === undefined ? {} : { cause }),
    });
  }
  get diagnosis() {
    return diagnose(this.loss);
  }
}
export const isPeerTransportFailure = Schema.is(PeerTransportFailure);

/** The handshake's own transport failure, kept apart from one after the tool request left. */
class PeerSessionNotStarted extends Schema.TaggedError<PeerSessionNotStarted>()(
  "PeerSessionNotStarted",
  { cause: Schema.Defect() },
) {}

/** A 5xx from the peer's address, which says nothing lasting about the link. */
class PeerGatewayError extends Schema.TaggedError<PeerGatewayError>()("PeerGatewayError", {
  status: Schema.Number,
  toolRequestSent: Schema.Boolean,
}) {}

/** The peer refused the link's credential. */
class PeerLinkRefused extends Schema.TaggedError<PeerLinkRefused>()("PeerLinkRefused", {}) {
  override get message() {
    return PeerLinks.LINK_REFUSED;
  }
}

/** An answer that says nothing about what the call did, so it may have run. */
class PeerReplyUnreadable extends Schema.TaggedError<PeerReplyUnreadable>()("PeerReplyUnreadable", {
  reason: Schema.String,
}) {}

/** The link was made again since the caller looked, so its session there is another. */
const relinkedSinceRecorded = new OrchestratorMcpFailure({
  code: "orchestration_error",
  message: "The link changed while the call was being sent, so nothing was sent over the new one.",
});

/** A peer link problem, as the agent that asked hears it. */
const fromLinkError = (error: PeerLinkError) =>
  PeerLinks.isLinkedPeerSilent(error)
    ? // No address answered as this peer, so the token never left.
      PeerTransportFailure.from(
        { kind: "unreachable", label: error.label, urls: error.urls },
        error,
      )
    : new OrchestratorMcpFailure({
        code:
          error.reason === "unknown_link"
            ? "invalid_request"
            : error.reason === "expired" || error.reason === "incompatible"
              ? "capability_denied"
              : "orchestration_error",
        message: error.message,
      });

/** Not final: a task there resumes once links are on. */
const linkedEnvironmentsOffThere = new OrchestratorMcpFailure({
  code: "orchestration_error",
  message: PeerLinks.LINKS_OFF_THERE,
});

/** The body of an MCP response: JSON, or a single server-sent event carrying JSON. */
const responseJson = (contentType: string | undefined, text: string) =>
  contentType?.includes("text/event-stream") === true
    ? text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice("data:".length).trim())
        .join("")
    : text;

const make = Effect.gen(function* () {
  const links = yield* PeerLinks.PeerLinks;
  const httpClient = yield* HttpClient.HttpClient;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const refusalPause = yield* PeerLinks.RefusalPause;
  // One MCP session per peer and address, reused across calls. The peer keeps
  // sessions in memory, so a restart there answers 404 and we start a new one.
  const sessions = yield* Ref.make<ReadonlyMap<string, string>>(new Map());

  const post = (url: string, token: string, body: unknown, headers: Record<string, string>) =>
    httpClient.execute(
      HttpClientRequest.post(`${url}/mcp`).pipe(
        HttpClientRequest.setHeaders({
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${token}`,
          ...headers,
        }),
        HttpClientRequest.setBody(HttpBody.text(JSON.stringify(body), "application/json")),
      ),
    );

  // A peer that renews a used link says when it now ends; one that does not sends nothing.
  const recordLinkExpiry = (
    link: PeerLinks.ResolvedPeerLink["link"],
    headers: Readonly<Record<string, string>>,
  ) =>
    Option.match(
      Option.filter(
        Option.flatMap(
          Option.fromNullishOr(headers[McpInvocationContext.LINK_EXPIRES_AT_HEADER]),
          DateTime.make,
        ),
        (expiresAt) => !DateTime.Equivalence(expiresAt, link.expiresAt),
      ),
      {
        onNone: () => Effect.void,
        onSome: (expiresAt) => links.recordExpiry(link.environmentId, expiresAt),
      },
    );

  const openSession = Effect.fn("PeerMcpClient.openSession")(
    function* (
      { link, url, token }: PeerLinks.ResolvedPeerLink,
      limitHeader: Record<string, string>,
    ) {
      const initialized = yield* post(
        url,
        token,
        {
          jsonrpc: "2.0",
          id: 0,
          method: "initialize",
          params: {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: { name: "t3code-peer", version: "1" },
          },
        },
        limitHeader,
      );
      const sessionId = initialized.headers["mcp-session-id"];
      if (initialized.status === 403) return yield* linkedEnvironmentsOffThere;
      if (initialized.status >= 500) {
        return yield* new PeerGatewayError({ status: initialized.status, toolRequestSent: false });
      }
      if (initialized.status === 401) return yield* new PeerLinkRefused({});
      if (initialized.status !== 200 || sessionId === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: `The linked environment refused to start an MCP session (HTTP ${initialized.status}).`,
        });
      }
      yield* recordLinkExpiry(link, initialized.headers);
      const notified = yield* post(
        url,
        token,
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { ...limitHeader, "mcp-session-id": sessionId, "mcp-protocol-version": PROTOCOL_VERSION },
      );
      if (notified.status >= 500) {
        return yield* new PeerGatewayError({ status: notified.status, toolRequestSent: false });
      }
      return sessionId;
    },
    // Only the handshake is bounded: a forwarded tool call may wait for minutes.
    (effect) =>
      effect.pipe(
        Effect.timeout(PeerLinks.PROBE_TIMEOUT),
        Effect.catchTags({
          HttpClientError: (cause) => Effect.fail(new PeerSessionNotStarted({ cause })),
          TimeoutError: (cause) => Effect.fail(new PeerSessionNotStarted({ cause })),
        }),
      ),
  );

  /** One attempt: the peer's answer, or why none that can be read came back. */
  const attempt = Effect.fn("PeerMcpClient.attempt")(function* <S extends Schema.Decoder<unknown>>(
    input: Parameters<PeerMcpClient["Service"]["call"]>[0] & { readonly success: S },
    used: Ref.Ref<string | undefined>,
  ) {
    const resolved = yield* links.resolve(input.environmentId, "agent-call");
    yield* Ref.set(used, resolved.secretName);
    for (const only of [input.secretName, yield* OnlyOverLink]) {
      if (only !== undefined && resolved.secretName !== only) return yield* relinkedSinceRecorded;
    }
    const limitHeader = {
      [McpInvocationContext.MODE_LIMIT_HEADER]: `${input.limits.runtimeMode}/${input.limits.interactionMode}`,
    };
    const senderHeader =
      input.sender === undefined
        ? {}
        : {
            [McpInvocationContext.SENDER_THREAD_HEADER]: [
              input.sender.environmentId,
              input.sender.threadId,
              // Whole code points, so a cut never leaves half an emoji for encodeURIComponent.
              Array.from(input.sender.title).slice(0, SENDER_TITLE_MAX_LENGTH).join(""),
            ]
              // encodeURIComponent throws on an unpaired surrogate, which a title can hold.
              .map((part) => encodeURIComponent(part.toWellFormed()))
              .join("/"),
          };
    // The peer keeps the name this environment paired with; this one follows a rename.
    const labelHeader = {
      [McpInvocationContext.LINK_LABEL_HEADER]: encodeURIComponent(
        `${PeerLinks.LINK_CLIENT_NAME_PREFIX}${(yield* environment.getDescriptor).label}`.toWellFormed(),
      ),
    };
    const sessionKey = `${input.environmentId} ${resolved.url}`;
    const callOnce = (sessionId: string) =>
      post(
        resolved.url,
        resolved.token,
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: input.tool, arguments: input.arguments },
        },
        {
          ...limitHeader,
          ...senderHeader,
          ...(input.questionCursor === undefined
            ? {}
            : { [McpInvocationContext.QUESTION_CURSOR_HEADER]: input.questionCursor }),
          ...labelHeader,
          "mcp-session-id": sessionId,
          "mcp-protocol-version": PROTOCOL_VERSION,
        },
      );
    const existing = (yield* Ref.get(sessions)).get(sessionKey);
    const sessionId = existing ?? (yield* openSession(resolved, limitHeader));
    // The initialized session outlives a tool request, including a long wait or cancellation.
    if (existing === undefined) {
      yield* Ref.update(sessions, (current) => new Map(current).set(sessionKey, sessionId));
    }
    let response = yield* callOnce(sessionId);
    if (response.status === 404) {
      const renewed = yield* openSession(resolved, limitHeader);
      yield* Ref.update(sessions, (current) => new Map(current).set(sessionKey, renewed));
      response = yield* callOnce(renewed);
    }
    if (response.status === 401) return yield* new PeerLinkRefused({});
    if (response.status === 403) return yield* linkedEnvironmentsOffThere;
    if (response.status >= 500) {
      return yield* new PeerGatewayError({ status: response.status, toolRequestSent: true });
    }
    if (response.status !== 200) {
      return yield* new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: `The linked environment answered HTTP ${response.status}.`,
      });
    }
    yield* recordLinkExpiry(resolved.link, response.headers);
    const body = yield* decodeToolCallResponse(
      responseJson(response.headers["content-type"], yield* response.text),
    ).pipe(
      Effect.mapError(
        () =>
          // oxlint-disable-next-line t3code/require-error-cause -- MCP wire failure with no cause field; the peer's malformed answer is not relayed to the agent
          new PeerReplyUnreadable({
            reason: "The linked environment answered in an unexpected shape.",
          }),
      ),
    );
    if (body.error !== undefined) {
      return Result.fail(
        new OrchestratorMcpFailure({ code: "invalid_request", message: body.error.message }),
      );
    }
    if (body.result === undefined) {
      return yield* new PeerReplyUnreadable({
        reason: "The linked environment returned no result.",
      });
    }
    const text = body.result.content.map((part) => part.text ?? "").join("");
    if (body.result.isError === true) {
      // A refusal keeps the peer's own code, so the agent sees why it was refused.
      const refused = decodeFailure(text);
      return Result.fail(
        refused._tag === "Some"
          ? new OrchestratorMcpFailure({
              code: refused.value.code,
              message: refused.value.message,
            })
          : new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: text || "The linked environment refused the call.",
            }),
      );
    }
    const success = Schema.fromJsonString(input.success);
    return yield* Schema.decodeEffect(success)(text).pipe(
      Effect.map(Result.succeed),
      Effect.mapError(
        () =>
          // oxlint-disable-next-line t3code/require-error-cause -- MCP wire failure with no cause field; the peer's malformed answer is not relayed to the agent
          new PeerReplyUnreadable({
            reason:
              "The linked environment's answer did not match this version. Update both environments.",
          }),
      ),
    );
  });

  /** The tool request left, and nothing says what it did. */
  const outcomeUnknown = (error: { readonly _tag: string; readonly toolRequestSent?: boolean }) =>
    error._tag === "HttpClientError" ||
    error._tag === "PeerReplyUnreadable" ||
    (error._tag === "PeerGatewayError" && error.toolRequestSent === true);

  const call: PeerMcpClient["Service"]["call"] = Effect.fn("PeerMcpClient.call")(function* <
    S extends Schema.Decoder<unknown>,
  >(input: Parameters<PeerMcpClient["Service"]["call"]>[0] & { readonly success: S }) {
    const { repeat } = input;
    /** The credential of the latest attempt, so that what came of it is never held against a newer link. */
    const used = yield* Ref.make<string | undefined>(undefined);
    // A peer that cannot read its sessions for a moment refuses too. It refuses a call before it
    // runs, so the call itself is what asks again.
    const ask = attempt(input, used).pipe(
      Effect.catchTags({ PeerLinkRefused: () => Effect.delay(attempt(input, used), refusalPause) }),
    );
    let outcome = yield* Effect.result(ask);
    let unknown = Result.isFailure(outcome) && outcomeUnknown(outcome.failure);
    // An unreadable answer would be unreadable again.
    if (
      repeat !== undefined &&
      unknown &&
      Result.isFailure(outcome) &&
      outcome.failure._tag !== "PeerReplyUnreadable"
    ) {
      const again = yield* Effect.result(ask);
      if (Result.isSuccess(again)) {
        outcome = again;
        // A refusal of the repeat does not show what the first attempt did.
        unknown = Result.isFailure(again.success);
        if (Result.isFailure(again.success)) {
          const { code, message } = again.success.failure;
          outcome = Result.succeed(
            Result.fail(new OrchestratorMcpFailure({ code, message: `${message} ${repeat.hint}` })),
          );
        }
      }
      // Otherwise the first failure stands: whatever stopped the repeat, the first may have run.
      if (Result.isFailure(again) && again.failure._tag === "PeerLinkRefused") {
        yield* links.recordOutcome(input.environmentId, {
          error: again.failure.message,
          refused: true,
          secretName: yield* Ref.get(used),
        });
      }
    }
    if (repeat !== undefined && unknown) yield* repeat.onUnknown;
    const secretName = yield* Ref.get(used);
    return yield* Effect.fromResult(outcome).pipe(
      Effect.tapError((error) =>
        // Listing checks again whether the peer answers, so a stored
        // "did not answer" would only outlast the peer waking up.
        error._tag === "HttpClientError" ||
        error._tag === "PeerSessionNotStarted" ||
        error._tag === "PeerGatewayError" ||
        // The link there now is not the one that this call was meant for.
        error === relinkedSinceRecorded ||
        (error._tag === "PeerLinkError" && error.reason === "unreachable")
          ? Effect.void
          : links.recordOutcome(input.environmentId, {
              error: error._tag === "PeerReplyUnreadable" ? error.reason : error.message,
              refused: error._tag === "PeerLinkRefused",
              secretName,
            }),
      ),
      // A refusal is still an answer: the link works, so only this call fails.
      Effect.tap(() => links.recordOutcome(input.environmentId, { error: null, secretName })),
      Effect.catchTags({
        PeerLinkRefused: (error) =>
          Effect.fail(
            new OrchestratorMcpFailure({ code: "capability_denied", message: error.message }),
          ),
        PeerLinkError: (error) => Effect.fail(fromLinkError(error)),
        PeerSessionNotStarted: () =>
          Effect.fail(PeerTransportFailure.from({ kind: "sessionNotStarted" })),
        PeerGatewayError: (error) =>
          Effect.fail(
            PeerTransportFailure.from(
              { kind: "gateway", status: error.status, toolRequestSent: error.toolRequestSent },
              undefined,
              repeat?.hint,
            ),
          ),
        // Past the handshake, so the tool request left before the transport dropped.
        HttpClientError: () =>
          Effect.fail(PeerTransportFailure.from({ kind: "replyLost" }, undefined, repeat?.hint)),
        PeerReplyUnreadable: (error) =>
          Effect.fail(
            new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: repeat === undefined ? error.reason : `${error.reason} ${repeat.hint}`,
            }),
          ),
      }),
      Effect.flatMap(Effect.fromResult),
    );
  });

  const upload: PeerMcpClient["Service"]["upload"] = Effect.fn("PeerMcpClient.upload")(function* <
    E,
  >(
    input: Omit<Parameters<PeerMcpClient["Service"]["upload"]>[0], "bytes"> & {
      readonly bytes: Stream.Stream<Uint8Array, E>;
    },
  ) {
    const { url, secretName } = yield* links
      .resolve(input.environmentId, "attachment-upload")
      .pipe(Effect.mapError(fromLinkError));
    const only = yield* OnlyOverLink;
    if (only !== undefined && secretName !== only) return yield* relinkedSinceRecorded;
    // The client reports a body that failed as its own transport error.
    const unread = yield* Ref.make(Option.none<E>());
    const body = input.bytes.pipe(Stream.tapError((error) => Ref.set(unread, Option.some(error))));
    const response = yield* httpClient
      .execute(
        HttpClientRequest.post(`${url}${input.relativeUrl}`).pipe(
          HttpClientRequest.setBody(HttpBody.stream(body, input.mimeType, input.sizeBytes)),
        ),
      )
      .pipe(
        Effect.catch(() =>
          Effect.flatMap(
            Ref.get(unread),
            Option.match({
              onSome: (error) => Effect.fail<OrchestratorMcpFailure | E>(error),
              onNone: () =>
                Effect.fail(
                  // The request error is left out: it names the signed upload URL.
                  new OrchestratorMcpFailure({
                    code: "orchestration_error",
                    message: "The linked environment stopped answering mid-upload.",
                  }),
                ),
            }),
          ),
        ),
      );
    if (response.status === 204) return;
    // The route answers a refusal with its reason as text.
    const detail = (yield* response.text.pipe(Effect.orElseSucceed(() => ""))).trim();
    return yield* new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: `The linked environment refused the upload (HTTP ${response.status})${
        detail === "" ? "." : `: ${detail.slice(0, 300)}`
      }`,
    });
  });

  return PeerMcpClient.of({ call, upload });
});

export const layer = Layer.effect(PeerMcpClient, make);
