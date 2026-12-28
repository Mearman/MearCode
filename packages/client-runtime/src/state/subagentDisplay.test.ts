import { describe, expect, it } from "vite-plus/test";

import {
  subagentCardDetail,
  subagentCardPreview,
  subagentDetailPreview,
} from "./subagentDisplay.js";

/** The server's wording, which older clients also have to show. */
const CHILD_FAILED_WITHOUT_ERROR = "The child task failed without reporting an error.";

describe("subagentDetailPreview", () => {
  it("prefers progress for live work and results for settled work", () => {
    const details = { progress: "Reading files", result: "Found two\n  problems" };
    expect(subagentDetailPreview({ ...details, status: "running" })).toBe("Reading files");
    expect(subagentDetailPreview({ ...details, status: "completed" })).toBe("Found two problems");
    expect(
      subagentDetailPreview({ status: "failed", progress: "Last progress", result: " " }),
    ).toBe("Last progress");
    expect(subagentDetailPreview({ status: "pending" })).toBeNull();
  });

  it("shows a failed task's failure in place of the text it wrote", () => {
    const failure = {
      class: "provider_error" as const,
      message: "The provider gave up.",
      code: null,
      retryable: null,
    };
    const task = { status: "failed" as const, result: "Looks good so far" };
    expect(subagentDetailPreview({ ...task, failure })).toBe("The provider gave up.");
    const limited = { ...failure, class: "usage_limit" as const, resetAt: "2026-07-24T10:00:00Z" };
    expect(subagentDetailPreview({ ...task, failure: limited }, undefined, () => "10:00")).toBe(
      "Usage limit reached. Resets 10:00",
    );
    expect(subagentDetailPreview({ ...task, status: "completed", failure })).toBe(task.result);
  });

  it("keeps the text of a task that failed without an error", () => {
    const result = `${CHILD_FAILED_WITHOUT_ERROR}\n\nLast assistant message before the run failed:\n\nHalf done.`;
    const failure = {
      class: "unknown" as const,
      message: CHILD_FAILED_WITHOUT_ERROR,
      code: null,
      retryable: null,
    };
    for (const task of [{ failure }, {}]) {
      const preview = subagentCardPreview({ ...task, status: "failed", result });
      expect(preview).toContain(CHILD_FAILED_WITHOUT_ERROR);
      expect(preview).toContain("Half done.");
    }
  });

  it("cuts long previews without splitting a grapheme", () => {
    const preview = (prefix: string, grapheme: string) =>
      subagentDetailPreview({
        status: "running",
        progress: `${prefix}${grapheme}${"x".repeat(9)}`,
      });
    expect(preview("a".repeat(278), "🇺🇸")).toBe(`${"a".repeat(278)}…`);
    expect(preview("a".repeat(276), "👩‍💻")).toBe(`${"a".repeat(276)}…`);
    expect(preview("a".repeat(279), "e\u0301")).toBe(`${"a".repeat(279)}…`);
  });
});

describe("subagent card text", () => {
  it("drops Markdown syntax and keeps the words", () => {
    const result =
      "Summary.\n\n## Follow-up\n**Result:** fixed *all* of `snake_case`\n- see [docs](https://a.dev)";
    const text = "Summary. Follow-up Result: fixed all of snake_case see docs";
    expect(subagentCardDetail(result)).toBe(text);
    expect(subagentCardPreview({ status: "completed", result })).toBe(text);
    expect(subagentCardPreview({ status: "running", progress: "_Reading_ files" })).toBe(
      "Reading files",
    );
  });

  it("keeps characters that are not Markdown syntax", () => {
    for (const literal of [
      "The parser treats # as a comment marker.",
      "Issue #12: 2 * 3 * 4 = 24 and a*b*c",
      "Matched src/**/*.ts and test/**/*.ts, then *.ts,*.js",
      "Renamed my_var_name in __init__.py and _private_ones",
    ]) {
      expect(subagentCardDetail(literal)).toBe(literal);
      expect(subagentCardPreview({ status: "completed", result: literal })).toBe(literal);
    }
    expect(subagentCardDetail("**Added** `__init__.py` under `src/**/*.ts`")).toBe(
      "Added __init__.py under src/**/*.ts",
    );
  });

  it("hides the placeholder a child task ends with", () => {
    const result = "Child task ended with status completed";
    expect(subagentCardDetail(result)).toBeNull();
    expect(subagentCardPreview({ status: "completed", result })).toBeNull();
  });
});
