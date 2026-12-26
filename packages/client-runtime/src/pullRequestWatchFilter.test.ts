import { describe, expect, it } from "vite-plus/test";

import { editedMutedAuthors, parseMutedAuthors } from "./pullRequestWatchFilter.ts";

describe("parseMutedAuthors", () => {
  it("reads names separated by commas, keeping spaces inside them, each once", () => {
    expect(parseMutedAuthors(" @Code Reviewer, ci[bot] ,code reviewer,")).toEqual([
      "code reviewer",
      "ci[bot]",
    ]);
    expect(parseMutedAuthors("  ")).toEqual([]);
  });
});

describe("editedMutedAuthors", () => {
  it("saves only a field the person changed", () => {
    // A name holding a comma can only come from a tool; leaving the field must not split it.
    expect(editedMutedAuthors("Doe, Jane, ci", ["Doe, Jane", "ci"])).toBeNull();
    expect(editedMutedAuthors("Code Reviewer,", ["Code Reviewer"])).toBeNull();
    expect(editedMutedAuthors("Code Reviewer, ci", ["Code Reviewer"])).toEqual([
      "Code Reviewer",
      "ci",
    ]);
    expect(editedMutedAuthors("", ["ci"])).toEqual([]);
  });
});
