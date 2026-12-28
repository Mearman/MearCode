import { describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rule = createOxlintRuleHarness("t3code/no-raw-folder-path", {
  filename: "fixture.tsx",
});

describe("t3code/no-raw-folder-path", () => {
  rule.valid(
    "allows a folder in a request, a key, a comparison and shownFolder",
    `
      declare const project: { id: string; workspaceRoot: string };
      declare const shownFolder: (path: string) => string;
      export const request = { input: { cwd: project.workspaceRoot } };
      export const label = { label: project.workspaceRoot === "/a" ? "A" : "B" };
      export const row = (
        <Row key={project.workspaceRoot} title={shownFolder(project.workspaceRoot)}>
          {shownFolder(project.workspaceRoot)}
        </Row>
      );
    `,
  );

  rule.invalid("reports a folder as text", `export const a = <p>{project.workspaceRoot}</p>;`);
  rule.invalid(
    "reports a folder in a prop that is read",
    "export const a = <Row title={many ? `${title} · ${cell.project.workspaceRoot}` : title} />;",
  );
  rule.invalid(
    "reports a folder as a value of a message",
    "export const a = <Row aria-label={gt`Remove ${{ path: member.workspaceRoot }}`} />;",
  );
  rule.invalid(
    "reports a folder in the data of a row",
    `export const a = { secondary: [name, member.workspaceRoot].filter(Boolean).join(" · ") };`,
  );
  rule.invalid(
    "reports a folder's name",
    `export const a = { label: basename(member.workspaceRoot) };`,
  );
});
