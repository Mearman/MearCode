import * as NodeServices from "@effect/platform-node/NodeServices";
import { it as effectIt } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as UrlParams from "effect/http/UrlParams";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { describe, expect, it } from "vite-plus/test";

import * as ClaudeProgramBadges from "./claudeProgramBadges.ts";

const makeKeychainSpawner = (stdout: string, exitCode = 0, seenArgs?: Array<Array<string>>) =>
  ChildProcessSpawner.make((command) => {
    if (!ChildProcess.isStandardCommand(command) || command.command !== "security") {
      return Effect.die("unexpected command");
    }
    seenArgs?.push(command.args.map(String));
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
        exitStatus: Effect.succeed({
          _tag: "Exited",
          code: ChildProcessSpawner.ExitCode(exitCode),
        }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.encodeText(Stream.make(stdout)),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });

const writeCredentials = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const configDir = yield* fs.makeTempDirectoryScoped();
  yield* fs.writeFileString(
    path.join(configDir, ".credentials.json"),
    '{"claudeAiOauth":{"accessToken":"file-oauth-token"}}',
  );
  return configDir;
});

const respondJson = (
  body: unknown,
  status = 200,
  inspect?: (request: HttpClientRequest.HttpClientRequest) => void,
) =>
  HttpClient.make((request) => {
    inspect?.(request);
    return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(body, { status })));
  });

describe("toClaudeProgramBadge", () => {
  it("shortens CVP labels and leaves unrelated programme badges verbatim", () => {
    expect(ClaudeProgramBadges.toClaudeProgramBadge("  CVP: Defense Access  ")).toEqual({
      label: "CVP: Defense Access",
      shortLabel: "CVP",
    });
    expect(ClaudeProgramBadges.toClaudeProgramBadge("Cyber Verification Program")).toEqual({
      label: "Cyber Verification Program",
      shortLabel: "CVP",
    });
    expect(ClaudeProgramBadges.toClaudeProgramBadge("Enterprise Preview")).toEqual({
      label: "Enterprise Preview",
    });
    expect(ClaudeProgramBadges.toClaudeProgramBadge("   ")).toBeUndefined();
  });
});

effectIt.layer(NodeServices.layer)("readClaudeProgramBadges", (it) => {
  it.effect("reads direct OAuth credentials from .credentials.json on Linux", () =>
    Effect.gen(function* () {
      const configDir = yield* writeCredentials;
      const client = respondJson(
        {
          program_badge_models: [
            {
              id: "Claude-Sonnet-5-6",
              program_badge: { message: "CVP: Defense Access", variant: "neutral" },
            },
            { id: "claude-haiku-4-5-20251001", program_badge: null },
          ],
        },
        200,
        (request) => {
          expect(request.url).toBe("https://api.anthropic.com/api/claude_cli/bootstrap");
          expect(UrlParams.toString(request.urlParams)).toBe("entrypoint=cli&program_badges=1");
          expect(request.headers.authorization).toBe("Bearer file-oauth-token");
          expect(request.headers["anthropic-beta"]).toBe("oauth-2025-04-20");
          expect(request.headers["user-agent"]).toBe("claude-cli/2.1.358 (external, cli)");
        },
      );

      const badges = yield* ClaudeProgramBadges.readClaudeProgramBadges({
        configDir,
        isCustomConfigDir: false,
        version: "2.1.358",
        endpointBaseUrl: undefined,
        isCustomEndpoint: false,
        authToken: undefined,
        apiKey: undefined,
        oauthToken: undefined,
        allowSavedOAuthRead: true,
      }).pipe(
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HttpClient.HttpClient, client),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, makeKeychainSpawner("", 1)),
      );

      expect(badges?.get("claude-sonnet-5-6")).toEqual({
        label: "CVP: Defense Access",
        shortLabel: "CVP",
      });
      expect(badges?.has("claude-haiku-4-5-20251001")).toBe(false);
    }),
  );

  it.effect("reads macOS Keychain credentials using the default and hashed service names", () =>
    Effect.gen(function* () {
      const seenArgs: Array<Array<string>> = [];
      let seenAuth: string | undefined;
      const client = respondJson({ program_badge_models: [] }, 200, (request) => {
        seenAuth = request.headers.authorization;
      });
      const spawner = makeKeychainSpawner(
        '{"claudeAiOauth":{"accessToken":"keychain-token"}}',
        0,
        seenArgs,
      );

      yield* ClaudeProgramBadges.readClaudeProgramBadges({
        configDir: "/Users/example/.claude",
        isCustomConfigDir: false,
        version: null,
        endpointBaseUrl: undefined,
        isCustomEndpoint: false,
        authToken: undefined,
        apiKey: undefined,
        oauthToken: undefined,
        allowSavedOAuthRead: true,
      }).pipe(
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(HttpClient.HttpClient, client),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );

      const customService = yield* ClaudeProgramBadges.claudeKeychainServiceName(
        "/Users/example/.claude-work",
        true,
      );
      yield* ClaudeProgramBadges.readClaudeProgramBadges({
        configDir: "/Users/example/.claude-work",
        isCustomConfigDir: true,
        version: "2.1.358",
        endpointBaseUrl: undefined,
        isCustomEndpoint: false,
        authToken: undefined,
        apiKey: undefined,
        oauthToken: undefined,
        allowSavedOAuthRead: true,
      }).pipe(
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(HttpClient.HttpClient, client),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );

      expect(seenAuth).toBe("Bearer keychain-token");
      expect(seenArgs[0]).toEqual(["find-generic-password", "-s", "Claude Code-credentials", "-w"]);
      expect(customService).toMatch(/^Claude Code-credentials-[0-9a-f]{8}$/);
      expect(seenArgs[1]).toEqual(["find-generic-password", "-s", customService, "-w"]);
    }),
  );

  it.effect("skips saved OAuth reads when disallowed but still uses explicit oauthToken", () =>
    Effect.gen(function* () {
      const configDir = yield* writeCredentials;
      let calls = 0;
      const client = respondJson({ program_badge_models: [] }, 200, (request) => {
        calls += 1;
        expect(request.headers.authorization).toBe("Bearer env-oauth-token");
      });

      const withoutToken = yield* ClaudeProgramBadges.readClaudeProgramBadges({
        configDir,
        isCustomConfigDir: false,
        version: "2.1.358",
        endpointBaseUrl: undefined,
        isCustomEndpoint: false,
        authToken: undefined,
        apiKey: undefined,
        oauthToken: undefined,
        allowSavedOAuthRead: false,
      }).pipe(
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HttpClient.HttpClient, client),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, makeKeychainSpawner("", 1)),
      );
      expect(withoutToken).toBeUndefined();
      expect(calls).toBe(0);

      const withToken = yield* ClaudeProgramBadges.readClaudeProgramBadges({
        configDir,
        isCustomConfigDir: false,
        version: "2.1.358",
        endpointBaseUrl: undefined,
        isCustomEndpoint: false,
        authToken: undefined,
        apiKey: undefined,
        oauthToken: "env-oauth-token",
        allowSavedOAuthRead: false,
      }).pipe(
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HttpClient.HttpClient, client),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, makeKeychainSpawner("", 1)),
      );
      expect(withToken?.size).toBe(0);
      expect(calls).toBe(1);
    }),
  );

  it.effect("queries custom gateways with auth token or API key and fails open on errors", () =>
    Effect.gen(function* () {
      const seenHeaders: Array<Record<string, string | undefined>> = [];
      const okClient = respondJson(
        {
          program_badge_models: [
            { id: "claude-opus-5-6", program_badge: { message: "CVP: Defense Access" } },
          ],
        },
        200,
        (request) => {
          expect(request.url).toBe("http://127.0.0.1:8317/api/claude_cli/bootstrap");
          expect(UrlParams.toString(request.urlParams)).toBe("entrypoint=cli&program_badges=1");
          seenHeaders.push({
            authorization: request.headers.authorization,
            apiKey: request.headers["x-api-key"],
          });
        },
      );

      const bearerBadges = yield* ClaudeProgramBadges.readClaudeProgramBadges({
        configDir: "/unused",
        isCustomConfigDir: false,
        version: "2.1.358",
        endpointBaseUrl: "http://127.0.0.1:8317/",
        isCustomEndpoint: true,
        authToken: "gateway-token",
        apiKey: "ignored-key",
        oauthToken: undefined,
        allowSavedOAuthRead: false,
      }).pipe(
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HttpClient.HttpClient, okClient),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, makeKeychainSpawner("", 1)),
      );
      expect(bearerBadges?.get("claude-opus-5-6")?.shortLabel).toBe("CVP");

      yield* ClaudeProgramBadges.readClaudeProgramBadges({
        configDir: "/unused",
        isCustomConfigDir: false,
        version: "2.1.358",
        endpointBaseUrl: "http://127.0.0.1:8317",
        isCustomEndpoint: true,
        authToken: undefined,
        apiKey: "gateway-key",
        oauthToken: undefined,
        allowSavedOAuthRead: false,
      }).pipe(
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HttpClient.HttpClient, okClient),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, makeKeychainSpawner("", 1)),
      );

      expect(seenHeaders).toEqual([
        { authorization: "Bearer gateway-token", apiKey: undefined },
        { authorization: undefined, apiKey: "gateway-key" },
      ]);

      const errorResult = yield* ClaudeProgramBadges.readClaudeProgramBadges({
        configDir: "/unused",
        isCustomConfigDir: false,
        version: "2.1.358",
        endpointBaseUrl: "http://127.0.0.1:8317",
        isCustomEndpoint: true,
        authToken: undefined,
        apiKey: undefined,
        oauthToken: undefined,
        allowSavedOAuthRead: false,
      }).pipe(
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HttpClient.HttpClient, respondJson({ error: "nope" }, 404)),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, makeKeychainSpawner("", 1)),
      );
      expect(errorResult).toBeUndefined();

      const missingFieldResult = yield* ClaudeProgramBadges.readClaudeProgramBadges({
        configDir: "/unused",
        isCustomConfigDir: false,
        version: "2.1.358",
        endpointBaseUrl: "http://127.0.0.1:8317",
        isCustomEndpoint: true,
        authToken: undefined,
        apiKey: undefined,
        oauthToken: undefined,
        allowSavedOAuthRead: false,
      }).pipe(
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HttpClient.HttpClient, respondJson({ ok: true }, 200)),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, makeKeychainSpawner("", 1)),
      );
      expect(missingFieldResult).toBeUndefined();
    }),
  );
});
