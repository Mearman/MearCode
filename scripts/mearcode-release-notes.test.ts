// Runs the release body's template expression as semantic-release does.
import * as NodeVM from "node:vm";

import { expect, it } from "vite-plus/test";

import config from "../release.config.ts";

const options = config.plugins.flatMap(([, option]) =>
  typeof option === "object" && "releaseBodyTemplate" in option ? [option.releaseBodyTemplate] : [],
);
const bodyOf = (notes: string) => {
  const expression = /^<%= (.*) %>$/s.exec(options[0] ?? "")?.[1];
  if (expression === undefined) throw new Error("The template is not one expression.");
  return String(NodeVM.runInNewContext(expression, { nextRelease: { notes } }));
};

const heading = "## [1.1.0](https://example.com/compare/v1.0.0...v1.1.0)\n\n### Bug Fixes\n\n";
const line = "* **web:** a change ([abc1234](https://example.com/commit/abc1234))";

it("publishes notes that fit unchanged", () => {
  const notes = `${heading}${line}\n\nThe notice.`;
  expect(bodyOf(notes)).toBe(notes);
});

it("cuts notes GitHub would refuse between two lines, and keeps the fork notice", () => {
  const notes = `${heading}${`${line}\n`.repeat(3_000)}`;
  // GitHub's limit on a release body.
  expect(notes.length).toBeGreaterThan(125_000);

  const body = bodyOf(notes);
  expect(body.length).toBeLessThan(125_000);
  const [changes, rest] = body.split("\n\nThese notes are cut short");
  expect(changes?.startsWith(heading)).toBe(true);
  expect(changes?.endsWith(`\n${line}`)).toBe(true);
  expect(rest).toContain("MearCode is an unofficial fork");
});
