// Published vectors for each primitive the encrypted-document previews take from `@noble`.
import { cbc, ecb } from "@noble/ciphers/aes.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha1 } from "@noble/hashes/legacy.js";
import { pbkdf2 } from "@noble/hashes/pbkdf2.js";
import { sha256, sha384, sha512 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vite-plus/test";

const hexBytes = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));

describe("published vectors", () => {
  // FIPS 180 examples.
  it.each([
    ["SHA-1", sha1, "a9993e364706816aba3e25717850c26c9cd0d89d"],
    ["SHA-256", sha256, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
    [
      "SHA-384",
      sha384,
      "cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7",
    ],
    [
      "SHA-512",
      sha512,
      "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f",
    ],
  ])("%s", (_, hash, digest) => {
    expect(bytesToHex(hash(concatBytes(utf8ToBytes("a"), utf8ToBytes("bc"))))).toBe(digest);
  });

  // RFC 2202 and RFC 4231, test case 2.
  it.each([
    ["SHA-1", sha1, "effcdf6ae5eb2fa2d27416d5f184df9c259a7c79"],
    ["SHA-256", sha256, "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"],
    [
      "SHA-384",
      sha384,
      "af45d2e376484031617f78d2b58a6b1b9c7ef464f5a01b47e42ec3736322445e8e2240ca5e69e2c78b3239ecfab21649",
    ],
    [
      "SHA-512",
      sha512,
      "164b7a7bfcf819e2e395fbe73b56e0a387bd64222e831fd610270cd7ea2505549758bf75c05a994a6d034f65f8f0e6fdcaeab1a34d4a6b4b636e070a38bce737",
    ],
  ])("HMAC-%s", (_, hash, mac) => {
    expect(
      bytesToHex(hmac(hash, utf8ToBytes("Jefe"), utf8ToBytes("what do ya want for nothing?"))),
    ).toBe(mac);
  });

  // RFC 6070, two iterations.
  it("PBKDF2-SHA-1", () => {
    expect(
      bytesToHex(pbkdf2(sha1, utf8ToBytes("password"), utf8ToBytes("salt"), { c: 2, dkLen: 20 })),
    ).toBe("ea6c014dc72d6f8ccd1ed92ace1d41f0d8de8957");
  });

  // NIST SP 800-38A, F.1 and F.2.
  const plaintext = "6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e51";
  const iv = "000102030405060708090a0b0c0d0e0f";
  it.each([
    [
      "2b7e151628aed2a6abf7158809cf4f3c",
      "3ad77bb40d7a3660a89ecaf32466ef97f5d3d58503b9699de785895a96fdbaaf",
      "7649abac8119b246cee98e9b12e9197d5086cb9b507219ee95db113a917678b2",
    ],
    [
      "603deb1015ca71be2b73aef0857d77811f352c073b6108d72d9810a30914dff4",
      "f3eed1bdb5d2a03c064b5a7e3db181f8591ccb10d410ed26dc5ba74a31362870",
      "f58c4c04d6e5f1ba779eabfb5f7bfbd69cfc4e967edb808d679f777bc6702c7d",
    ],
  ])("AES ECB and CBC without padding, key %s", (key, ecbText, cbcText) => {
    const options = { disablePadding: true };
    for (const [cipher, ciphertext] of [
      [ecb(hexBytes(key), options), ecbText],
      [cbc(hexBytes(key), hexBytes(iv), options), cbcText],
    ] as const) {
      expect(bytesToHex(cipher.decrypt(hexBytes(ciphertext)))).toBe(plaintext);
    }
    const output = new Uint8Array(32);
    cbc(hexBytes(key), hexBytes(iv), options).decrypt(hexBytes(cbcText), output);
    expect(bytesToHex(output)).toBe(plaintext);
  });
});
