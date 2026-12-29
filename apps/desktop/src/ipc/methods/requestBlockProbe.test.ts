import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { probeRequestBlock } from "./requestBlockProbe.ts";

const LAN = "https://192.168.1.20:3773";

const probe = Effect.fn("probe")(function* (
  error: string | null,
  input: { readonly afterMs?: number; readonly platform?: string; readonly local?: boolean } = {},
) {
  let settle = () => {};
  const fiber = yield* Effect.forkChild(
    probeRequestBlock(
      { address: LAN, localNetwork: input.local ?? true },
      input.platform ?? "darwin",
      () =>
        new Promise((resolve, reject) => {
          settle = () => (error === null ? resolve({}) : reject(new Error(`net::${error}`)));
        }),
    ),
    { startImmediately: true },
  );
  yield* TestClock.adjust(input.afterMs ?? 0);
  settle();
  return yield* Fiber.join(fiber);
});

it.effect("names a refused certificate, on any system", () =>
  Effect.gen(function* () {
    for (const error of [
      "ERR_CERT_AUTHORITY_INVALID",
      "ERR_CERT_DATE_INVALID",
      "ERR_CERTIFICATE_TRANSPARENCY_REQUIRED",
    ]) {
      expect(yield* probe(error, { platform: "win32" })).toBe("certificate");
    }
    // These say that this computer's own store or verifier changed.
    expect(yield* probe("ERR_CERT_DATABASE_CHANGED")).toBeNull();
    expect(yield* probe("ERR_CERT_VERIFIER_CHANGED")).toBeNull();
  }),
);

it.effect(
  "cannot tell a machine that is off from a refusal once the search for it has failed",
  () =>
    Effect.gen(function* () {
      // The first request waits while macOS looks for the machine. The retries fail at once.
      expect(yield* probe("ERR_ADDRESS_UNREACHABLE", { afterMs: 900 })).toBeNull();
      expect(yield* probe("ERR_ADDRESS_UNREACHABLE")).toBe("local-network");
      expect(yield* probe("ERR_ADDRESS_UNREACHABLE")).toBe("local-network");
    }),
);

it.effect("names nothing for another failure, system or network, or for an answer", () =>
  Effect.gen(function* () {
    expect(yield* probe("ERR_ADDRESS_UNREACHABLE", { platform: "linux" })).toBeNull();
    expect(yield* probe("ERR_ADDRESS_UNREACHABLE", { local: false })).toBeNull();
    expect(yield* probe("ERR_CONNECTION_REFUSED")).toBeNull();
    expect(yield* probe(null)).toBeNull();
  }),
);

it.effect("asks only the address, without a credential or a redirect", () =>
  Effect.gen(function* () {
    const asked: Array<unknown> = [];
    const fetch = (url: string, { method, credentials, redirect }: RequestInit) => {
      asked.push({ url, method, credentials, redirect });
      return Promise.resolve({});
    };
    yield* probeRequestBlock(
      { address: `${LAN}/api?token=x`, localNetwork: true },
      "darwin",
      fetch,
    );
    yield* probeRequestBlock({ address: "file:///etc/hosts", localNetwork: true }, "darwin", fetch);
    expect(asked).toEqual([{ url: LAN, method: "HEAD", credentials: "omit", redirect: "manual" }]);
  }),
);
