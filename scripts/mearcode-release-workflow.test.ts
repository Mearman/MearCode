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
            env: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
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
const android = readWorkflow("mearcode-release-android.yml");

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

it("lets Android and macOS change a release's checksums only in turn", () => {
  const groups = ["attach_arm64", "attach_x64"].map((name) => macos.jobs[name]?.concurrency);
  // Without queue: max, GitHub cancels a job that waits while another joins the queue.
  expect(groups[0]).toMatchObject({ queue: "max" });
  expect(groups[1]).toEqual(groups[0]);
  expect(android.jobs.attach?.concurrency).toEqual(groups[0]);
  expect(macos.concurrency.queue).toBe("max");
});

const ref = "a".repeat(40);
it.each([
  ["the release it published", "true", ref, ["version=1.2.3", "bundle_run=7"]],
  ["no release it did not publish", "true", "b".repeat(40), undefined],
  ["no release that has no tag", "true", "", undefined],
  ["a dry run", "false", "", ["version=1.2.3", "bundle_run=7", `dry_run_ref=${ref}`]],
])("starts the platform builds for %s", (_name, publish, tagged, inputs) => {
  const script = release.jobs.deferred_assets?.steps?.at(-1)?.run ?? "";
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "mearcode-start-macos-"));
  try {
    const started = NodePath.join(root, "started");
    NodeFS.writeFileSync(
      NodePath.join(root, "gh"),
      '#!/bin/sh\nif [ "$1" = api ]; then echo "$TAGGED"; else printf "%s\\n" "$@" > "$STARTED"; fi\n',
      { mode: 0o755 },
    );
    for (const [platform, workflow] of [
      ["macos", macos],
      ["android", android],
    ] as const) {
      NodeChildProcess.execFileSync("bash", ["-c", script], {
        stdio: "pipe",
        env: {
          PATH: `${root}:${process.env.PATH}`,
          STARTED: started,
          TAGGED: tagged,
          PLATFORM: platform,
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
      const expected = inputs?.filter(
        (input) => platform === "macos" || !input.startsWith("bundle_run="),
      );
      expect(args?.filter((arg) => arg.includes("="))).toEqual(expected);
      if (expected !== undefined) {
        expect(args).toContain(`mearcode-release-${platform}.yml`);
        NodeFS.unlinkSync(started);
      }
      for (const input of expected ?? []) {
        expect(Object.keys(workflow.on.workflow_dispatch.inputs)).toContain(input.split("=")[0]);
      }
    }
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it.each([
  ["0.0.0", 1],
  ["1.2.999", 1003000],
  ["1.3.0", 1003001],
  ["1.999.999", 2000000],
  ["2.0.0", 2000001],
  ["1.1000.0", undefined],
  ["2100.0.0", undefined],
])("derives a stable version code for %s", (version, code) => {
  const script =
    android.jobs.build?.steps?.find(({ name }) => name?.includes("Android version"))?.run ?? "";
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "mearcode-android-version-"));
  try {
    const output = NodePath.join(root, "output");
    const result = NodeChildProcess.spawnSync("bash", ["-c", script], {
      env: { VERSION: version, DRY_RUN_REF: ref, GITHUB_OUTPUT: output },
    });
    if (code === undefined) {
      expect(result.status).toBe(1);
      expect(NodeFS.existsSync(output)).toBe(false);
    } else {
      expect(result.status).toBe(0);
      expect(NodeFS.readFileSync(output, "utf8")).toContain(`version-code=${code}\n`);
    }
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

const privateCertificate = "c7ce3846209e0f40725462539b39bfd73bea900421a87b515acd2bb409822ce0";
const debugCertificate = "fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c";
const androidStep = (name: string) => {
  const step = android.jobs.build?.steps?.find((candidate) => candidate.name === name);
  if (step?.run === undefined) throw new Error(`The Android build has no script "${name}".`);
  return { run: step.run, env: step.env };
};

it.each([
  ["true", "true", 0],
  ["false", "true", 1],
  ["true", "false", 1],
])("needs the keystore (%s) and its password (%s) to build an APK", (keystore, password, code) => {
  const { run } = androidStep("Require the signing key");
  const result = NodeChildProcess.spawnSync("bash", ["-c", run], {
    env: { HAS_KEYSTORE: keystore, HAS_PASSWORD: password },
  });
  expect(result.status).toBe(code);
});

it.each([
  ["its own key", privateCertificate, 0],
  ["any other key", debugCertificate, 1],
])("decides whether to publish an APK signed with %s", (_name, certificate, code) => {
  const { run, env } = androidStep("Check the APK identity and stage the file");
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "mearcode-android-signer-"));
  try {
    const tools = NodePath.join(root, "build-tools/1.0.0");
    NodeFS.mkdirSync(tools, { recursive: true });
    const tool = (name: string, output: string) =>
      NodeFS.writeFileSync(NodePath.join(tools, name), `#!/bin/sh\ncat <<'END'\n${output}\nEND\n`, {
        mode: 0o755,
      });
    tool(
      "aapt2",
      "package: name='uk.mearman.mearcode' versionCode='1002004' versionName='1.2.3'\napplication-label:'MearCode'",
    );
    tool("apksigner", `Signer #1 certificate SHA-256 digest: ${certificate}`);
    const apk = NodePath.join(root, "app-release.apk");
    NodeFS.writeFileSync(apk, "apk");
    const result = NodeChildProcess.spawnSync("bash", ["-c", run], {
      env: {
        PATH: process.env.PATH,
        ANDROID_HOME: root,
        RUNNER_TEMP: root,
        APK: apk,
        ASSET: "MearCode-1.2.3-android.apk",
        CERTIFICATE_SHA256: String(env?.CERTIFICATE_SHA256),
        VERSION: "1.2.3",
        VERSION_CODE: "1002004",
      },
    });
    expect(result.status).toBe(code);
    const staged = NodePath.join(root, "android-assets/MearCode-1.2.3-android.apk");
    expect(NodeFS.existsSync(staged)).toBe(code === 0);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("tells people the certificate fingerprint that the Android job checks", () => {
  const guide = NodeFS.readFileSync(
    NodePath.join(import.meta.dirname, "../docs/user/install.md"),
    "utf8",
  );
  const { env } = androidStep("Check the APK identity and stage the file");
  expect(guide).toContain(`\`${String(env?.CERTIFICATE_SHA256)}\``);
});
