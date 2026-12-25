// Published vectors for each primitive this package takes from `@noble`, and literals for the
// hashes that are stored or sent between builds, so a dependency change cannot alter either.
import { p256 } from "@noble/curves/nist.js";
import { md5, sha1 } from "@noble/hashes/legacy.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vite-plus/test";

import { resolveDesktopAppControlAddress } from "./desktopAppControl.ts";
import { fileContentRevision } from "./fileContentRevision.ts";
import { hostKeyThumbprint, hostRequestAddressDigest, hostRequestCode } from "./hostRequest.ts";
import { hashTelemetryId } from "./telemetryId.ts";

const hexBytes = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));

describe("published vectors", () => {
  it("hashes `abc` as FIPS 180 and RFC 1321 do", () => {
    const abc = utf8ToBytes("abc");
    expect(bytesToHex(sha1(abc))).toBe("a9993e364706816aba3e25717850c26c9cd0d89d");
    expect(bytesToHex(sha256(abc))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(bytesToHex(md5(abc))).toBe("900150983cd24fb0d6963f7d28e17f72");
  });

  // RFC 6979 A.2.5, SHA-256. The "sample" signature has a high `s`, the "test" one a low `s`.
  it.each([
    [
      "sample",
      "efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716",
      "f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8",
    ],
    [
      "test",
      "f1abb023518351cd71d881567b1ea663ed3efcf6c5132b354f28d3b0b7d38367",
      "019f4113742a2b14bd25926b49c649155f267e60d3814b4c0cc84250e46f0083",
    ],
  ])("verifies the RFC 6979 P-256 signature of %s", (message, r, s) => {
    const publicKey = hexBytes(
      "0460fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6" +
        "7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299",
    );
    expect(
      p256.verify(hexBytes(r + s), sha256(utf8ToBytes(message)), publicKey, {
        prehash: false,
        format: "compact",
        lowS: false,
      }),
    ).toBe(true);
  });
});

describe("stored and exchanged hashes", () => {
  const publicKeyPem = [
    "-----BEGIN PUBLIC KEY-----",
    "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEYP7UuiVanTHJYet0xjVtaMBJuJI7",
    "Yfps5mliLmDyn7Z5A/4QCLi8maQa6elWKLxk8vGyDC1+n1F3o8KU1EYimQ==",
    "-----END PUBLIC KEY-----",
  ].join("\n");

  it("keeps telemetry ids, file revisions and control socket names", () => {
    expect(hashTelemetryId("user_connect")).toBe(
      "7938265611170ce1ba814a67f5a51bcff2b9b46c5597da465e6f098f2217717a",
    );
    expect(fileContentRevision("h\u00e9llo\nworld\n")).toBe(
      "12:4920c098f87034386739f1ff95b0c743717e8b16b1e9b1e39bdc56adf4b76baf",
    );
    expect(
      resolveDesktopAppControlAddress({
        stateDir: "/home/user/.t3/userdata",
        platform: "linux",
        tempDir: "/tmp",
        userId: 1000,
        joinPath: (...segments) => segments.join("/"),
      }).address,
    ).toBe("/tmp/t3code-1000/a29d81d75689ca4631c4a816.sock");
  });

  it("keeps host request thumbprints, digests and codes", () => {
    const thumbprint = hostKeyThumbprint(publicKeyPem);
    expect(thumbprint).toBe("Wnp4zKSg9CDZvGK7Zpw8J1njn3I9OuENy-DwgVoH7NQ");
    expect(hostRequestAddressDigest(" User@Example.com ")).toBe(
      "Tizj2CpmJCHtapCKTKql8bn5n6coA2IouHXCaD5YaD0",
    );
    expect(hostRequestCode({ requestId: "hr_1", hostKeyThumbprint: thumbprint! })).toBe(
      "AQ9P-WFF6",
    );
  });
});
