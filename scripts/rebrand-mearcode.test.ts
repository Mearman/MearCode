// oxlint-disable effecttsgo/node-builtin-import -- Reads repository files, like the script it tests.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";

import { findUpstreamBranding, rebrandText } from "./rebrand-mearcode.ts";

it("names MearCode except on the lines it is told to keep", () => {
  const upstream = ["T3", "Code"].join(" ");
  assert.strictEqual(
    rebrandText(`Open ${upstream}\nbased on ${upstream}`, (line) => line.startsWith("based on")),
    `Open MearCode\nbased on ${upstream}`,
  );
});

it("finds no upstream branding in the repository's documentation", () => {
  assert.deepStrictEqual(findUpstreamBranding(), []);
});

it("sends MearCode's reports and vulnerabilities to MearCode", () => {
  const read = (file: string) =>
    NodeFS.readFileSync(NodePath.resolve(import.meta.dirname, "..", file), "utf8");
  for (const file of ["CONTRIBUTING.md", "SECURITY.md", ".github/SECURITY.md"]) {
    assert.include(read(file), "https://github.com/Mearman/MearCode/", file);
  }
  for (const file of [
    "CONTRIBUTING.md",
    ".github/ISSUE_TEMPLATE/config.yml",
    ".github/ISSUE_TEMPLATE/bug_report.yml",
  ]) {
    assert.notMatch(read(file), /pingdotgg\/t3code\/(?:issues|discussions)/, file);
  }
});
