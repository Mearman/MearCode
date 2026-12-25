// What the relay signs must be the same bytes before and after a change of crypto library.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- builds a PEM from the RFC 6979 key.
import * as NodeCrypto from "node:crypto";

import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

import { makeApnsJwt } from "./agentActivity/apnsJwt.ts";
import { signLinkToken } from "./t3chat/T3ChatAccounts.ts";

describe("relay signatures", () => {
  // The RFC 6979 A.2.5 P-256 key.
  const privateKey = NodeCrypto.createPrivateKey({
    format: "jwk",
    key: {
      kty: "EC",
      crv: "P-256",
      x: "YP7UuiVanTHJYet0xjVtaMBJuJI7Yfps5mliLmDyn7Y",
      y: "eQP-EAi4vJmkGunpVii8ZPLxsgwtfp9Rd6PClNRGIpk",
      d: "ya-p2EW6dRZrXCFXZ7HWk05Qw9s26JsSe4piKxIPZyE",
    },
  })
    .export({ type: "pkcs8", format: "pem" })
    .toString();

  // The plain RFC 6979 signature of this input has a high `s`, so the literal also pins low-S.
  it.effect("signs the same APNs JWT", () =>
    Effect.gen(function* () {
      const token = yield* makeApnsJwt({
        teamId: "TEAM123",
        keyId: "KEY123",
        privateKey: Redacted.make(privateKey),
        issuedAtUnixSeconds: 1_700_000_000,
      });
      assert.equal(
        token,
        "eyJhbGciOiJFUzI1NiIsImtpZCI6IktFWTEyMyJ9.eyJpc3MiOiJURUFNMTIzIiwiaWF0IjoxNzAwMDAwMDAwfQ.hKwkel15Lbdd0f_zCztOs4ECw0XqnzNldV0pb8eMhZND6N592LOLYiAtYPxSaqwBmXV04lu09lDiZeYWoNtPjg",
      );
    }),
  );

  it("signs the same T3 Chat link token", () => {
    assert.equal(
      signLinkToken("link-secret", { sub: "user_1", email: "a@example.com", exp: 1_700_000_000 }),
      "eyJ2IjoxLCJzdWIiOiJ1c2VyXzEiLCJlbWFpbCI6ImFAZXhhbXBsZS5jb20iLCJleHAiOjE3MDAwMDAwMDB9.0--cv-Y9QTaX1hnBLurixQmujgW8fxL-zwwBgV5iUqM",
    );
  });
});
