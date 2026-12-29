import {
  AuthMcpClientAccess,
  AuthMcpRegistrationError,
  AuthMcpTokenError,
  MCP_PEER_LINK_SOFTWARE_ID,
} from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ExecutionEnvironmentCapabilities } from "@t3tools/contracts/environment";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { managedCapabilityDenial } from "@t3tools/contracts/managedPolicy";
import {
  type PeerLink,
  type PeerLinkCheck,
  type PeerLinkCreateInput,
  type PeerLinkName,
  type PeerLinkSummary,
  PeerLinkError,
} from "@t3tools/contracts/peerLink";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import { isLocalLoopbackHost, isTailnetHost } from "@t3tools/shared/hostClassification";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { readTailnetPeers, tailnetAddressesOf, type TailnetPeer } from "@t3tools/tailscale";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PeerNameLookup from "./PeerNameLookup.ts";

const PeerHttpApi = HttpApi.make(EnvironmentHttpApi.identifier)
  .add(EnvironmentHttpApi.groups.metadata)
  .add(EnvironmentHttpApi.groups.mcpOAuth)
  .annotateMerge(EnvironmentHttpApi.annotations);

/** The redirect registered for a link. Nothing ever listens there: the code comes back in the response. */
const LINK_REDIRECT_URI = "http://127.0.0.1/t3code-peer-link";
/**
 * How long a peer's descriptor or MCP handshake may take before a route counts as unreachable. A
 * busy peer can take many seconds, over a loopback address too: a forwarded port leads elsewhere.
 */
export const PROBE_TIMEOUT = Duration.seconds(30);
/** Unlinking a peer that is gone should not take long, and its session expires by itself. */
const REVOKE_TIMEOUT = Duration.seconds(10);
/**
 * How long linking still waits for a peer's other addresses once one has answered as it. The link
 * saves only those that answered, so a slow one left out is lost until the peer is linked again.
 */
const OTHER_ADDRESS_GRACE = Duration.seconds(10);
/** How long a listing waits on a link's addresses; a real call still gives a busy or waking peer `PROBE_TIMEOUT`. */
const LIST_PROBE_TIMEOUT = Duration.seconds(3);
/**
 * One failing peer holds up the whole listing, so this is shorter than a real call's retry delay.
 * It must still outlast a network drop of up to 0.4 s, or a live peer lists as unreachable.
 */
const LIST_PROBE_RETRY_DELAY = Duration.millis(500);

/** Node's TLS verification code in a failed request's cause chain, if any. */
const certificateErrorCode = (error: unknown) => {
  let current = error;
  for (let depth = 0; depth < 6 && Predicate.isObject(current); depth++) {
    if (
      Predicate.hasProperty(current, "code") &&
      typeof current.code === "string" &&
      /CERT|SELF_SIGNED|UNABLE_TO_(GET|VERIFY)|INVALID_(CA|PURPOSE)|PATH_LENGTH_EXCEEDED|HOSTNAME_MISMATCH/.test(
        current.code,
      )
    )
      return current.code;
    current = Predicate.hasProperty(current, "cause") ? current.cause : undefined;
  }
  return undefined;
};

/** A usable link: where to reach the peer and the token to send there. */
export interface ResolvedPeerLink {
  readonly link: PeerLink;
  /** The first address that answered as this peer. */
  readonly url: string;
  readonly token: string;
  /** Names the stored credential. Linking again makes a new one, and so a new session there. */
  readonly secretName: string;
  /** What the peer said it can do when it answered. */
  readonly capabilities: ExecutionEnvironmentCapabilities;
}

/**
 * The calls that go to a link's stored address once its public description matches, which does not
 * prove who answers. The list is closed: a new kind of call goes only to an address that TLS or
 * Tailscale verifies, over the connection that was verified, as the check of a listing does.
 */
type LinkCall =
  | "agent-call"
  | "attachment-upload"
  | "capability-read"
  | "client-pairing"
  | "thread-read";

/**
 * How long to wait before a refused request is made once more, which is what tells a peer that
 * cannot read its sessions for a moment from one that revoked the link.
 */
export const RefusalPause = Context.Reference<Duration.Duration>("t3/peer/PeerLinks/RefusalPause", {
  defaultValue: () => Duration.millis(500),
});

export interface LinkOptions {
  /** Runs before the pairing code goes to `origin`, where nothing proves who answers. */
  readonly beforeUnprovenSignIn?: (origin: string) => Effect.Effect<void>;
}

/** What the last use of a link came to. */
interface PeerLinkOutcome {
  /** Null once the peer accepted the link's credential. */
  readonly error: string | null;
  /** The peer refused the credential itself. */
  readonly refused?: boolean;
  /** The credential used. The outcome is dropped when the link holds another by now. */
  readonly secretName?: string | undefined;
}

/** A peer that refuses the link's credential, as whoever used the link hears it. */
export const LINK_REFUSED =
  "The linked environment no longer accepts this link. It may have been revoked there; link it again.";

/** A peer whose links are off, by policy or an older one's Labs beta. The link itself stands. */
export const LINKS_OFF_THERE =
  "The linked environment has linked environments turned off, by its organization's policy or, on an older version, in its Settings → Labs.";

/** What a link's session is called in the peer's Connections, before this environment's label. */
export const LINK_CLIENT_NAME_PREFIX = "T3 Code · ";

/**
 * Links from this environment to others. Linking signs this environment in to
 * the peer's `/mcp` as an outside agent with a pairing code from the peer, the
 * same MCP OAuth flow an outside agent uses, without a browser. The peer's
 * session token is kept in the server secret store; the table keeps the rest.
 */
export class PeerLinks extends Context.Service<
  PeerLinks,
  {
    /** Why links are off here, when a managed policy switches them off; links stay unlinkable. */
    readonly disabled?: string | undefined;
    readonly link: (
      input: PeerLinkCreateInput,
      options?: LinkOptions,
    ) => Effect.Effect<PeerLink, PeerLinkError>;
    /**
     * Links like `link`, except that a machine whose link has not expired is
     * left as it is, with its pairing code unused.
     */
    readonly linkUnlessLinked: (
      input: PeerLinkCreateInput,
      options?: LinkOptions,
    ) => Effect.Effect<{ readonly link: PeerLink; readonly alreadyLinked: boolean }, PeerLinkError>;
    readonly list: Effect.Effect<ReadonlyArray<PeerLinkSummary>, PeerLinkError>;
    /** The unexpired links' names, from what is stored, without asking any peer. */
    readonly names: Effect.Effect<ReadonlyArray<PeerLinkName>, PeerLinkError>;
    /** The stored link, without asking the peer whether it answers. */
    readonly get: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<Option.Option<PeerLink>, PeerLinkError>;
    /** Forgets the link here, then asks the peer to end the link's session. */
    readonly unlink: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<{ readonly removed: boolean; readonly endedThere: boolean }, PeerLinkError>;
    /** An address that answers as the linked peer, with its token, ready to call. */
    readonly resolve: (
      environmentId: EnvironmentId,
      call: LinkCall,
    ) => Effect.Effect<ResolvedPeerLink, PeerLinkError>;
    /** The `secretName` of the present link, without reaching the peer. */
    readonly secretName: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<Option.Option<string>, PeerLinkError>;
    /** Whether the peer refused the present link's credential, and has accepted it on no call since. */
    readonly isRefused: (environmentId: EnvironmentId) => Effect.Effect<boolean, PeerLinkError>;
    /** Records the outcome of a call, so listing shows whether the peer answered last time. */
    readonly recordOutcome: (
      environmentId: EnvironmentId,
      outcome: PeerLinkOutcome,
    ) => Effect.Effect<void>;
    /** Records a later end the peer gives the link's session: using a link renews it there. */
    readonly recordExpiry: (
      environmentId: EnvironmentId,
      expiresAt: DateTime.Utc,
    ) => Effect.Effect<void>;
  }
>()("t3/peer/PeerLinks") {}

interface PeerLinkRow {
  readonly environment_id: string;
  readonly secret_name: string;
  readonly label: string;
  readonly urls_json: string;
  readonly access: string;
  readonly linked_at: string;
  readonly expires_at: string;
  readonly last_reached_at: string | null;
  readonly last_error: string | null;
  readonly fenced: number;
  /** When the peer refused this credential, unless it accepted it since. */
  readonly refused_at: string | null;
}

const decodeUrls = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const encodeUrls = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const decodeAccess = Schema.decodeUnknownEffect(AuthMcpClientAccess);

/** Fails with a fixed storage error that keeps its cause; the log gets the details. */
const failStorage = (cause: unknown) =>
  Effect.logWarning("Peer link storage failed", cause).pipe(
    Effect.andThen(
      Effect.fail(
        new PeerLinkError({
          reason: "storage",
          message:
            "Linked environments could not be read or saved here. The server log has details.",
          cause,
        }),
      ),
    ),
  );

/**
 * The base URL a peer is reached at, normalised to its origin. The pairing
 * code and then the link's token travel to it, so plain http is accepted only
 * where the network already encrypts: this machine, or a Tailscale address.
 */
const peerOrigin = (url: string) => {
  const parsed = URL.parse(url);
  if (parsed === null || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) {
    return Effect.fail(
      new PeerLinkError({
        reason: "unreachable",
        // Never the address as given: it may hold a username, password or query.
        message: "That address is not an http or https address.",
      }),
    );
  }
  if (
    parsed.protocol === "http:" &&
    !isLocalLoopbackHost(parsed.hostname) &&
    !isTailnetHost(parsed.hostname)
  ) {
    return Effect.fail(
      new PeerLinkError({
        reason: "unreachable",
        message: `${parsed.origin} is plain http, which would send the link's credentials unencrypted. Use its https address, or its Tailscale address.`,
      }),
    );
  }
  return Effect.succeed(parsed.origin);
};

/** The system error under a failed connection, such as ECONNREFUSED or ENOTFOUND. */
const connectionCode = (cause: unknown) =>
  [cause, Predicate.hasProperty(cause, "cause") ? cause.cause : undefined]
    .map((error) => (Predicate.hasProperty(error, "code") ? error.code : undefined))
    .find(Predicate.isString);

/** What a silent linked peer reads as, wherever it is told. */
export const didNotAnswer = (peer: {
  readonly label: string;
  readonly urls: ReadonlyArray<string>;
}) => `${peer.label} did not answer at ${peer.urls.join(", ")}.`;

/**
 * No address of a linked peer answered as that peer. It names the peer and the addresses tried,
 * so a caller that says more about the failure builds its own sentence from them. Clients
 * receive it as the `PeerLinkError` it is.
 */
export class LinkedPeerSilent extends PeerLinkError.extend<LinkedPeerSilent>("LinkedPeerSilent")({
  label: Schema.String,
  urls: Schema.Array(Schema.String),
}) {
  static at(peer: { readonly label: string; readonly urls: ReadonlyArray<string> }) {
    return new LinkedPeerSilent({
      reason: "unreachable",
      message: didNotAnswer(peer),
      label: peer.label,
      urls: peer.urls,
    });
  }
}
export const isLinkedPeerSilent = Schema.is(LinkedPeerSilent);

/** Why `origin` did not answer as T3 Code, short enough for a toast. Never echoes a body. */
const probeFailure = (
  origin: string,
  error: HttpClientError.HttpClientError | Schema.SchemaError | Cause.TimeoutError,
  timeout: Duration.Duration,
) => {
  const unreachable = (message: string) => new PeerLinkError({ reason: "unreachable", message });
  const certificate = certificateErrorCode(error);
  if (certificate !== undefined) {
    return unreachable(`${origin} presented a certificate this machine rejected (${certificate}).`);
  }
  if (Cause.isTimeoutError(error)) {
    return unreachable(`${origin} did not answer within ${Duration.toSeconds(timeout)} seconds.`);
  }
  if (HttpClientError.isHttpClientError(error) && error.reason._tag === "TransportError") {
    const code = connectionCode(error.reason.cause);
    return unreachable(
      code === undefined ? `${origin} did not answer.` : `${origin} did not answer (${code}).`,
    );
  }
  return new PeerLinkError({
    reason: "not_a_t3_environment",
    message: `${origin} answered, but not as a T3 Code environment this version understands.`,
  });
};

/** Whether a host is this machine's own loopback. Tests serve their peers there, so they narrow it. */
export const LoopbackHost = Context.Reference<(host: string) => boolean>(
  "t3/peer/PeerLinks/LoopbackHost",
  { defaultValue: () => isLocalLoopbackHost },
);

/** Whether a peer holds a linked agent to its limits and keeps its work within its link. */
const linkLimitsHold = (peer: { readonly capabilities: ExecutionEnvironmentCapabilities }) =>
  peer.capabilities.mcpModeLimitHeader === true && peer.capabilities.linkFence === true;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const httpClient = yield* HttpClient.HttpClient;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const isOwnLoopback = yield* LoopbackHost;
  const refusalPause = yield* RefusalPause;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const scope = yield* Scope.Scope;
  const disabled = managedCapabilityDenial(serverSettings.managedPolicy, "linkedEnvironments");

  /** A fresh name for one link's token; the row records it. */
  const newSecretName = random.randomBytes(16).pipe(
    Effect.map((bytes) => `peer-link-${Hex.encode(bytes)}`),
    Effect.orDie,
  );

  // Only the origin `peerOrigin` checked may receive a pairing code or token:
  // a redirect could forward them anywhere, including plain http.
  // Their connections look names up through the peer gate, so names the resolver does not
  // answer cannot hold up other outbound requests.
  const clock = yield* Clock.clockWith(Effect.succeed);
  const peerNameResolver =
    (yield* PeerNameLookup.Resolver) ??
    (yield* Effect.acquireRelease(
      Effect.all({
        executable: HostProcess.ExecutablePath,
        isExecutable: HostProcess.IsExecutable,
        environment: HostProcess.Environment,
        platform: HostProcess.Platform,
      }).pipe(Effect.map(PeerNameLookup.makeWorkerResolver)),
      (resolver) => Effect.sync(resolver.close),
    ));
  const peerNames = PeerNameLookup.make(peerNameResolver, () => clock.currentTimeMillisUnsafe());
  const peerFetch = yield* Effect.acquireRelease(
    Effect.sync(() => PeerNameLookup.makeFetch(peerNames.lookup)),
    (made) => Effect.promise(() => made.close()),
  );
  const httpClientOver = (fetch: typeof globalThis.fetch) =>
    HttpClient.transform(httpClient, (response) =>
      response.pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        Effect.provideService(FetchHttpClient.Fetch, fetch),
      ),
    );
  const peerHttpClient = httpClientOver(peerFetch.fetch);

  const clientFor = (origin: string, http = peerHttpClient) =>
    HttpApiClient.make(PeerHttpApi, { baseUrl: origin }).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
    );

  /** The environment answering at `origin`, or why nothing there answers as T3 Code. */
  const probe = (
    origin: string,
    timeout: Duration.Duration,
    retryDelay = Duration.seconds(1),
    http = peerHttpClient,
  ) =>
    clientFor(origin, http).pipe(
      Effect.flatMap((client) => client.metadata.descriptor()),
      // A brief network drop must not list a live peer as down; the timeout still bounds both tries.
      Effect.retry({
        times: 1,
        schedule: Schedule.spaced(retryDelay),
        while: (error) => certificateErrorCode(error) === undefined,
      }),
      Effect.timeout(timeout),
      // No cause: a decode error can carry the response body to the client.
      Effect.mapError((error) => probeFailure(origin, error, timeout)),
    );

  /** Whether `url` answers as `environmentId`, counting any failure as no. */
  const answersAs = Effect.fn("PeerLinks.answersAs")(function* (
    url: string,
    environmentId: EnvironmentId,
    options?: {
      readonly timeout?: Duration.Duration;
      readonly retryDelay?: Duration.Duration;
      readonly http?: HttpClient.HttpClient;
    },
  ) {
    const found = yield* probe(
      url,
      options?.timeout ?? PROBE_TIMEOUT,
      options?.retryDelay,
      options?.http,
    ).pipe(Effect.option);
    return Option.filter(found, (peer) => peer.environmentId === environmentId);
  });

  const toLink = Effect.fn("PeerLinks.toLink")(function* (row: PeerLinkRow) {
    return {
      environmentId: EnvironmentId.make(row.environment_id),
      label: row.label,
      urls: yield* decodeUrls(row.urls_json),
      access: yield* decodeAccess(row.access),
      linkedAt: DateTime.makeUnsafe(row.linked_at),
      // Its token predates link fencing, so the peer would not fence its work:
      // like an expired link, only a new pairing code brings it back.
      expiresAt: DateTime.makeUnsafe(row.fenced === 1 ? row.expires_at : row.linked_at),
      lastReachedAt: row.last_reached_at === null ? null : DateTime.makeUnsafe(row.last_reached_at),
      lastError: row.last_error,
    } satisfies PeerLink;
  }, Effect.catch(failStorage));

  const readRows = sql<PeerLinkRow>`
    SELECT links.*, refusals.refused_at FROM peer_environment_links links
    LEFT JOIN fork_peer_link_refusals refusals ON refusals.secret_name = links.secret_name
    ORDER BY links.label, links.environment_id
  `.pipe(NodeSqliteClient.readOnly, Effect.catch(failStorage));

  const readRow = (environmentId: EnvironmentId) =>
    sql<PeerLinkRow>`
      SELECT links.*, refusals.refused_at FROM peer_environment_links links
      LEFT JOIN fork_peer_link_refusals refusals ON refusals.secret_name = links.secret_name
      WHERE links.environment_id = ${environmentId}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.catch(failStorage),
      Effect.map((rows) => Option.fromNullishOr(rows[0])),
    );

  /** The tailnet's other machines, or none where Tailscale cannot be asked or is not used. */
  const tailnetPeers = readTailnetPeers.pipe(
    Effect.orElseSucceed((): ReadonlyArray<TailnetPeer> => []),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
  );

  /** Whether only Tailscale can prove who answers at `url`. */
  const needsTailscale = (url: string) =>
    !url.startsWith("https:") && isTailnetHost(new URL(url).hostname);
  /** Whether something can prove who answers at `url`, before anything is asked. */
  const isProvable = (url: string) => url.startsWith("https:") || needsTailscale(url);

  /**
   * A client whose requests to `origin` reach the machine it names, which TLS proves, or
   * Tailscale's own status when they go to the address given there. None where neither does.
   */
  const provenClient = Effect.fnUntraced(function* (
    origin: string,
    tailnet: Effect.Effect<ReadonlyArray<TailnetPeer>>,
  ) {
    if (origin.startsWith("https:")) return Option.some(peerHttpClient);
    if (!isProvable(origin)) return Option.none();
    const addresses = tailnetAddressesOf(yield* tailnet, new URL(origin).hostname);
    if (addresses.length === 0) return Option.none();
    const bound = yield* Effect.acquireRelease(
      Effect.sync(() => PeerNameLookup.makeBoundFetch(addresses)),
      (made) => Effect.promise(() => made.close()),
    );
    return Option.some(httpClientOver(bound.fetch));
  });

  /** Signs in to the peer's `/mcp` with a pairing code: register, decide, exchange. */
  const signIn = Effect.fn("PeerLinks.signIn")(
    function* (
      origin: string,
      input: PeerLinkCreateInput,
      clientName: string,
      http: HttpClient.HttpClient,
    ) {
      const client = yield* clientFor(origin, http);
      // Only the peer's own refusals are rejections. A dropped connection or
      // an answer this version cannot read is classified below.
      const registered = yield* client.mcpOAuth
        .register({
          payload: {
            client_name: clientName,
            redirect_uris: [LINK_REDIRECT_URI],
            software_id: MCP_PEER_LINK_SOFTWARE_ID,
          },
        })
        .pipe(
          // A plain Schema.Error has no tag to catch by.
          Effect.catchIf(Schema.is(AuthMcpRegistrationError), (error) =>
            Effect.fail(
              new PeerLinkError({
                reason: "pairing_rejected",
                message: `The peer refused to register this environment: ${error.message}`,
              }),
            ),
          ),
        );
      const verifier = Base64Url.encode(yield* random.randomBytes(32));
      const challenge = Base64Url.encode(
        yield* digest.digest(Digest.sha256, new TextEncoder().encode(verifier)).pipe(Effect.orDie),
      );
      const state = Base64Url.encode(yield* random.randomBytes(16));
      const resource = `${origin}/mcp`;
      const decided = yield* client.mcpOAuth
        .decision({
          headers: {},
          payload: {
            authorization: {
              response_type: "code",
              client_id: registered.client_id,
              redirect_uri: LINK_REDIRECT_URI,
              code_challenge: challenge,
              code_challenge_method: "S256",
              state: Redacted.make(state),
              resource,
            },
            decision: { _tag: "pairing-code", access: input.access, code: input.pairingCode },
          },
        })
        .pipe(
          Effect.catchTags({
            AuthMcpApprovalError: (error) =>
              Effect.fail(
                new PeerLinkError({ reason: "pairing_rejected", message: error.message }),
              ),
          }),
        );
      const redirect = URL.parse(decided.redirectTo);
      if (redirect === null) {
        return yield* new PeerLinkError({
          reason: "incompatible",
          message: `${origin} answered the sign-in with an address this version cannot read. Update both environments.`,
        });
      }
      const code = redirect.searchParams.get("code");
      if (code === null || redirect.searchParams.get("state") !== state) {
        return yield* new PeerLinkError({
          reason: "pairing_rejected",
          message:
            redirect.searchParams.get("error_description") ??
            "The peer did not approve the link. Check the pairing code and try again.",
        });
      }
      return yield* client.mcpOAuth
        .token({
          payload: {
            grant_type: "authorization_code",
            code: Redacted.make(code),
            redirect_uri: LINK_REDIRECT_URI,
            client_id: registered.client_id,
            code_verifier: Redacted.make(verifier),
            resource,
          },
        })
        .pipe(
          Effect.catchIf(Schema.is(AuthMcpTokenError), (error) =>
            Effect.fail(
              new PeerLinkError({
                reason: "pairing_rejected",
                message: `The peer refused the sign-in: ${error.message}`,
              }),
            ),
          ),
        );
    },
    (effect, origin) =>
      effect.pipe(
        // Endpoint errors are mapped above; what is left is the transport or an
        // answer this version cannot decode.
        Effect.catchTags({
          SchemaError: (cause) =>
            Effect.fail(
              new PeerLinkError({
                reason: "incompatible",
                message: `${origin} answered in a shape this version does not understand. Update both environments.`,
                cause,
              }),
            ),
          HttpClientError: (cause) =>
            Effect.fail(
              new PeerLinkError({
                reason: "unreachable",
                message: `${origin} stopped answering while linking.`,
                cause,
              }),
            ),
        }),
      ),
  );

  /**
   * The addresses that answer as `environmentId`, in the order given, with
   * what the first one answered. Addresses this environment would not send
   * credentials to are skipped; when none answers as it, the failure says why
   * for each.
   */
  const answeringAs = Effect.fn("PeerLinks.answeringAs")(function* (
    urls: ReadonlyArray<string>,
    environmentId: EnvironmentId,
    name: string,
    /** Where this environment's link to it already goes. */
    linkedAt: ReadonlyArray<string>,
  ) {
    const oneAnswered = yield* Deferred.make<void>();
    const checked = yield* Effect.forEach(
      urls,
      (url) =>
        Effect.gen(function* () {
          const origin = yield* peerOrigin(url);
          // Loopback is this machine, where anything may answer as the one picked. A link made
          // there, as at a forwarded port, is still made again where it is.
          if (isOwnLoopback(new URL(origin).hostname) && !linkedAt.includes(origin)) {
            return yield* new PeerLinkError({
              reason: "unreachable",
              message: `${origin} is this machine, not ${name}.`,
            });
          }
          const descriptor = yield* probe(origin, PROBE_TIMEOUT).pipe(
            // A dead address must not hold up linking at one that works.
            Effect.raceFirst(
              Deferred.await(oneAnswered).pipe(
                Effect.andThen(Effect.sleep(OTHER_ADDRESS_GRACE)),
                Effect.andThen(
                  Effect.fail(
                    new PeerLinkError({
                      reason: "unreachable",
                      message: `${origin} did not answer.`,
                    }),
                  ),
                ),
              ),
            ),
          );
          if (descriptor.environmentId !== environmentId) {
            return yield* new PeerLinkError({
              reason: "unreachable",
              message: `${origin} answered as another environment, ${descriptor.label}.`,
              answeredAs: descriptor.label,
            });
          }
          yield* Deferred.succeed(oneAnswered, undefined);
          return { origin, descriptor };
        }).pipe(Effect.result),
      { concurrency: "unbounded" },
    );
    const matching = checked.flatMap((result) =>
      Result.isSuccess(result) ? [result.success] : [],
    );
    const first = matching[0];
    if (first === undefined) {
      const failures = checked.flatMap((result) =>
        Result.isFailure(result) ? [result.failure] : [],
      );
      const answeredAs = failures.find((failure) => failure.answeredAs !== undefined)?.answeredAs;
      return yield* new PeerLinkError({
        reason: "unreachable",
        message: `This environment could not reach ${name}: ${failures.map((failure) => failure.message).join(" ")}`,
        ...(answeredAs === undefined ? {} : { answeredAs }),
      });
    }
    // Each address is kept once, even when two spellings share an origin.
    const origins = [...new Set(matching.map((found) => found.origin))];
    return { primary: first.origin, peer: first.descriptor, origins };
  });

  /** The peer at `url`, with every address checked for credentials first. */
  const answeringAt = Effect.fn("PeerLinks.answeringAt")(function* (urls: ReadonlyArray<string>) {
    const origins = yield* Effect.forEach(urls, peerOrigin);
    const primary = origins[0]!;
    return { primary, peer: yield* probe(primary, PROBE_TIMEOUT), origins };
  });

  const linkWith = Effect.fn("PeerLinks.link")(function* (
    input: PeerLinkCreateInput,
    keepLinked: boolean,
    options: LinkOptions = {},
  ) {
    if (disabled !== undefined) {
      return yield* new PeerLinkError({ reason: "disabled", message: disabled });
    }
    const urls = [input.url, ...(input.alternateUrls ?? [])];
    const readTailnet = yield* Effect.cached(tailnetPeers);
    const expected =
      input.expectedEnvironmentId === undefined
        ? Option.none()
        : yield* readRow(input.expectedEnvironmentId);
    const linkedAt = Option.isSome(expected) ? (yield* toLink(expected.value)).urls : [];
    // The user picked a machine: link through the addresses that answer as
    // it, so one that now answers as another never receives the pairing code.
    const { primary, peer, origins } =
      input.expectedEnvironmentId === undefined
        ? yield* answeringAt(urls)
        : yield* answeringAs(
            urls,
            input.expectedEnvironmentId,
            input.expectedLabel ?? input.expectedEnvironmentId,
            linkedAt,
          );
    const row = yield* readRow(peer.environmentId);
    const stored = Option.isSome(row) ? yield* toLink(row.value) : undefined;
    const current =
      stored !== undefined && DateTime.isGreaterThan(stored.expiresAt, yield* DateTime.now)
        ? stored
        : undefined;
    const refused = Option.isSome(row) && row.value.refused_at !== null;
    if (keepLinked && current !== undefined && !refused) {
      return { link: current, alreadyLinked: true };
    }
    // Anything can answer as a linked machine, so an address alone renews its
    // link only where the link already reaches it, and never moves it.
    if (
      input.expectedEnvironmentId === undefined &&
      current !== undefined &&
      !current.urls.includes(primary)
    ) {
      return yield* new PeerLinkError({
        reason: "pairing_rejected",
        message: `${primary} answers as ${current.label}, which is already linked at another address. If ${current.label} moved, forget that link first.`,
      });
    }
    const self = yield* environment.getDescriptor;
    if (peer.environmentId === self.environmentId) {
      return yield* new PeerLinkError({
        reason: "self",
        message: "That address is this environment.",
      });
    }
    if (!linkLimitsHold(peer)) {
      return yield* new PeerLinkError({
        reason: "incompatible",
        message: `${peer.label} runs a T3 Code version that cannot keep a linked agent's limits. Update it, then link again.`,
      });
    }
    const issued = yield* Effect.gen(function* () {
      const clientName = `${LINK_CLIENT_NAME_PREFIX}${self.label}`;
      // A picked machine is signed in to where something proves who answers, if any of its
      // addresses does. An address given alone is the one the person meant.
      const candidates = input.expectedEnvironmentId === undefined ? [primary] : origins;
      const misplaced = new Set<string>();
      for (const origin of candidates) {
        const proven = yield* provenClient(origin, readTailnet);
        if (Option.isNone(proven)) continue;
        // Tailscale can place the machine elsewhere than its name leads, which is where the
        // description came from.
        if (needsTailscale(origin)) {
          const there = yield* answersAs(origin, peer.environmentId, { http: proven.value });
          if (Option.isNone(there)) {
            misplaced.add(origin);
            continue;
          }
        }
        return yield* signIn(origin, input, clientName, proven.value);
      }
      const unproven = candidates.find((origin) => !misplaced.has(origin));
      if (unproven === undefined) {
        return yield* new PeerLinkError({
          reason: "unreachable",
          message: `${peer.label} does not answer where Tailscale says it is, so no pairing code was sent.`,
        });
      }
      yield* options.beforeUnprovenSignIn?.(unproven) ?? Effect.void;
      return yield* signIn(unproven, input, clientName, peerHttpClient);
    }).pipe(Effect.scoped);
    const now = yield* DateTime.now;
    const linked: PeerLink = {
      environmentId: peer.environmentId,
      label: peer.label,
      urls: origins,
      access: input.access,
      linkedAt: now,
      expiresAt: DateTime.add(now, { seconds: issued.expires_in }),
      lastReachedAt: now,
      lastError: null,
    };
    // The token goes under a name of its own before the row points at it,
    // so the row and its token are replaced together.
    const secretName = yield* newSecretName;
    yield* secrets
      .set(secretName, new TextEncoder().encode(issued.access_token))
      .pipe(Effect.catch(failStorage));
    // A token no row names could never be removed.
    const previous = yield* Effect.gen(function* () {
      const urlsJson = yield* encodeUrls(origins).pipe(Effect.catch(failStorage));
      const previous = yield* readRow(peer.environmentId);
      yield* sql`
        INSERT INTO peer_environment_links (
          environment_id, secret_name, label, urls_json, access, linked_at, expires_at,
          last_reached_at, last_error, fenced
        ) VALUES (
          ${linked.environmentId}, ${secretName}, ${linked.label}, ${urlsJson}, ${linked.access},
          ${DateTime.formatIso(linked.linkedAt)}, ${DateTime.formatIso(linked.expiresAt)},
          ${DateTime.formatIso(now)}, NULL, 1
        )
        ON CONFLICT (environment_id) DO UPDATE SET
          secret_name = excluded.secret_name,
          fenced = excluded.fenced,
          label = excluded.label,
          urls_json = excluded.urls_json,
          access = excluded.access,
          linked_at = excluded.linked_at,
          expires_at = excluded.expires_at,
          last_reached_at = excluded.last_reached_at,
          last_error = NULL
      `.pipe(Effect.catch(failStorage));
      return previous;
    }).pipe(Effect.onError(() => secrets.remove(secretName).pipe(Effect.ignore)));
    // Linking again replaces the old token and ends its session there, as unlinking does.
    // A racing link may leave its own behind; it is unused either way.
    if (Option.isSome(previous) && previous.value.secret_name !== secretName) {
      const token = yield* secrets
        .get(previous.value.secret_name)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      yield* secrets.remove(previous.value.secret_name).pipe(Effect.ignore);
      if (Option.isSome(token)) {
        yield* revokeAtPeer(
          peer.environmentId,
          previous.value.urls_json,
          new TextDecoder().decode(token.value),
        );
      }
    }
    return { link: linked, alreadyLinked: false };
  });

  const link: PeerLinks["Service"]["link"] = (input, options) =>
    linkWith(input, false, options).pipe(Effect.map((result) => result.link));
  const linkUnlessLinked: PeerLinks["Service"]["linkUnlessLinked"] = (input, options) =>
    linkWith(input, true, options);

  /** A peer's label follows its machine name, so the link takes the one its own address answers with. */
  const withLabel = (link: PeerLink, label: string) =>
    label === link.label
      ? Effect.succeed(link)
      : sql`
          UPDATE peer_environment_links SET label = ${label}
          WHERE environment_id = ${link.environmentId}
        `.pipe(Effect.ignoreCause({ log: true }), Effect.as({ ...link, label }));

  const recordOutcome: PeerLinks["Service"]["recordOutcome"] = Effect.fn("PeerLinks.recordOutcome")(
    function* (environmentId, { error, refused, secretName }) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const used = sql.and([
        sql`environment_id = ${environmentId}`,
        ...(secretName === undefined ? [] : [sql`secret_name = ${secretName}`]),
      ]);
      if (error === null) {
        yield* sql`
          UPDATE peer_environment_links SET last_reached_at = ${now}, last_error = NULL WHERE ${used}
        `;
        yield* sql`
          DELETE FROM fork_peer_link_refusals
          WHERE secret_name IN (SELECT secret_name FROM peer_environment_links WHERE ${used})
        `;
        return;
      }
      yield* sql`UPDATE peer_environment_links SET last_error = ${error} WHERE ${used}`;
      if (refused === true) {
        yield* sql`
          INSERT OR REPLACE INTO fork_peer_link_refusals (secret_name, refused_at)
          SELECT secret_name, ${now} FROM peer_environment_links WHERE ${used}
        `;
      }
    },
    Effect.ignoreCause({ log: true }),
  );

  /** The peer took the credential, which ends only what was wrong with the link itself. */
  const recordAccepted = Effect.fn("PeerLinks.recordAccepted")(
    function* (row: PeerLinkRow) {
      yield* sql`
        UPDATE peer_environment_links SET last_error = NULL
        WHERE secret_name = ${row.secret_name}
          AND last_error IN (${LINK_REFUSED}, ${LINKS_OFF_THERE})
      `;
      yield* sql`DELETE FROM fork_peer_link_refusals WHERE secret_name = ${row.secret_name}`;
    },
    Effect.ignoreCause({ log: true }),
  );

  const recordExpiry: PeerLinks["Service"]["recordExpiry"] = (environmentId, expiresAt) =>
    sql`
      UPDATE peer_environment_links SET expires_at = ${DateTime.formatIso(expiresAt)}
      WHERE environment_id = ${environmentId} AND expires_at < ${DateTime.formatIso(expiresAt)}
    `.pipe(Effect.asVoid, Effect.ignoreCause({ log: true }));

  const tokenOf = (row: PeerLinkRow) =>
    secrets.get(row.secret_name).pipe(
      Effect.map(Option.map((token) => new TextDecoder().decode(token))),
      Effect.orElseSucceed(() => Option.none<string>()),
    );

  /**
   * Whether the peer at `origin` accepts the link's credential. `/mcp` admits a caller before it
   * looks at the method, and serves no GET, so this opens no session there.
   */
  const askWhetherAccepted = Effect.fn("PeerLinks.askWhetherAccepted")(function* (
    http: HttpClient.HttpClient,
    origin: string,
    token: string,
  ) {
    const response = yield* http.execute(
      HttpClientRequest.get(`${origin}/mcp`).pipe(
        HttpClientRequest.setHeaders({ authorization: `Bearer ${token}` }),
      ),
    );
    const body = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
    if (response.status === 401) return { answer: "refused" } as const;
    // A proxy in front of the peer can forbid the request too, which says nothing about the link.
    if (response.status === 403 && body.includes("linked_environments_off")) {
      return { answer: "off" } as const;
    }
    if (response.status !== 405) return undefined;
    return {
      answer: "accepted",
      // Being used renews the link there, so it ends later here too.
      expiresAt: Option.flatMap(
        Option.fromNullishOr(response.headers[McpInvocationContext.LINK_EXPIRES_AT_HEADER]),
        DateTime.make,
      ),
    } as const;
  });

  /**
   * Asks the peer whether it still accepts the link, at the addresses that prove who answers: with
   * TLS, or where Tailscale says the machine is. The others are only asked for the public
   * description, which can be copied, so they never receive the credential.
   */
  const checkLink = Effect.fn("PeerLinks.checkLink")(function* (
    row: PeerLinkRow,
    link: PeerLink,
    tailnet: Effect.Effect<ReadonlyArray<TailnetPeer>>,
  ) {
    type Peer = Option.Option.Value<Effect.Success<ReturnType<typeof answersAs>>>;
    type Settled = NonNullable<Effect.Success<ReturnType<typeof askWhetherAccepted>>>;
    const token = yield* tokenOf(row);
    const answered = yield* Deferred.make<Peer>();
    const verified = yield* Deferred.make<Peer>();
    const settled = yield* Deferred.make<Settled>();

    const verify = Effect.fnUntraced(function* (url: string) {
      const proven = yield* provenClient(url, tailnet);
      if (Option.isNone(proven)) return;
      const http = proven.value;
      const peer = yield* answersAs(url, link.environmentId, {
        retryDelay: LIST_PROBE_RETRY_DELAY,
        http,
      });
      if (Option.isNone(peer)) return;
      yield* Deferred.succeed(verified, peer.value);
      if (Option.isNone(token)) return;
      const ask = askWhetherAccepted(http, url, token.value).pipe(
        Effect.orElseSucceed(() => undefined),
      );
      const first = yield* ask;
      // A peer that cannot read its sessions for a moment refuses too, so a refusal is asked twice.
      const outcome = first?.answer === "refused" ? yield* Effect.delay(ask, refusalPause) : first;
      if (outcome !== undefined) yield* Deferred.succeed(settled, outcome);
    }, Effect.scoped);

    const describe = Effect.forEach(
      link.urls.filter((url) => !url.startsWith("https:")),
      (url) =>
        answersAs(url, link.environmentId, { retryDelay: LIST_PROBE_RETRY_DELAY }).pipe(
          Effect.flatMap((peer) =>
            Option.isSome(peer) ? Deferred.succeed(answered, peer.value) : Effect.void,
          ),
        ),
      { concurrency: "unbounded", discard: true },
    );
    yield* Effect.raceFirst(
      Effect.asVoid(Deferred.await(settled)),
      Effect.all(
        [
          Effect.forEach(link.urls.filter(isProvable), (url) => verify(url), {
            concurrency: "unbounded",
            discard: true,
          }),
          Effect.raceFirst(describe, Effect.asVoid(Deferred.await(answered))),
        ],
        { concurrency: "unbounded", discard: true },
      ),
    ).pipe(Effect.timeoutOption(LIST_PROBE_TIMEOUT));

    const known = <A>(deferred: Deferred.Deferred<A>) =>
      Deferred.poll(deferred).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.succeedNone,
            onSome: (value) => Effect.asSome(value),
          }),
        ),
      );
    return {
      settled: Option.getOrUndefined(yield* known(settled)),
      verified: Option.getOrUndefined(yield* known(verified)),
      answered: Option.getOrUndefined(yield* known(answered)),
    };
  });

  const statusOf = Effect.fn("PeerLinks.statusOf")(function* (
    row: PeerLinkRow,
    link: PeerLink,
    now: DateTime.Utc,
    tailnet: Effect.Effect<ReadonlyArray<TailnetPeer>>,
  ): Effect.fn.Return<PeerLinkSummary> {
    if (DateTime.isLessThanOrEqualTo(link.expiresAt, now)) return { ...link, status: "expired" };
    // Tailscale on this computer has a limit of its own: a slow one must not use up the peer's.
    const peers = link.urls.some(needsTailscale) ? yield* tailnet : [];
    const { settled, verified, answered } = yield* checkLink(row, link, Effect.succeed(peers));
    const peer = verified ?? answered;
    const named = peer === undefined ? link : yield* withLabel(link, peer.label);
    const secretName = row.secret_name;

    if (settled?.answer === "accepted") {
      const renewed = Option.getOrElse(settled.expiresAt, () => named.expiresAt);
      const expiresAt = DateTime.max(renewed, named.expiresAt);
      if (DateTime.isGreaterThan(renewed, named.expiresAt)) {
        yield* recordExpiry(link.environmentId, renewed);
      }
      // Why a call failed for another reason stays, until a call succeeds.
      const aboutLink = link.lastError === LINK_REFUSED || link.lastError === LINKS_OFF_THERE;
      if (aboutLink || row.refused_at !== null) yield* recordAccepted(row);
      return {
        ...named,
        expiresAt,
        lastError: aboutLink ? null : named.lastError,
        status: "reachable",
        check: "accepted",
      };
    }
    if (settled?.answer === "refused" || row.refused_at !== null) {
      if (settled?.answer === "refused" && row.refused_at === null) {
        yield* recordOutcome(link.environmentId, {
          error: LINK_REFUSED,
          refused: true,
          secretName,
        });
      }
      return { ...named, lastError: LINK_REFUSED, status: "unreachable", check: "refused" };
    }
    if (peer === undefined) return { ...named, status: "unreachable" };
    if (settled?.answer === "off") {
      return { ...named, lastError: LINKS_OFF_THERE, status: "reachable" };
    }
    const check: PeerLinkCheck = verified === undefined ? "unverified" : "unchecked";
    return { ...named, status: "reachable", check };
  });

  const list: PeerLinks["Service"]["list"] = Effect.gen(function* () {
    const rows = yield* readRows;
    const links = yield* Effect.forEach(rows, (row) =>
      toLink(row).pipe(Effect.map((link) => ({ row, link }))),
    );
    const now = yield* DateTime.now;
    if (disabled !== undefined) {
      return links.map(({ link }) => ({
        ...link,
        status: DateTime.isLessThanOrEqualTo(link.expiresAt, now) ? "expired" : "unreachable",
        lastError: disabled,
      }));
    }
    // Read once for the whole list, and only where an address needs it. It goes on by itself, so
    // that a link given up on does not end it for the others.
    const asksTailscale = links.some(({ link }) => link.urls.some(needsTailscale));
    const reading = asksTailscale ? yield* Effect.forkIn(tailnetPeers, scope) : undefined;
    const tailnet = reading === undefined ? Effect.succeed([]) : Fiber.join(reading);
    return yield* Effect.forEach(links, ({ row, link }) => statusOf(row, link, now, tailnet), {
      concurrency: "unbounded",
    });
  });

  const names: PeerLinks["Service"]["names"] = Effect.gen(function* () {
    const links = yield* Effect.forEach(yield* readRows, toLink);
    const now = yield* DateTime.now;
    return links.flatMap((link) =>
      DateTime.isGreaterThan(link.expiresAt, now)
        ? [{ environmentId: link.environmentId, label: link.label }]
        : [],
    );
  });

  const get: PeerLinks["Service"]["get"] = (environmentId) =>
    readRow(environmentId).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeedNone,
          onSome: (row) => Effect.asSome(toLink(row)),
        }),
      ),
    );

  /** Best effort: a peer that is gone or too old to revoke lets its session expire instead. */
  const revokeAtPeer = Effect.fn("PeerLinks.revokeAtPeer")(
    function* (environmentId: EnvironmentId, urlsJson: string, token: string) {
      const urls = yield* decodeUrls(urlsJson);
      // A race over no addresses never settles.
      if (urls.length === 0) return false;
      yield* Effect.raceAll(
        urls.map((url) =>
          // An address can change hands after linking; only the linked peer may see the token.
          answersAs(url, environmentId, { timeout: REVOKE_TIMEOUT }).pipe(
            Effect.flatMap(Effect.fromOption),
            Effect.andThen(clientFor(url)),
            Effect.flatMap((client) =>
              client.mcpOAuth
                .revoke({ payload: { token: Redacted.make(token) } })
                .pipe(Effect.timeout(REVOKE_TIMEOUT)),
            ),
          ),
        ),
      );
      return true;
    },
    Effect.catchCause((cause) =>
      Effect.logDebug("The unlinked peer did not revoke the link's session", { cause }).pipe(
        Effect.as(false),
      ),
    ),
  );

  const unlink: PeerLinks["Service"]["unlink"] = Effect.fn("PeerLinks.unlink")(
    function* (environmentId) {
      const deleted = yield* sql<{ secret_name: string; urls_json: string }>`
        DELETE FROM peer_environment_links WHERE environment_id = ${environmentId}
        RETURNING secret_name, urls_json
      `.pipe(Effect.catch(failStorage));
      let endedThere = false;
      for (const row of deleted) {
        // Unreadable only skips the revocation; the secret is still removed below.
        const token = yield* secrets
          .get(row.secret_name)
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Could not read the unlinked peer's token", { cause }).pipe(
                Effect.as(Option.none()),
              ),
            ),
          );
        yield* secrets.remove(row.secret_name).pipe(Effect.catch(failStorage));
        if (Option.isSome(token)) {
          endedThere = yield* revokeAtPeer(
            environmentId,
            row.urls_json,
            new TextDecoder().decode(token.value),
          );
        }
      }
      return { removed: deleted.length > 0, endedThere };
    },
  );

  const resolve: PeerLinks["Service"]["resolve"] = Effect.fn("PeerLinks.resolve")(
    function* (environmentId, call) {
      yield* Effect.annotateCurrentSpan({ call });
      if (disabled !== undefined) {
        return yield* new PeerLinkError({ reason: "disabled", message: disabled });
      }
      const notLinked = new PeerLinkError({
        reason: "unknown_link",
        message: `This environment is not linked to ${environmentId}. t3_environment_links lists the linked ones.`,
      });
      let row = yield* readRow(environmentId);
      if (Option.isNone(row)) return yield* notLinked;
      let link = yield* toLink(row.value);
      let stored: Option.Option<Uint8Array> = Option.none();
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (DateTime.isLessThanOrEqualTo(link.expiresAt, yield* DateTime.now)) {
          return yield* new PeerLinkError({
            reason: "expired",
            message: `The link to ${link.label} expired. Link it again with a new pairing code from ${link.label}.`,
          });
        }
        stored = yield* secrets.get(row.value.secret_name).pipe(Effect.catch(failStorage));
        if (Option.isSome(stored)) break;
        const latest = yield* readRow(environmentId);
        // An unlink between the two reads removes the row before its secret.
        if (Option.isNone(latest)) return yield* notLinked;
        // A concurrent link renewal rotates the secret_name and removes the previous secret.
        if (latest.value.secret_name !== row.value.secret_name) {
          row = latest;
          link = yield* toLink(row.value);
          continue;
        }
        return yield* new PeerLinkError({
          reason: "unknown_link",
          message: `The link to ${link.label} lost its credential. Link it again.`,
        });
      }
      if (Option.isNone(stored)) {
        return yield* new PeerLinkError({
          reason: "unknown_link",
          message: `The link to ${link.label} lost its credential. Link it again.`,
        });
      }
      // The token goes only to an address that still answers as this peer,
      // so one that now answers as another machine never receives it. The
      // addresses race, so a silent one never delays one that answers.
      const answered =
        link.urls.length === 0
          ? Option.none()
          : yield* Effect.raceAll(
              link.urls.map((url) =>
                answersAs(url, environmentId).pipe(
                  Effect.flatMap(Effect.fromOption),
                  Effect.map((peer) => ({ url, peer })),
                ),
              ),
            ).pipe(Effect.option);
      if (Option.isNone(answered)) {
        return yield* LinkedPeerSilent.at(link);
      }
      const { url, peer } = answered.value;
      // A link made before the peer had to fence linked work, or a peer moved
      // back to such a version, would carry work past those limits.
      if (!linkLimitsHold(peer)) {
        return yield* new PeerLinkError({
          reason: "incompatible",
          message: `${link.label} runs a T3 Code version that cannot keep a linked agent's limits. Update it, then link again.`,
        });
      }
      return {
        link: yield* withLabel(link, peer.label),
        url,
        token: new TextDecoder().decode(stored.value),
        secretName: row.value.secret_name,
        capabilities: peer.capabilities,
      };
    },
  );

  const isRefused: PeerLinks["Service"]["isRefused"] = (environmentId) =>
    readRow(environmentId).pipe(
      Effect.map((row) => Option.isSome(row) && row.value.refused_at !== null),
    );

  const secretName: PeerLinks["Service"]["secretName"] = Effect.fn("PeerLinks.secretName")(
    function* (environmentId) {
      return Option.map(yield* readRow(environmentId), (row) => row.secret_name);
    },
  );

  return PeerLinks.of({
    disabled,
    link,
    linkUnlessLinked,
    list,
    names,
    get,
    unlink,
    resolve,
    secretName,
    isRefused,
    recordOutcome,
    recordExpiry,
  });
});

export const layer = Layer.effect(PeerLinks, make);
