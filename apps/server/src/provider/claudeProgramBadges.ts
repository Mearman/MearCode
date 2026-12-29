import type { ServerProviderModelProgramBadge } from "@t3tools/contracts/server";
import { spawnAndCollect } from "@t3tools/provider-core/server/snapshotProbe";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const DEFAULT_ANTHROPIC_API_BASE = "https://api.anthropic.com";
const DEFAULT_CLI_VERSION = "2.1.358";

const CredentialsSchema = Schema.Struct({
  claudeAiOauth: Schema.optional(Schema.Struct({ accessToken: Schema.optional(Schema.String) })),
});
const BootstrapBadgeSchema = Schema.Struct({
  message: Schema.optional(Schema.String),
  variant: Schema.optional(Schema.String),
});
const BootstrapModelSchema = Schema.Struct({
  id: Schema.optional(Schema.String),
  program_badge: Schema.optional(Schema.NullOr(BootstrapBadgeSchema)),
});
const BootstrapResponseSchema = Schema.Struct({
  program_badge_models: Schema.optional(Schema.NullOr(Schema.Array(BootstrapModelSchema))),
});

const decodeCredentialsJson = Schema.decodeUnknownOption(Schema.fromJsonString(CredentialsSchema));

export function toClaudeProgramBadge(message: string): ServerProviderModelProgramBadge | undefined {
  const label = message.trim();
  if (!label) return undefined;
  if (/^cvp(?:\b|:)/i.test(label) || label.toLowerCase().includes("cyber verification")) {
    return { label, shortLabel: "CVP" };
  }
  return { label };
}

export const claudeKeychainServiceName = Effect.fn("claudeKeychainServiceName")(function* (
  configDir: string,
  isCustomConfigDir: boolean,
) {
  if (!isCustomConfigDir) return "Claude Code-credentials";
  const digest = yield* Effect.tryPromise({
    try: () => globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(configDir)),
    catch: (cause) => cause,
  });
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
  return `Claude Code-credentials-${hex.slice(0, 8)}`;
});

const extractOAuthAccessToken = (raw: string): string | undefined => {
  const decoded = decodeCredentialsJson(raw);
  if (Option.isNone(decoded)) return undefined;
  return decoded.value.claudeAiOauth?.accessToken?.trim() || undefined;
};

const readKeychainAccessToken = Effect.fn("claudeProgramBadges.readKeychainAccessToken")(function* (
  configDir: string,
  isCustomConfigDir: boolean,
) {
  const serviceName = yield* claudeKeychainServiceName(configDir, isCustomConfigDir);
  const result = yield* spawnAndCollect(
    "security",
    ChildProcess.make("security", ["find-generic-password", "-s", serviceName, "-w"]),
  ).pipe(Effect.scoped, Effect.timeout("2 seconds"));
  if (result.code !== 0) return undefined;
  return extractOAuthAccessToken(result.stdout);
});

const readSavedOAuthAccessToken = Effect.fn("claudeProgramBadges.readSavedOAuthAccessToken")(
  function* (configDir: string, isCustomConfigDir: boolean) {
    if ((yield* HostProcess.Platform) === "darwin") {
      const keychainToken = yield* readKeychainAccessToken(configDir, isCustomConfigDir).pipe(
        Effect.orElseSucceed(() => undefined),
      );
      if (keychainToken) return keychainToken;
    }
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const raw = yield* fs
      .readFileString(path.join(configDir, ".credentials.json"))
      .pipe(Effect.orElseSucceed(() => ""));
    return raw ? extractOAuthAccessToken(raw) : undefined;
  },
);

export const readClaudeProgramBadges = Effect.fn("readClaudeProgramBadges")(
  function* (input: {
    readonly configDir: string;
    readonly isCustomConfigDir: boolean;
    readonly version: string | null;
    readonly endpointBaseUrl: string | undefined;
    readonly isCustomEndpoint: boolean;
    readonly authToken: string | undefined;
    readonly apiKey: string | undefined;
    readonly oauthToken: string | undefined;
    readonly allowSavedOAuthRead: boolean;
  }): Effect.fn.Return<
    ReadonlyMap<string, ServerProviderModelProgramBadge> | undefined,
    never,
    | HttpClient.HttpClient
    | FileSystem.FileSystem
    | Path.Path
    | ChildProcessSpawner.ChildProcessSpawner
  > {
    const baseUrl = input.endpointBaseUrl?.trim().replace(/\/+$/, "") || DEFAULT_ANTHROPIC_API_BASE;
    const headers: Record<string, string> = {
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "oauth-2025-04-20",
      "user-agent": `claude-cli/${input.version?.trim() || DEFAULT_CLI_VERSION} (external, cli)`,
    };
    if (input.isCustomEndpoint) {
      const authToken = input.authToken?.trim();
      const apiKey = input.apiKey?.trim();
      if (authToken) headers.authorization = `Bearer ${authToken}`;
      else if (apiKey) headers["x-api-key"] = apiKey;
    } else {
      const oauthToken =
        input.oauthToken?.trim() ||
        (input.allowSavedOAuthRead
          ? yield* readSavedOAuthAccessToken(input.configDir, input.isCustomConfigDir)
          : undefined);
      if (!oauthToken) return undefined;
      headers.authorization = `Bearer ${oauthToken}`;
    }

    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.get(`${baseUrl}/api/claude_cli/bootstrap`, {
        urlParams: { entrypoint: "cli", program_badges: "1" },
      }).pipe(HttpClientRequest.setHeaders(headers)),
    );
    const body = yield* HttpClientResponse.schemaBodyJson(BootstrapResponseSchema)(
      yield* HttpClientResponse.filterStatusOk(response),
    );
    if (!body.program_badge_models) return undefined;
    const badges = new Map<string, ServerProviderModelProgramBadge>();
    for (const entry of body.program_badge_models) {
      const id = entry.id?.trim().toLowerCase();
      const message = entry.program_badge?.message;
      if (!id || !message) continue;
      const badge = toClaudeProgramBadge(message);
      if (badge) badges.set(id, badge);
    }
    return badges;
  },
  Effect.timeout("5 seconds"),
  Effect.orElseSucceed(() => undefined),
);
