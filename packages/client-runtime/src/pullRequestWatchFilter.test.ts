import { describe, expect, it } from "vite-plus/test";

import { parseMutedAuthors } from "./pullRequestWatchFilter.ts";

describe("parseMutedAuthors", () => {
  it("reads logins separated by commas or spaces, each once", () => {
    expect(parseMutedAuthors(" @Reviewer-App, ci[bot]  reviewer-app,")).toEqual([
      "reviewer-app",
      "ci[bot]",
    ]);
    expect(parseMutedAuthors("  ")).toEqual([]);
  });
});
