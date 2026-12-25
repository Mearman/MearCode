// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's Crypto has no KeyObject, generateKeyPairSync, or sign.
import * as NodeCrypto from "node:crypto";

import { assert, describe, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

import {
  computeDpopAccessTokenHash,
  computeDpopJwkThumbprint,
  normalizeDpopHtu,
  type DpopPublicJwk,
  verifyDpopProof,
} from "./dpop.ts";

function signDpopProof(input: {
  readonly method: string;
  readonly url: string;
  readonly iat: number;
  readonly privateKey: NodeCrypto.KeyObject;
  readonly publicJwk: DpopPublicJwk | (DpopPublicJwk & { readonly d: string });
  readonly accessToken?: string;
}) {
  const header = Buffer.from(
    JSON.stringify({
      typ: "dpop+jwt",
      alg: "ES256",
      jwk: input.publicJwk,
    }),
  ).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      htm: input.method,
      htu: input.url,
      jti: "proof-1",
      iat: input.iat,
      ...(input.accessToken ? { ath: computeDpopAccessTokenHash(input.accessToken) } : {}),
    }),
  ).toString("base64url");
  const signature = NodeCrypto.sign("sha256", Buffer.from(`${header}.${payload}`), {
    key: input.privateKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `${header}.${payload}.${signature}`;
}

describe("verifyDpopProof", () => {
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const publicJwk = publicKey.export({ format: "jwk" }) as DpopPublicJwk;
  const proof = signDpopProof({
    method: "POST",
    url: "https://example.com/oauth/token",
    iat: 100,
    privateKey,
    publicJwk,
  });

  it("computes the RFC 7638 thumbprint whatever the host locale", () => {
    // Latvian collation sorts "y" before "kty", which broke every remote client.
    const latvian = new Intl.Collator("lv");
    const localeCompare = vi.spyOn(String.prototype, "localeCompare").mockImplementation(function (
      this: string,
      that: string,
    ) {
      return latvian.compare(this, that);
    });
    try {
      const rfc7638Input = JSON.stringify({
        crv: publicJwk.crv,
        kty: publicJwk.kty,
        x: publicJwk.x,
        y: publicJwk.y,
      });
      assert.equal(
        computeDpopJwkThumbprint(publicJwk),
        NodeCrypto.createHash("sha256").update(rfc7638Input).digest("base64url"),
      );
    } finally {
      localeCompare.mockRestore();
    }
  });

  it("verifies an ES256 DPoP proof and returns the RFC 7638 thumbprint", () => {
    const thumbprint = computeDpopJwkThumbprint(publicJwk);
    const result = verifyDpopProof({
      proof,
      method: "POST",
      url: "https://example.com/oauth/token",
      nowEpochSeconds: 101,
      expectedThumbprint: thumbprint,
    });

    if (!result.ok) {
      assert.fail(result.reason);
    }
    assert.equal(result.thumbprint, thumbprint);
    assert.equal(result.jti, "proof-1");
  });

  it("rejects method, URL, thumbprint, and time-window mismatches", () => {
    const thumbprint = computeDpopJwkThumbprint(publicJwk);
    assert.equal(
      verifyDpopProof({
        proof,
        method: "GET",
        url: "https://example.com/oauth/token",
        nowEpochSeconds: 101,
        expectedThumbprint: thumbprint,
      }).ok,
      false,
    );
    assert.equal(
      verifyDpopProof({
        proof,
        method: "POST",
        url: "https://example.com/other",
        nowEpochSeconds: 101,
        expectedThumbprint: thumbprint,
      }).ok,
      false,
    );
    assert.equal(
      verifyDpopProof({
        proof,
        method: "POST",
        url: "https://example.com/oauth/token",
        nowEpochSeconds: 101,
        expectedThumbprint: "other-thumbprint",
      }).ok,
      false,
    );
    assert.equal(
      verifyDpopProof({
        proof,
        method: "POST",
        url: "https://example.com/oauth/token",
        nowEpochSeconds: 1_000,
        expectedThumbprint: thumbprint,
      }).ok,
      false,
    );
  });

  it("reports a time-window failure only after the proof signature is valid", () => {
    const thumbprint = computeDpopJwkThumbprint(publicJwk);
    const outsideWindow = verifyDpopProof({
      proof,
      method: "POST",
      url: "https://example.com/oauth/token",
      nowEpochSeconds: 1_000,
      expectedThumbprint: thumbprint,
    });
    if (outsideWindow.ok) {
      assert.fail("Expected an old DPoP proof to fail.");
    }
    assert.equal(outsideWindow.code, "time_window");

    const { privateKey: otherPrivateKey } = NodeCrypto.generateKeyPairSync("ec", {
      namedCurve: "P-256",
    });
    const invalidSignatureProof = signDpopProof({
      method: "POST",
      url: "https://example.com/oauth/token",
      iat: 100,
      privateKey: otherPrivateKey,
      publicJwk,
    });
    const invalidSignature = verifyDpopProof({
      proof: invalidSignatureProof,
      method: "POST",
      url: "https://example.com/oauth/token",
      nowEpochSeconds: 1_000,
      expectedThumbprint: thumbprint,
    });
    if (invalidSignature.ok) {
      assert.fail("Expected a proof signed by a different key to fail.");
    }
    assert.equal(invalidSignature.code, "invalid_signature");
  });

  it("accepts clock offsets through 300 seconds in either direction", () => {
    for (const { offset, accepted } of [
      { offset: -300, accepted: true },
      { offset: 300, accepted: true },
      { offset: -301, accepted: false },
      { offset: 301, accepted: false },
    ]) {
      const result = verifyDpopProof({
        proof,
        method: "POST",
        url: "https://example.com/oauth/token",
        nowEpochSeconds: 100 + offset,
      });

      assert.equal(result.ok, accepted, `Clock offset: ${offset}s`);
      if (!result.ok) {
        assert.equal(result.code, "time_window");
      }
    }
  });

  it("requires the RFC 9449 access token hash when an access token is expected", () => {
    const thumbprint = computeDpopJwkThumbprint(publicJwk);
    const accessTokenProof = signDpopProof({
      method: "POST",
      url: "https://example.com/v1/environments/env/connect",
      iat: 100,
      privateKey,
      publicJwk,
      accessToken: "clerk-access-token",
    });

    assert.equal(
      verifyDpopProof({
        proof: accessTokenProof,
        method: "POST",
        url: "https://example.com/v1/environments/env/connect",
        nowEpochSeconds: 101,
        expectedThumbprint: thumbprint,
        expectedAccessToken: "clerk-access-token",
      }).ok,
      true,
    );

    const missingHash = verifyDpopProof({
      proof,
      method: "POST",
      url: "https://example.com/oauth/token",
      nowEpochSeconds: 101,
      expectedThumbprint: thumbprint,
      expectedAccessToken: "clerk-access-token",
    });
    if (missingHash.ok) {
      assert.fail("Expected DPoP proof without an access token hash to fail.");
    }
    assert.equal(missingHash.reason, "DPoP access token hash mismatch.");

    const mismatchedHash = verifyDpopProof({
      proof: accessTokenProof,
      method: "POST",
      url: "https://example.com/v1/environments/env/connect",
      nowEpochSeconds: 101,
      expectedThumbprint: thumbprint,
      expectedAccessToken: "other-access-token",
    });
    if (mismatchedHash.ok) {
      assert.fail("Expected DPoP proof with a mismatched access token hash to fail.");
    }
    assert.equal(mismatchedHash.reason, "DPoP access token hash mismatch.");
  });

  it("normalizes htu by excluding query and fragment components per RFC 9449", () => {
    assert.equal(
      normalizeDpopHtu("https://example.com/v1/environments/env/connect?foo=bar#frag"),
      "https://example.com/v1/environments/env/connect",
    );

    const thumbprint = computeDpopJwkThumbprint(publicJwk);
    const queryProof = signDpopProof({
      method: "POST",
      url: "https://example.com/v1/environments/env/connect",
      iat: 100,
      privateKey,
      publicJwk,
    });

    assert.equal(
      verifyDpopProof({
        proof: queryProof,
        method: "POST",
        url: "https://example.com/v1/environments/env/connect?foo=bar#frag",
        nowEpochSeconds: 101,
        expectedThumbprint: thumbprint,
      }).ok,
      true,
    );
  });
});

// The RFC 6979 A.2.5 P-256 key and proofs signed with it, fixed so a dependency change cannot
// alter what an already paired client's proofs are accepted as.
describe("verifyDpopProof with fixed proofs", () => {
  const signingInput =
    "eyJ0eXAiOiJkcG9wK2p3dCIsImFsZyI6IkVTMjU2IiwiandrIjp7Imt0eSI6IkVDIiwiY3J2IjoiUC0yNTYiLCJ4IjoiWVA3VXVpVmFuVEhKWWV0MHhqVnRhTUJKdUpJN1lmcHM1bWxpTG1EeW43WSIsInkiOiJlUVAtRUFpNHZKbWtHdW5wVmlpOFpQTHhzZ3d0ZnA5UmQ2UENsTlJHSXBrIn19.eyJodG0iOiJQT1NUIiwiaHR1IjoiaHR0cHM6Ly9leGFtcGxlLmNvbS9vYXV0aC90b2tlbiIsImp0aSI6InByb29mLTEiLCJpYXQiOjEwMCwiYXRoIjoiUHhhLTF3aWZSbFBsN3lHXzBvSk5menFxN01lbG1PZm9uRmdPRmdhcHpGSSJ9";
  const lowS =
    "yLmDUOSoH1A-JZBQNctn0xs9u2KzGf4iRYpSCL_MqWReN0LRiMDZj-VRyddQhZrm9dl1k7Re02ZjTtAPKuv3PA";
  // Platform signers (WebCrypto, Node, Secure Enclave, Keystore) do not normalise `s`.
  const highS =
    "_BL_TL85FhpcREso8l96cFa5QTTHT08E4jQZWt7CIbSTVed219vN_-5NSoqGG2VJfztZeBowjTauXBr84Gmy4A";
  const thumbprint = "DOvxvJiAdIqVWIkFt5hDtCunXLF0BV4-JGv4f-ALSm0";
  const verify = (signature: string) =>
    verifyDpopProof({
      proof: `${signingInput}.${signature}`,
      method: "POST",
      url: "https://example.com/oauth/token",
      nowEpochSeconds: 100,
      expectedThumbprint: thumbprint,
      expectedAccessToken: "access-token",
    });

  it.each([
    ["low-S", lowS],
    ["high-S", highS],
  ])("accepts a %s signature", (_, signature) => {
    assert.deepEqual(verify(signature), { ok: true, thumbprint, jti: "proof-1", iat: 100 });
  });

  it.each([
    ["tampered", `${lowS.slice(0, 10)}B${lowS.slice(11)}`],
    ["short", Buffer.from(lowS, "base64url").subarray(0, 63).toString("base64url")],
    ["long", Buffer.alloc(65, 1).toString("base64url")],
    ["zero", Buffer.alloc(64).toString("base64url")],
  ])("reports a %s signature as invalid", (_, signature) => {
    const result = verify(signature);
    assert.equal(result.ok ? "ok" : result.code, "invalid_signature");
  });
});
