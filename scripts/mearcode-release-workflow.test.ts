// oxlint-disable effecttsgo/node-builtin-import -- Reads the committed release workflow from disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { expect, it } from "vite-plus/test";

const workflow = NodeFS.readFileSync(
  NodePath.join(import.meta.dirname, "../.github/workflows/mearcode-release.yml"),
  "utf8",
);

it("gives every macOS and Windows build MearCode's own app id, not upstream's", () => {
  const jobs = workflow.split(/\n(?= {2}[a-z_0-9]+:\n)/);
  const packaged = jobs.filter((job) => /platform: (?:mac|win)\n/.test(job));
  expect(packaged.length).toBeGreaterThan(0);
  for (const job of packaged) {
    expect(job).toContain("app_id: uk.mearman.mearcode");
  }
});
