import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  executeEnvironmentHttpRequest,
  makeEnvironmentHttpApiGroupClient,
  makeEnvironmentHttpApiUrlBuilder,
} from "./http.ts";
import {
  browserRequestBlock,
  nativeRequestBlock,
  RequestBlockProbe,
  requestBlockTarget,
} from "./requestBlock.ts";

const recordingClient = (requested: Array<string>) =>
  HttpClient.make((request, url) => {
    requested.push(url.toString());
    return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 503 })));
  });

const metadataClient = (httpClient: HttpClient.HttpClient, httpBaseUrl: string) =>
  makeEnvironmentHttpApiGroupClient(httpBaseUrl, "metadata").pipe(
    Effect.provideService(HttpClient.HttpClient, httpClient),
  );

describe("environment HTTP API clients", () => {
  it.effect("are reused per HTTP client and origin, and send through their own", () =>
    Effect.gen(function* () {
      const toFirst: Array<string> = [];
      const toSecond: Array<string> = [];
      const first = recordingClient(toFirst);
      const second = recordingClient(toSecond);

      const client = yield* metadataClient(first, "https://a.test/some/path");
      expect(yield* metadataClient(first, "https://a.test/")).toBe(client);

      yield* Effect.ignore((yield* metadataClient(first, "https://b.test/")).descriptor());
      yield* Effect.ignore((yield* metadataClient(second, "https://a.test/")).descriptor());
      expect(toFirst).toEqual(["https://b.test/.well-known/t3/environment"]);
      expect(toSecond).toEqual(["https://a.test/.well-known/t3/environment"]);

      expect(makeEnvironmentHttpApiUrlBuilder("https://a.test/x")).toBe(
        makeEnvironmentHttpApiUrlBuilder("https://a.test/"),
      );
      expect(makeEnvironmentHttpApiUrlBuilder("https://b.test/").metadata.descriptor()).toBe(
        "https://b.test/.well-known/t3/environment",
      );
    }),
  );
});

describe("a request that got no answer", () => {
  it.effect("asks the platform only where this device can stop a request", () =>
    Effect.gen(function* () {
      const asked: Array<string> = [];
      const blockOf = (origin: string) =>
        executeEnvironmentHttpRequest(`${origin}/api`, 1_000, Effect.fail("unreachable")).pipe(
          Effect.flip,
          Effect.map((error) => ("block" in error ? error.block : undefined)),
          Effect.provideService(RequestBlockProbe, {
            read: ({ address, secure }) =>
              Effect.sync(() => {
                asked.push(address);
                return secure ? "certificate_untrusted" : "local_network_macos";
              }),
          }),
        );
      const lan = "http://192.168.1.20:3773";
      expect(yield* blockOf(lan)).toEqual({ cause: "local_network_macos", address: lan });
      const secure = "https://desk.example.test";
      expect(yield* blockOf(secure)).toEqual({ cause: "certificate_untrusted", address: secure });
      // This device itself is never the cause, and the permission does not cover a VPN.
      for (const origin of [
        "http://127.0.0.1:3773",
        "https://localhost:3773",
        "https://desk.localhost:3773",
        "http://100.101.102.3:3773",
      ]) {
        expect(yield* blockOf(origin)).toBeUndefined();
      }
      expect(asked).toEqual([lan, secure]);
    }),
  );

  it.effect("asks within the time the request was given, so another route is not held up", () =>
    Effect.gen(function* () {
      const failsAfter = (delayMs: number) =>
        executeEnvironmentHttpRequest(
          "https://desk.example.test/api",
          1_000,
          Effect.fail("unreachable").pipe(Effect.delay(delayMs)),
        ).pipe(
          Effect.flip,
          Effect.provideService(RequestBlockProbe, { read: () => Effect.never }),
          Effect.forkChild({ startImmediately: true }),
        );
      const fiber = yield* failsAfter(900);
      yield* TestClock.adjust(1_000);
      expect(fiber.pollUnsafe()).toBeDefined();
      expect((yield* Fiber.join(fiber))._tag).toBe("RemoteEnvironmentAuthFetchError");
    }),
  );

  it.effect("keeps its own failure when the platform cannot be asked", () =>
    Effect.gen(function* () {
      const error = yield* executeEnvironmentHttpRequest(
        "https://desk.example.test/api",
        1_000,
        Effect.fail("unreachable"),
      ).pipe(
        Effect.flip,
        Effect.provideService(RequestBlockProbe, { read: () => Effect.die("no native module") }),
      );
      expect(error._tag).toBe("RemoteEnvironmentAuthFetchError");
      expect(error).not.toHaveProperty("block");
    }),
  );

  it("is never certain about a certificate in a browser", () => {
    const guess = (origin: string, browser: Partial<Parameters<typeof browserRequestBlock>[1]>) =>
      browserRequestBlock(requestBlockTarget(origin)!, {
        localNetworkDenied: false,
        needsSystemPermission: false,
        pageOrigin: "http://192.168.1.30:3773",
        ...browser,
      });
    expect(guess("https://192.168.1.20:3773", {})).toBe("certificate_possible");
    expect(guess("https://192.168.1.20:3773", { localNetworkDenied: true })).toBe(
      "local_network_browser",
    );
    expect(guess("http://192.168.1.20:3773", { needsSystemPermission: true })).toBe(
      "local_network_browser",
    );
    expect(guess("http://192.168.1.20:3773", {})).toBeNull();
    // A page that came over HTTPS may not ask plain HTTP at all.
    expect(
      guess("http://192.168.1.20:3773", {
        needsSystemPermission: true,
        pageOrigin: "https://app.example.test",
      }),
    ).toBeNull();
  });

  it("blames nothing for the address that served the page", () => {
    for (const pageOrigin of ["http://192.168.1.20:3773", "https://desk.example.test"]) {
      expect(
        browserRequestBlock(requestBlockTarget(`${pageOrigin}/api`)!, {
          localNetworkDenied: true,
          needsSystemPermission: true,
          pageOrigin,
        }),
      ).toBeNull();
    }
  });

  it("reads what a mobile app's system answered", () => {
    expect(nativeRequestBlock("certificate")).toBe("certificate_untrusted");
    expect(nativeRequestBlock("local-network")).toBe("local_network_ios");
    // Expo answers null and Nitro undefined, and a newer app may name more.
    for (const other of [null, undefined, "other"]) expect(nativeRequestBlock(other)).toBeNull();
  });
});
