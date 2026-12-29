// oxlint-disable effecttsgo/node-builtin-import -- Reads the committed release workflows and runs one step's script.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { fromYaml } from "@t3tools/shared/schemaYaml";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

const Concurrency = Schema.Struct({ group: Schema.String, queue: Schema.optional(Schema.String) });
const Workflow = Schema.Struct({
  on: Schema.Struct({
    workflow_dispatch: Schema.Struct({ inputs: Schema.Record(Schema.String, Schema.Unknown) }),
  }),
  concurrency: Concurrency,
  jobs: Schema.Record(
    Schema.String,
    Schema.Struct({
      "runs-on": Schema.optional(Schema.String),
      concurrency: Schema.optional(Concurrency),
      with: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
      steps: Schema.optional(
        Schema.Array(
          Schema.Struct({
            name: Schema.optional(Schema.String),
            run: Schema.optional(Schema.String),
          }),
        ),
      ),
    }),
  ),
});
const readWorkflow = (name: string) => {
  const path = NodePath.join(import.meta.dirname, "../.github/workflows", name);
  const text = NodeFS.readFileSync(path, "utf8");
  return { text, ...Schema.decodeSync(fromYaml(Workflow))(text) };
};
const release = readWorkflow("mearcode-release.yml");
const macos = readWorkflow("mearcode-release-macos.yml");

const packaged = [release, macos].flatMap(({ jobs }) =>
  Object.values(jobs).flatMap((job) => (job.with?.platform === undefined ? [] : [job.with])),
);
const packages = (jobs: typeof release.jobs) =>
  Object.values(jobs).flatMap((job) =>
    job.with?.platform === undefined ? [] : [`${job.with.platform}-${job.with.arch}`],
  );

it("gives every macOS and Windows build MearCode's own app id, not upstream's", () => {
  for (const build of packaged.filter(({ platform }) => platform !== "linux")) {
    expect(build.app_id).toBe("uk.mearman.mearcode");
  }
});

it("builds the bundle and every desktop job with T3 Connect's config", () => {
  for (const key of [
    "clerk_publishable_key",
    "clerk_jwt_template",
    "clerk_cli_oauth_client_id",
    "relay_url",
  ]) {
    for (const build of packaged) {
      expect(build[key]).toMatch(new RegExp(`needs\\.(?:preflight|plan)\\.outputs\\.${key} `));
    }
    expect(release.text).toContain(
      `T3CODE_${key.toUpperCase()}: \${{ needs.preflight.outputs.${key} }}`,
    );
  }
});

it("publishes without a macOS runner, and never holds the next release for one", () => {
  expect(packages(release.jobs)).toEqual(["linux-x64", "linux-arm64", "win-x64", "win-arm64"]);
  expect(packages(macos.jobs)).toEqual(["mac-arm64", "mac-x64"]);
  for (const job of Object.values(release.jobs)) {
    expect(String(job["runs-on"] ?? job.with?.runner)).not.toContain("macos");
  }
  expect(macos.concurrency.group).not.toBe(release.concurrency.group);
});

it("lets the two architectures change a release's checksums only in turn", () => {
  const groups = ["attach_arm64", "attach_x64"].map((name) => macos.jobs[name]?.concurrency);
  // Without queue: max, GitHub cancels a job that waits while another joins the queue.
  expect(groups[0]).toMatchObject({ queue: "max" });
  expect(groups[1]).toEqual(groups[0]);
  expect(macos.concurrency.queue).toBe("max");
});

const ref = "a".repeat(40);
it.each([
  ["the release it published", "true", ref, ["version=1.2.3", "bundle_run=7"]],
  ["no release it did not publish", "true", "b".repeat(40), undefined],
  ["no release that has no tag", "true", "", undefined],
  ["a dry run", "false", "", ["version=1.2.3", "bundle_run=7", `dry_run_ref=${ref}`]],
])("starts the macOS builds for %s", (_name, publish, tagged, inputs) => {
  const script = release.jobs.macos_assets?.steps?.at(-1)?.run ?? "";
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "mearcode-start-macos-"));
  try {
    const started = NodePath.join(root, "started");
    NodeFS.writeFileSync(
      NodePath.join(root, "gh"),
      '#!/bin/sh\nif [ "$1" = api ]; then echo "$TAGGED"; else printf "%s\\n" "$@" > "$STARTED"; fi\n',
      { mode: 0o755 },
    );
    NodeChildProcess.execFileSync("bash", ["-c", script], {
      stdio: "pipe",
      env: {
        PATH: `${root}:${process.env.PATH}`,
        STARTED: started,
        TAGGED: tagged,
        PUBLISH: publish,
        REF: ref,
        VERSION: "1.2.3",
        GITHUB_REPOSITORY: "owner/repo",
        GITHUB_REF_NAME: "main",
        GITHUB_RUN_ID: "7",
      },
    });
    const args = NodeFS.existsSync(started)
      ? NodeFS.readFileSync(started, "utf8").trim().split("\n")
      : undefined;
    expect(args?.filter((arg) => arg.includes("="))).toEqual(inputs);
    for (const input of inputs ?? []) {
      expect(Object.keys(macos.on.workflow_dispatch.inputs)).toContain(input.split("=")[0]);
    }
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});
