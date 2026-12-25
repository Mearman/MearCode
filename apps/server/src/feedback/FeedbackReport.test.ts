import { renameProduct } from "@t3tools/shared/productName";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type * as Command from "effect/cli/Command";

import { makeCli } from "../binCli.ts";
import { resolveFeedbackSubject, T3_CLI_COMMANDS } from "./FeedbackReport.ts";

const listedPaths = (command: Command.Command.Any, prefix: string): ReadonlyArray<string> => {
  const path = prefix === "" ? command.name : `${prefix} ${command.name}`;
  return [
    path,
    ...command.subcommands.flatMap((group) =>
      group.commands
        .filter((child) => !child.unlisted)
        .flatMap((child) => listedPaths(child, path)),
    ),
  ];
};

describe("resolveFeedbackSubject", () => {
  it.effect("keeps every listed t3 command as the subject", () =>
    Effect.gen(function* () {
      const paths = listedPaths(yield* makeCli({ cloudEnabled: true }), "");
      expect(paths).toContain("t3 thread send");
      expect(paths.filter((path) => resolveFeedbackSubject(path, []) !== path)).toEqual([]);
    }),
  );

  it("resolves an unlisted T3 tool under single- or double-underscore prefixes", () => {
    const tools = ["t3_feedback", "tool_search", "tool_call"];
    for (const [name, subject] of [
      ["mcp_t3-code_tool_search", "tool_search"],
      ["t3-code_t3_feedback", "t3_feedback"],
      ["t3-code-direct.tool_call", "tool_call"],
      ["mcp_t3-code_not_a_tool", "general"],
      ["t3-code-thread_1_not_a_tool", "general"],
    ] as const) {
      expect(resolveFeedbackSubject(name, tools), name).toBe(subject);
    }
  });
});

describe("a fork's command name", () => {
  it("replaces upstream's before every listed command", () => {
    const left = T3_CLI_COMMANDS.filter((command) => command !== "t3").filter(
      (command) => !renameProduct(`Run \`${command}\`.`, "Example Fork").includes("`examplefork "),
    );
    expect(left).toEqual([]);
  });

  it("replaces it where a template literal in source escapes the backticks", () => {
    expect(renameProduct("run \\`t3\\` now", "Example Fork")).toBe("run \\`examplefork\\` now");
  });

  it("names the installed command where upstream runs its package", () => {
    expect(renameProduct("npx t3 serve", "Example Fork")).toBe("examplefork serve");
    expect(renameProduct("pnpm dlx t3@<version>", "Example Fork")).toBe("examplefork");
    expect(renameProduct("npx t3@${version} pair", "Example Fork")).toBe("examplefork pair");
    expect(renameProduct("sudo npx t3 browser setup", "Example Fork")).toBe(
      "sudo $(command -v examplefork) browser setup",
    );
  });

  it("leaves the package, the service name and upstream's own unit alone", () => {
    for (const text of [
      'msg("t3 connect devices approve")',
      "add saved t3 connect",
      "com.t3tools.t3code.service",
    ]) {
      expect(renameProduct(text, "Example Fork")).toBe(text);
    }
  });
});
