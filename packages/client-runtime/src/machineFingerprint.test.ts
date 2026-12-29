import { describe, expect, it } from "vite-plus/test";

import { machineFingerprint, machineFingerprintLines } from "./machineFingerprint.ts";

const stock = { repositoryIdentity: true };
const mearcode = { repositoryIdentity: true, machineIdentity: true };

describe("machineFingerprint", () => {
  it("lays a fingerprint out in two lines of whole groups that join to the same text", () => {
    const fingerprint = "EH7D-DX5B-KSRG-CYTL-7BKA-I36S-E4NX-X3KL";
    const lines = machineFingerprintLines(fingerprint);
    expect(lines).toEqual([
      ["EH7D-", "DX5B-", "KSRG-", "CYTL-"],
      ["7BKA-", "I36S-", "E4NX-", "X3KL"],
    ]);
    expect(lines.flat().join("")).toBe(fingerprint);
  });

  it.each([
    ["a stock server, or one that has not looked yet", { capabilities: stock }, null],
    [
      "a key",
      {
        capabilities: mearcode,
        identityKey: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
      },
      { kind: "known", fingerprint: "EH7D-DX5B-KSRG-CYTL-7BKA-I36S-E4NX-X3KL" },
    ],
    ["a server without a key to show", { capabilities: mearcode }, { kind: "unavailable" }],
    [
      "a key that is none",
      { capabilities: mearcode, identityKey: "not a key" },
      { kind: "unavailable" },
    ],
  ])("reads %s", (_name, environment, expected) => {
    expect(machineFingerprint(environment)).toEqual(expected);
  });
});
