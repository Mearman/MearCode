import { describe, expect, it } from "vite-plus/test";

import { machineFingerprint } from "./machineFingerprint.ts";

const stock = { repositoryIdentity: true };
const mearcode = { repositoryIdentity: true, machineIdentity: true };

describe("machineFingerprint", () => {
  it.each([
    ["a stock server", { capabilities: stock }, null],
    [
      "a key",
      {
        capabilities: mearcode,
        identityKey: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
      },
      { kind: "known", fingerprint: "EH7D-DX5B-KSRG-CYTL-7BKA-I36S-E4NX-X3KL" },
    ],
    ["a server that could not read its key", { capabilities: mearcode }, { kind: "unreadable" }],
    [
      "a key that is none",
      { capabilities: mearcode, identityKey: "not a key" },
      { kind: "unreadable" },
    ],
  ])("reads %s", (_name, environment, expected) => {
    expect(machineFingerprint(environment)).toEqual(expected);
  });
});
