import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Base64Url from "effect/encoding/Base64Url";
import { describe, expect, it } from "vite-plus/test";

import {
  signMeshInitiatorHello,
  signMeshStaticKeyCertificate,
  verifyMeshInitiatorHello,
  verifyMeshStaticKeyCertificate,
} from "./identity.ts";
import { signedMessage, uint64 } from "./signedMessage.ts";

const generateMeshIdentityKeyPair = () => {
  const { secretKey: privateKey, publicKey } = ed25519.keygen();
  return { privateKey, publicKey };
};
const generateNoiseKeyPair = () => ({ publicKey: x25519.keygen().publicKey });

const environmentId = EnvironmentId.make("env-mesh");
const otherEnvironmentId = EnvironmentId.make("env-other");
const notAfter = 2_000_000_000;

function certified() {
  const identity = generateMeshIdentityKeyPair();
  const staticKey = generateNoiseKeyPair();
  const certificate = signMeshStaticKeyCertificate({
    identityPrivateKey: identity.privateKey,
    environmentId,
    staticPublicKey: staticKey.publicKey,
    notAfter,
  });
  const expected = {
    identityPublicKey: identity.publicKey,
    environmentId,
    nowSeconds: notAfter - 1,
  };
  return { identity, staticKey, certificate, expected };
}

const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
// Sets a padding bit of the last character: the same bytes, spelt non-canonically.
const respell = (text: string) =>
  text.slice(0, -1) + BASE64URL.charAt(BASE64URL.indexOf(text.slice(-1)) ^ 1);

describe("mesh static key certificate", () => {
  it("verifies after a JSON round trip and yields the certified static key", () => {
    const { staticKey, certificate, expected } = certified();
    const received: unknown = JSON.parse(JSON.stringify(certificate));
    expect(verifyMeshStaticKeyCertificate(received, expected)).toEqual({
      ok: true,
      staticPublicKey: staticKey.publicKey,
      notAfter,
    });
  });

  it("rejects a certificate signed by a key other than the pinned identity", () => {
    const { certificate, expected } = certified();
    const imposter = generateMeshIdentityKeyPair();
    expect(
      verifyMeshStaticKeyCertificate(certificate, {
        ...expected,
        identityPublicKey: imposter.publicKey,
      }),
    ).toEqual({ ok: false, reason: "invalid_signature" });
  });

  it.each([
    ["the static key", { staticKey: Base64Url.encode(generateNoiseKeyPair().publicKey) }],
    ["the expiry", { notAfter: notAfter + 1 }],
  ])("rejects a certificate whose %s was changed after signing", (_field, change) => {
    const { certificate, expected } = certified();
    expect(
      verifyMeshStaticKeyCertificate({ ...certificate, ...change }, { ...expected, nowSeconds: 0 }),
    ).toEqual({ ok: false, reason: "invalid_signature" });
  });

  it("rejects a certificate for another environment, even one signed by the same key", () => {
    const { identity, staticKey, expected } = certified();
    const forOther = signMeshStaticKeyCertificate({
      identityPrivateKey: identity.privateKey,
      environmentId: otherEnvironmentId,
      staticPublicKey: staticKey.publicKey,
      notAfter,
    });
    expect(verifyMeshStaticKeyCertificate(forOther, expected)).toEqual({
      ok: false,
      reason: "environment_mismatch",
    });
    expect(verifyMeshStaticKeyCertificate({ ...forOther, environmentId }, expected)).toEqual({
      ok: false,
      reason: "invalid_signature",
    });
  });

  it("checks a certificate's signature before its expiry or environment", () => {
    const { certificate, expected } = certified();
    // An impostor's certificate, stale and for another environment: what it says is not the
    // identity's, so it fails as unsigned, never as a clock or environment problem.
    const forged = {
      ...certificate,
      environmentId: EnvironmentId.make("environment-elsewhere"),
      signature: signMeshStaticKeyCertificate({
        identityPrivateKey: generateMeshIdentityKeyPair().privateKey,
        environmentId,
        staticPublicKey: generateNoiseKeyPair().publicKey,
        notAfter,
      }).signature,
    };
    expect(verifyMeshStaticKeyCertificate(forged, { ...expected, nowSeconds: notAfter })).toEqual({
      ok: false,
      reason: "invalid_signature",
    });
    expect(
      verifyMeshStaticKeyCertificate(
        { ...certificate, signature: forged.signature },
        { ...expected, nowSeconds: notAfter + 1 },
      ),
    ).toEqual({ ok: false, reason: "invalid_signature" });
  });

  it("rejects a certificate at and after its expiry", () => {
    const { certificate, expected } = certified();
    expect(
      verifyMeshStaticKeyCertificate(certificate, { ...expected, nowSeconds: notAfter }),
    ).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  it("rejects a malformed certificate before checking its signature", () => {
    const { certificate, expected } = certified();
    const malformed: ReadonlyArray<unknown> = [
      undefined,
      "certificate",
      { ...certificate, signature: undefined },
      { ...certificate, staticKey: certificate.staticKey.slice(1) },
      { ...certificate, staticKey: respell(certificate.staticKey) },
      { ...certificate, signature: respell(certificate.signature) },
      { ...certificate, notAfter: 1.5 },
      { ...certificate, notAfter: 0 },
      { ...certificate, environmentId: " " },
    ];
    expect(malformed.map((value) => verifyMeshStaticKeyCertificate(value, expected))).toEqual(
      malformed.map(() => ({ ok: false, reason: "malformed" })),
    );
  });
  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1.5, 2 ** 53])(
    "refuses to judge expiry against a clock reading of %s",
    (nowSeconds) => {
      const { certificate, expected } = certified();
      expect(verifyMeshStaticKeyCertificate(certificate, { ...expected, nowSeconds })).toEqual({
        ok: false,
        reason: "invalid_input",
      });
    },
  );

  it("returns a result rather than throwing for a pinned key of the wrong length", () => {
    const { certificate, expected } = certified();
    expect(
      verifyMeshStaticKeyCertificate(certificate, {
        ...expected,
        identityPublicKey: new Uint8Array(31),
      }),
    ).toEqual({ ok: false, reason: "invalid_input" });
  });

  // Every byte but the purpose is what a certificate covers, so only the purpose can refuse it.
  it("rejects a signature made for an initiator hello over the same content", () => {
    const { identity, staticKey, certificate, expected } = certified();
    const signature = ed25519.sign(
      signedMessage("initiator-hello", environmentId, staticKey.publicKey, uint64(notAfter)),
      identity.privateKey,
    );
    expect(
      verifyMeshStaticKeyCertificate(
        { ...certificate, signature: Base64Url.encode(signature) },
        expected,
      ),
    ).toEqual({ ok: false, reason: "invalid_signature" });
  });

  it.each([
    ["a static key of the wrong length", { staticPublicKey: new Uint8Array(31) }],
    ["a fractional expiry", { notAfter: 1.5 }],
    ["a zero expiry", { notAfter: 0 }],
  ])("refuses to sign %s", (_input, change) => {
    const identity = generateMeshIdentityKeyPair();
    expect(() =>
      signMeshStaticKeyCertificate({
        identityPrivateKey: identity.privateKey,
        environmentId,
        staticPublicKey: generateNoiseKeyPair().publicKey,
        notAfter,
        ...change,
      }),
    ).toThrow("invalid_input");
  });
});

describe("mesh initiator hello", () => {
  const handshakeHash = new Uint8Array(32).fill(7);

  function hello() {
    const identity = generateMeshIdentityKeyPair();
    const signed = signMeshInitiatorHello({
      identityPrivateKey: identity.privateKey,
      environmentId,
      handshakeHash,
    });
    const pins = new Map([[environmentId, identity.publicKey]]);
    return { identity, signed, pinnedIdentityKey: (id: EnvironmentId) => pins.get(id) };
  }

  it("binds the initiator's pinned identity to the channel's handshake hash", () => {
    const { signed, pinnedIdentityKey } = hello();
    const received: unknown = JSON.parse(JSON.stringify(signed));
    expect(verifyMeshInitiatorHello(received, { handshakeHash, pinnedIdentityKey })).toEqual({
      ok: true,
      environmentId,
    });
    expect(
      verifyMeshInitiatorHello(signed, {
        handshakeHash: new Uint8Array(32).fill(8),
        pinnedIdentityKey,
      }),
    ).toEqual({ ok: false, reason: "invalid_signature" });
  });

  it("only tries a key pinned for the environment the hello names", () => {
    const { signed, pinnedIdentityKey } = hello();
    const imposter = generateMeshIdentityKeyPair();
    expect(
      verifyMeshInitiatorHello(signed, {
        handshakeHash,
        pinnedIdentityKey: () => imposter.publicKey,
      }),
    ).toEqual({ ok: false, reason: "invalid_signature" });
    expect(
      verifyMeshInitiatorHello(
        { ...signed, environmentId: otherEnvironmentId },
        { handshakeHash, pinnedIdentityKey },
      ),
    ).toEqual({ ok: false, reason: "unknown_environment" });
  });

  it("rejects a signature made for a certificate over the same content", () => {
    const { identity, pinnedIdentityKey } = hello();
    const signature = ed25519.sign(
      signedMessage("static-key-certificate", environmentId, handshakeHash),
      identity.privateKey,
    );
    expect(
      verifyMeshInitiatorHello(
        { environmentId, signature: Base64Url.encode(signature) },
        { handshakeHash, pinnedIdentityKey },
      ),
    ).toEqual({ ok: false, reason: "invalid_signature" });
  });

  it("returns a result rather than throwing for a bad pinned key or handshake hash", () => {
    const { signed, pinnedIdentityKey } = hello();
    expect([
      verifyMeshInitiatorHello(signed, {
        handshakeHash,
        pinnedIdentityKey: () => new Uint8Array(33),
      }),
      verifyMeshInitiatorHello(signed, { handshakeHash: new Uint8Array(31), pinnedIdentityKey }),
    ]).toEqual([
      { ok: false, reason: "invalid_input" },
      { ok: false, reason: "invalid_input" },
    ]);
  });

  it("refuses to sign a handshake hash of the wrong length", () => {
    const identity = generateMeshIdentityKeyPair();
    expect(() =>
      signMeshInitiatorHello({
        identityPrivateKey: identity.privateKey,
        environmentId,
        handshakeHash: new Uint8Array(31),
      }),
    ).toThrow("invalid_input");
  });

  it("rejects a malformed hello", () => {
    const { signed, pinnedIdentityKey } = hello();
    expect(
      [{ environmentId }, { ...signed, signature: respell(signed.signature) }, null].map((value) =>
        verifyMeshInitiatorHello(value, { handshakeHash, pinnedIdentityKey }),
      ),
    ).toEqual([
      { ok: false, reason: "malformed" },
      { ok: false, reason: "malformed" },
      { ok: false, reason: "malformed" },
    ]);
  });
});
