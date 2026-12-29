// oxlint-disable effecttsgo/node-builtin-import -- Pushes to a real git repository in a temporary directory.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "vite-plus/test";

import {
  CASK_PATH,
  FORMULA_PATH,
  type ListedRelease,
  renderPackageManifests,
  SCOOP_PATH,
} from "./mearcode-package-manifests.ts";

const version = "1.2.3";
const macAssets = (of: string) => [
  `t3-${of}-darwin-arm64.tar.gz`,
  `MearCode-${of}-arm64.dmg`,
  `MearCode-${of}-x64.dmg`,
];
const otherAssets = (of: string) => [
  `t3-${of}-linux-arm64.tar.gz`,
  `t3-${of}-linux-x64.tar.gz`,
  `t3-${of}-win32-x64.zip`,
  `t3-${of}-win32-arm64.zip`,
  "MearCode-arm64.AppImage",
  "MearCode-x86_64.AppImage",
];
/** A different digest for every file of every release. */
const digest = (of: string, asset: string) =>
  Buffer.from(`${of}/${asset}`).toString("hex").padStart(64, "0").slice(-64);
const release = (of: string, assets: ReadonlyArray<string>): ListedRelease => ({
  tag_name: `v${of}`,
  draft: false,
  assets: assets.map((name) => ({
    name,
    state: "uploaded",
    digest: `sha256:${digest(of, name)}`,
  })),
});
const complete = (of: string) => release(of, [...otherAssets(of), ...macAssets(of)]);
const render = (...releases: ReadonlyArray<ListedRelease>) => {
  const manifests = renderPackageManifests({ repository: "owner/repo", releases });
  const text = (path: string) => (manifests.get(path) ?? "").replace(/\n\s+/g, "\n");
  return {
    formula: text(FORMULA_PATH),
    cask: text(CASK_PATH),
    scoop: JSON.parse(manifests.get(SCOOP_PATH) ?? "") as unknown,
  };
};
const download = (of: string, asset: string) =>
  `version "${of}"\nurl "https://github.com/owner/repo/releases/download/v${of}/${asset}"\nsha256 "${digest(of, asset)}"`;

it("gives every asset its own checksum in the manifest that downloads it", () => {
  const { formula, cask, scoop } = render(complete(version));
  for (const target of ["darwin-arm64", "linux-arm64", "linux-x64"]) {
    expect(formula).toContain(download(version, `t3-${version}-${target}.tar.gz`));
  }
  for (const [system, arch] of [
    ["on_arm", "arm64"],
    ["on_intel", "x64"],
  ]) {
    const dmg = digest(version, `MearCode-${version}-${arch}.dmg`);
    expect(cask).toContain(`${system} do\nversion "${version}"\nsha256 "${dmg}"`);
  }
  expect(cask).toContain(`arm64_linux:  "${digest(version, "MearCode-arm64.AppImage")}"`);
  expect(cask).toContain(`x86_64_linux: "${digest(version, "MearCode-x86_64.AppImage")}"`);
  expect(scoop).toMatchObject({
    version,
    architecture: {
      "64bit": {
        url: `https://github.com/owner/repo/releases/download/v${version}/t3-${version}-win32-x64.zip`,
        hash: digest(version, `t3-${version}-win32-x64.zip`),
        extract_dir: `t3-${version}-win32-x64`,
      },
    },
  });
});

it("moves each platform on as soon as a release has that platform's files", () => {
  const next = "1.10.0";
  const waiting = render(complete(version), release(next, otherAssets(next)));
  expect(waiting.scoop).toMatchObject({ version: next });
  expect(waiting.formula).toContain(download(next, `t3-${next}-linux-x64.tar.gz`));
  expect(waiting.formula).toContain(download(version, `t3-${version}-darwin-arm64.tar.gz`));

  const intel = `MearCode-${next}-x64.dmg`;
  const { cask } = render(complete(version), release(next, [...otherAssets(next), intel]));
  expect(cask).toContain(`on_intel do\nversion "${next}"\nsha256 "${digest(next, intel)}"`);
  expect(cask).toContain(`on_arm do\nversion "${version}"`);
});

it("never goes back to an older release, whatever order they are listed in", () => {
  const newest = render(complete("1.10.0"));
  expect(render(complete("1.9.0"), complete("1.10.0"))).toEqual(newest);
  expect(render(complete("1.10.0"), complete("1.9.0"))).toEqual(newest);
});

it("ignores drafts, other tags and files that are still uploading", () => {
  const next = complete("2.0.0");
  const uploading = next.assets.map((asset) => ({ ...asset, state: "starter", digest: null }));
  expect(
    render(
      complete(version),
      { ...next, draft: true },
      { ...next, tag_name: "v2.0.0-preview.1" },
      { ...next, assets: uploading },
    ),
  ).toEqual(render(complete(version)));
});

it("refuses releases that lack an asset", () => {
  for (const missing of [...otherAssets(version), ...macAssets(version)]) {
    const { assets, ...rest } = complete(version);
    const partial = { ...rest, assets: assets.filter(({ name }) => name !== missing) };
    expect(() => render(partial)).toThrow(missing.replace(version, "<version>"));
  }
});

it("says in every manifest that MearCode is unofficial, and names only its own repository", () => {
  const input = { repository: "owner/repo", releases: [complete(version)] };
  for (const content of renderPackageManifests(input).values()) {
    expect(content).toContain("not affiliated with, endorsed by or maintained by T3 Tools, Inc.");
    expect(content).not.toMatch(/pingdotgg|t3\.codes/);
  }
});

it("pushes the newest manifests when another run pushes first", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "mearcode-push-manifests-"));
  const scripts = ["mearcode-package-manifests.ts", "mearcode-push-package-manifests.sh"];
  const checkout = NodePath.join(root, "checkout");
  const rival = NodePath.join(root, "rival");
  const bin = NodePath.join(root, "bin");
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    TMPDIR: root,
    ROOT: root,
    GITHUB_REPOSITORY: "owner/repo",
    GIT_CONFIG_GLOBAL: NodeOS.devNull,
    GIT_CONFIG_SYSTEM: NodeOS.devNull,
  };
  const run = (cwd: string, command: string, ...args: ReadonlyArray<string>) =>
    NodeChildProcess.execFileSync(command, args, { cwd, env, encoding: "utf8", stdio: "pipe" });
  const listing = (...releases: ReadonlyArray<ListedRelease>) =>
    releases.map((each) => `${JSON.stringify(each)}\n`).join("");
  try {
    run(root, "git", "init", "--quiet", "--bare", "--initial-branch=main", "origin.git");
    run(root, "git", "clone", "--quiet", "origin.git", checkout);
    NodeFS.mkdirSync(NodePath.join(checkout, "scripts"));
    for (const script of scripts) {
      NodeFS.copyFileSync(
        NodePath.join(import.meta.dirname, script),
        NodePath.join(checkout, "scripts", script),
      );
    }
    run(checkout, "git", "switch", "--quiet", "-C", "main");
    run(checkout, "git", "add", "scripts");
    const identity = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
    run(checkout, "git", ...identity, "commit", "--quiet", "-m", "scripts");
    run(checkout, "git", "push", "--quiet", "origin", "main");
    run(root, "git", "clone", "--quiet", "origin.git", rival);

    // The first listing is read before v1.10.0 exists. By the time it returns, another run has
    // seen v1.10.0 and pushed manifests for it.
    NodeFS.writeFileSync(NodePath.join(root, "older"), listing(complete(version)));
    NodeFS.writeFileSync(
      NodePath.join(root, "newer"),
      listing(complete("1.10.0"), complete(version)),
    );
    NodeFS.mkdirSync(bin);
    NodeFS.writeFileSync(
      NodePath.join(bin, "gh"),
      `#!/usr/bin/env bash
set -euo pipefail
if [[ -e "$ROOT/raced" ]]; then cat "$ROOT/newer"; exit; fi
touch "$ROOT/raced"
(cd "$ROOT/rival" && bash scripts/mearcode-push-package-manifests.sh) > /dev/null
cat "$ROOT/older"
`,
      { mode: 0o755 },
    );
    run(checkout, "bash", "scripts/mearcode-push-package-manifests.sh");

    expect(run(checkout, "git", "show", `origin/main:${SCOOP_PATH}`)).toContain('"1.10.0"');
    const history = run(root, "git", "-C", "origin.git", "log", "--format=%s", "main").trim();
    expect(history.split("\n")).toEqual(["chore: update the package manifests", "scripts"]);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});
