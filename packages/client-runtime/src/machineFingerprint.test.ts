import { describe, expect, it } from "vite-plus/test";

import { machineFingerprint } from "./machineFingerprint.ts";

const stock = { repositoryIdentity: true };
const mearcode = { repositoryIdentity: true, machineIdentity: true };

describe("machineFingerprint", () => {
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
