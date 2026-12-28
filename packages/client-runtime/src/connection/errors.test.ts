import { EnvironmentScopeRequiredError } from "@t3tools/contracts/environmentConnectHttp";
import {
  EnvironmentAuthInvalidError,
  EnvironmentConnectApprovalPendingError,
  EnvironmentInternalError,
  EnvironmentOperationForbiddenError,
  EnvironmentRequestInvalidError,
  EnvironmentResourceNotFoundError,
} from "@t3tools/contracts/environmentHttp";
import {
  RelayEnvironmentConnectNotAuthorizedError,
  RelayEnvironmentEndpointUnavailableError,
} from "@t3tools/contracts/relay";
import { ServerSettingsError } from "@t3tools/contracts/settings";
import { describe, expect, it } from "@effect/vitest";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import {
  isHostCredentialRefusal,
  isHostReply,
  mapManagedRelayError,
  mapRemoteDpopEnvironmentError,
  mapRemoteEnvironmentError,
} from "./errors.ts";
import { ManagedRelayRequestFailedError } from "../relay/managedRelay.ts";
import type { RemoteEnvironmentAuthError } from "../authorization/remote.ts";
import {
  RemoteEnvironmentAuthFetchError,
  RemoteEnvironmentAuthInvalidJsonError,
  RemoteEnvironmentAuthTimeoutError,
  RemoteEnvironmentAuthUndeclaredStatusError,
} from "../rpc/http.ts";
import { mapSessionRpcError } from "../rpc/session.ts";

describe("mapManagedRelayError", () => {
  it("retries a tunnel that is still being set up, and blocks other refusals", () => {
    const mapConnectRefusal = (reason: RelayEnvironmentConnectNotAuthorizedError["reason"]) => {
      const relayError = new RelayEnvironmentConnectNotAuthorizedError({
        code: "environment_connect_not_authorized",
        reason,
        traceId: "trace-connect-refused",
      });
      return mapManagedRelayError(
        new ManagedRelayRequestFailedError({
          action: "connect relay environment",
          cause: relayError,
          relayError,
        }),
      );
    };

    expect(mapConnectRefusal("managed_endpoint_allocation_not_ready")).toMatchObject({
      _tag: "ConnectionTransientError",
      reason: "endpoint-unavailable",
      detail: "The environment's T3 Connect tunnel is still being set up.",
      traceId: "trace-connect-refused",
    });
    expect(mapConnectRefusal("endpoint_provider_not_managed")).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "permission",
      detail: expect.stringContaining("turn T3 Connect on"),
    });
    expect(mapConnectRefusal(undefined)).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "permission",
    });
  });
});

describe("mapRemoteEnvironmentError / mapRemoteDpopEnvironmentError", () => {
  it("maps expired and revoked sessions without adding a clock-skew hint", () => {
    const expired = new EnvironmentAuthInvalidError({
      code: "auth_invalid",
      reason: "invalid_credential",
      credentialFailureReason: "session_expired",
      traceId: "trace-expired",
    });
    const mappedDirect = mapRemoteEnvironmentError(expired, "direct");
    expect(mappedDirect).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      failureCause: "session_expired",
      detail: "The environment session has expired.",
      hop: "server",
      via: "direct",
    });
    expect(isHostCredentialRefusal(mappedDirect)).toBe(true);

    const mappedDpop = mapRemoteDpopEnvironmentError(expired, "direct");
    expect(mappedDpop).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      failureCause: "session_expired",
      detail: "The environment session has expired.",
    });
    expect(mappedDpop.detail).not.toContain("clock skew");

    const revoked = mapRemoteDpopEnvironmentError(
      new EnvironmentAuthInvalidError({
        code: "auth_invalid",
        reason: "invalid_credential",
        credentialFailureReason: "session_revoked",
        traceId: "trace-revoked",
      }),
      "direct",
    );
    expect(revoked).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      failureCause: "session_revoked",
      detail: "The environment session was revoked.",
    });
    expect(isHostCredentialRefusal(revoked)).toBe(true);
  });

  it("maps missing credentials and non-clock DPoP proof failures to distinct causes", () => {
    expect(
      mapRemoteEnvironmentError(
        new EnvironmentAuthInvalidError({
          code: "auth_invalid",
          reason: "missing_credential",
          traceId: "trace-missing",
        }),
        "direct",
      ),
    ).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      failureCause: "missing_credential",
      detail: "The environment did not receive credentials for this request.",
    });

    expect(
      mapRemoteDpopEnvironmentError(
        new EnvironmentAuthInvalidError({
          code: "auth_invalid",
          reason: "invalid_credential",
          dpopFailureReason: "request_mismatch",
          traceId: "trace-dpop",
        }),
        "direct",
      ),
    ).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      failureCause: "dpop_proof_rejected",
    });
  });
});

describe("a request that never arrives", () => {
  it("says so plainly, without the client library's error", () => {
    const url = "http://192.168.1.10:3773/api/auth/websocket-ticket";
    const cause = new HttpClientError.HttpClientError({
      reason: new HttpClientError.TransportError({
        request: HttpClientRequest.post(url),
        cause: new TypeError("Failed to fetch"),
      }),
    });
    const failure = mapRemoteEnvironmentError(
      new RemoteEnvironmentAuthFetchError({
        message: `Failed to fetch remote environment endpoint ${url} (${String(cause)}).`,
        cause,
      }),
    );
    expect(failure).toMatchObject({
      reason: "network",
      detail: "The request did not reach the machine.",
    });
  });
});

describe("isHostReply", () => {
  const traceId = "trace-reply";
  const requestUrl = "http://192.168.1.10:3773/.well-known/t3/environment";
  const errors: {
    readonly [Tag in RemoteEnvironmentAuthError["_tag"]]: readonly [
      Extract<RemoteEnvironmentAuthError, { readonly _tag: Tag }>,
      fromHost: boolean,
    ];
  } = {
    EnvironmentAuthInvalidError: [
      new EnvironmentAuthInvalidError({
        code: "auth_invalid",
        reason: "invalid_credential",
        traceId,
      }),
      true,
    ],
    EnvironmentScopeRequiredError: [
      new EnvironmentScopeRequiredError({
        code: "insufficient_scope",
        requiredScope: "orchestration:read",
        traceId,
      }),
      true,
    ],
    EnvironmentOperationForbiddenError: [
      new EnvironmentOperationForbiddenError({
        code: "operation_forbidden",
        reason: "current_session_revoke_not_allowed",
        traceId,
      }),
      true,
    ],
    EnvironmentRequestInvalidError: [
      new EnvironmentRequestInvalidError({
        code: "invalid_request",
        reason: "invalid_scope",
        traceId,
      }),
      true,
    ],
    EnvironmentResourceNotFoundError: [
      new EnvironmentResourceNotFoundError({
        code: "not_found",
        reason: "thread_not_found",
        traceId,
      }),
      true,
    ],
    EnvironmentConnectApprovalPendingError: [
      new EnvironmentConnectApprovalPendingError({ code: "connect_approval_pending", traceId }),
      true,
    ],
    EnvironmentInternalError: [
      new EnvironmentInternalError({ code: "internal_error", reason: "internal_error", traceId }),
      true,
    ],
    RemoteEnvironmentAuthFetchError: [
      new RemoteEnvironmentAuthFetchError({ message: "refused", cause: new Error("refused") }),
      false,
    ],
    RemoteEnvironmentAuthTimeoutError: [
      new RemoteEnvironmentAuthTimeoutError({ requestUrl, timeoutMs: 5_000 }),
      false,
    ],
    RemoteEnvironmentAuthInvalidJsonError: [
      new RemoteEnvironmentAuthInvalidJsonError({ message: "a login page", cause: null }),
      false,
    ],
    RemoteEnvironmentAuthUndeclaredStatusError: [
      new RemoteEnvironmentAuthUndeclaredStatusError({ requestUrl, status: 502 }),
      false,
    ],
  };

  it.each(Object.values(errors))("tells %s from a failure on the way", (error, fromHost) => {
    const mapped = mapRemoteEnvironmentError(error, "direct");
    // All of them stop at the server, so the hop does not tell them apart.
    expect(mapped.hop).toBe("server");
    expect(isHostReply(mapped)).toBe(fromHost);
  });

  it.each([
    // The tunnel answered and T3 Code behind it did not, though the relay adds a trace ID of its own.
    ["origin_unreachable", false],
    // Any web server behind the tunnel can send one, such as a plain 404.
    ["invalid_response", false],
    ["tunnel_down", false],
  ] as const)("reads the relay's %s", (endpointFailure, fromHost) => {
    const relayError = new RelayEnvironmentEndpointUnavailableError({
      code: "environment_endpoint_unavailable",
      reason: "endpoint_request_failed",
      endpointFailure,
      traceId,
    });
    const mapped = mapManagedRelayError(
      new ManagedRelayRequestFailedError({
        action: "connect relay environment",
        cause: relayError,
        relayError,
      }),
    );
    expect(isHostReply(mapped)).toBe(fromHost);
  });

  it("counts a settings error that the host sends over its socket", () => {
    const mapped = mapSessionRpcError(
      new ServerSettingsError({
        settingsPath: "settings.json",
        operation: "read-file",
        cause: null,
      }),
      "direct",
      () => {
        throw new Error("The socket did not fail.");
      },
    );
    expect(isHostReply(mapped)).toBe(true);
  });
});
