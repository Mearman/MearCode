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

it("builds the bundle and every desktop job with T3 Connect's config", () => {
  const jobs = workflow.split(/\n(?= {2}[a-z_0-9]+:\n)/);
  const packaged = jobs.filter((job) => /platform: (?:mac|linux|win)\n/.test(job));
  expect(packaged.length).toBeGreaterThan(0);
  for (const key of [
    "clerk_publishable_key",
    "clerk_jwt_template",
    "clerk_cli_oauth_client_id",
    "relay_url",
  ]) {
    for (const job of packaged) {
      expect(job).toContain(`${key}: \${{ needs.preflight.outputs.${key} }}`);
    }
    expect(workflow).toContain(
      `T3CODE_${key.toUpperCase()}: \${{ needs.preflight.outputs.${key} }}`,
    );
  }
});
