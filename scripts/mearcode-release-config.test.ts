import * as NodeVM from "node:vm";

import { expect, it } from "vite-plus/test";

import releaseConfig from "../release.config.ts";

// GitHub's own maximum for a release body: a longer one fails the release after its tag is pushed.
const GITHUB_BODY_LIMIT = 125_000;
const notice = "MearCode is an unofficial fork";

const bodyTemplate = releaseConfig.plugins
  .flat()
  .flatMap((part) =>
    typeof part === "object" && "releaseBodyTemplate" in part ? [part.releaseBodyTemplate] : [],
  )
  .join("");

// Evaluated as semantic-release's GitHub plugin does, where lodash inserts one expression's value.
const releaseBody = (notes: string): string => {
  const expression = /^<%=([\s\S]+)%>$/.exec(bodyTemplate)?.[1];
  if (expression === undefined) throw new Error("releaseBodyTemplate is not one lodash expression");
  return String(NodeVM.runInNewContext(expression, { nextRelease: { notes } }));
};

const entry = "* **web:** a change ([abc1234](https://github.com/example/repo/commit/abc1234))";
const notesOf = (entries: number) =>
  `## [1.1.0](https://github.com/example/repo/compare/v1.0.0...v1.1.0)\n\n### Features\n\n${`${entry}\n`.repeat(entries)}\n\n${notice}.`;

it("publishes notes that fit as they are", () => {
  const notes = notesOf(3);
  expect(releaseBody(notes)).toBe(notes);

  const longest = notes.padEnd(GITHUB_BODY_LIMIT, ".");
  expect(releaseBody(longest)).toBe(longest);
});

it("shortens notes GitHub would refuse, at the end of an entry", () => {
  const notes = notesOf(Math.ceil((2 * GITHUB_BODY_LIMIT) / entry.length));
  const body = releaseBody(notes);

  expect(body.length).toBeLessThanOrEqual(GITHUB_BODY_LIMIT);
  expect(body.startsWith("## [1.1.0](https://github.com/example/repo/compare/")).toBe(true);
  const [entries, ending] = body.split("\n\nThis list is cut short");
  expect(entries?.endsWith(`\n${entry}`)).toBe(true);
  expect(ending).toContain(notice);
});
