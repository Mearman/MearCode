// Published vectors for each primitive the clients take from `@noble`, and literals for the hashes
// that are stored or sent between builds. No test runner or Node built-in, so the same cases run
// under Vitest and under the Hermes engine the mobile clients ship.
import { ed25519 } from "@noble/curves/ed25519.js";
import { p256 } from "@noble/curves/nist.js";
import { md5, sha1 } from "@noble/hashes/legacy.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";

import { fileContentRevision } from "../fileContentRevision.ts";
import { hostKeyThumbprint, hostRequestAddressDigest, hostRequestCode } from "../hostRequest.ts";
import { meshIdentityFingerprint } from "../mesh/fingerprint.ts";
import { hashTelemetryId } from "../telemetryId.ts";

export interface CryptoVector {
  readonly name: string;
  readonly expected: string;
  readonly actual: () => string;
}

// RFC 6979 A.2.5, SHA-256. The "sample" signature has a high `s`, the "test" one a low `s`.
const verifiesRfc6979 = (message: string, r: string, s: string) => () =>
  String(
    p256.verify(
      hexToBytes(r + s),
      sha256(utf8ToBytes(message)),
      hexToBytes(
        "0460fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6" +
          "7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299",
      ),
      { prehash: false, format: "compact", lowS: false },
    ),
  );

const publicKeyPem = [
  "-----BEGIN PUBLIC KEY-----",
  "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEYP7UuiVanTHJYet0xjVtaMBJuJI7",
  "Yfps5mliLmDyn7Z5A/4QCLi8maQa6elWKLxk8vGyDC1+n1F3o8KU1EYimQ==",
  "-----END PUBLIC KEY-----",
].join("\n");

export const cryptoVectors: ReadonlyArray<CryptoVector> = [
  {
    name: "SHA-1 of `abc` (FIPS 180)",
    expected: "a9993e364706816aba3e25717850c26c9cd0d89d",
    actual: () => bytesToHex(sha1(utf8ToBytes("abc"))),
  },
  {
    name: "SHA-256 of `abc` (FIPS 180)",
    expected: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    actual: () => bytesToHex(sha256(utf8ToBytes("abc"))),
  },
  {
    name: "MD5 of `abc` (RFC 1321)",
    expected: "900150983cd24fb0d6963f7d28e17f72",
    actual: () => bytesToHex(md5(utf8ToBytes("abc"))),
  },
  {
    name: "RFC 6979 P-256 signature of `sample`",
    expected: "true",
    actual: verifiesRfc6979(
      "sample",
      "efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716",
      "f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8",
    ),
  },
  {
    name: "RFC 6979 P-256 signature of `test`",
    expected: "true",
    actual: verifiesRfc6979(
      "test",
      "f1abb023518351cd71d881567b1ea663ed3efcf6c5132b354f28d3b0b7d38367",
      "019f4113742a2b14bd25926b49c649155f267e60d3814b4c0cc84250e46f0083",
    ),
  },
  {
    name: "RFC 8032 Ed25519 test 1 public key",
    expected: "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
    actual: () =>
      bytesToHex(
        ed25519.getPublicKey(
          hexToBytes("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"),
        ),
      ),
  },
  {
    // Base32 of the first 20 bytes of SHA-256 over the RFC 8032 test 1 public key.
    name: "machine fingerprint",
    expected: "EH7D-DX5B-KSRG-CYTL-7BKA-I36S-E4NX-X3KL",
    actual: () => String(meshIdentityFingerprint("11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo")),
  },
  {
    name: "telemetry id",
    expected: "7938265611170ce1ba814a67f5a51bcff2b9b46c5597da465e6f098f2217717a",
    actual: () => hashTelemetryId("user_connect"),
  },
  {
    name: "file content revision",
    expected: "12:4920c098f87034386739f1ff95b0c743717e8b16b1e9b1e39bdc56adf4b76baf",
    actual: () => fileContentRevision("h\u00e9llo\nworld\n"),
  },
  {
    name: "host key thumbprint",
    expected: "Wnp4zKSg9CDZvGK7Zpw8J1njn3I9OuENy-DwgVoH7NQ",
    actual: () => String(hostKeyThumbprint(publicKeyPem)),
  },
  {
    name: "host request address digest",
    expected: "Tizj2CpmJCHtapCKTKql8bn5n6coA2IouHXCaD5YaD0",
    actual: () => hostRequestAddressDigest(" User@Example.com "),
  },
  {
    name: "host request code",
    expected: "AQ9P-WFF6",
    actual: () =>
      hostRequestCode({
        requestId: "hr_1",
        hostKeyThumbprint: "Wnp4zKSg9CDZvGK7Zpw8J1njn3I9OuENy-DwgVoH7NQ",
      }),
  },
];
