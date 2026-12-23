#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import -- Runs in the release workflow with Node alone, before any install.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

/**
 * Writes the in-repository Homebrew tap (Formula/, Casks/) and Scoop bucket (bucket/) for one
 * published fork release, from the release's SHA256SUMS.
 */

const UNOFFICIAL =
  "MearCode is an unofficial fork based on the T3 Code source code, not affiliated with, endorsed by or maintained by T3 Tools, Inc.";
// Homebrew limits a desc to 80 characters; the full statement is in the caveats and notes.
const SUMMARY = "Unofficial T3 Code fork for running coding agents on your own machines";

export const FORMULA_PATH = "Formula/mearcode.rb";
export const CASK_PATH = "Casks/mearcode-app.rb";
export const SCOOP_PATH = "bucket/mearcode.json";

export interface ReleaseInput {
  /** `owner/name` of the repository whose releases hold the assets. */
  readonly repository: string;
  /** Release tag, `v` followed by the version. */
  readonly tag: string;
  /** The release's `SHA256SUMS`: `<hex>  <asset name>` lines. */
  readonly checksums: string;
  /** Where `<tag>/<asset>` is downloaded from; defaults to the repository's GitHub releases. */
  readonly downloadBaseUrl?: string | undefined;
}

/** The manifests of a release, keyed by repository path. Throws if an asset has no checksum. */
export function renderPackageManifests(input: ReleaseInput): ReadonlyMap<string, string> {
  const version = input.tag.replace(/^v/, "");
  if (input.tag !== `v${version}` || version === "") {
    throw new Error(`Release tag ${input.tag} is not v<version>.`);
  }
  const digests = new Map(
    input.checksums
      .split("\n")
      .map((line) => /^([0-9a-f]{64}) [ *](.+)$/.exec(line))
      .filter((match) => match !== null)
      .map((match) => [match[2], match[1]] as const),
  );
  const sha = (asset: string): string => {
    const digest = digests.get(asset);
    if (digest === undefined) throw new Error(`SHA256SUMS of ${input.tag} has no ${asset}.`);
    return digest;
  };
  const homepage = `https://github.com/${input.repository}`;
  const base = input.downloadBaseUrl ?? `${homepage}/releases/download`;
  const cli = (target: string, extension = "tar.gz") => `t3-${version}-${target}.${extension}`;
  const cliUrl = (target: string, extension?: string) =>
    `${base}/${input.tag}/${cli(target, extension)}`;

  const formula = `# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "${SUMMARY}"
  homepage "${homepage}"
  version "${version}"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "${cliUrl("darwin-arm64")}"
      sha256 "${sha(cli("darwin-arm64"))}"
    end
    on_intel do
      url "${cliUrl("darwin-arm64")}"
      sha256 "${sha(cli("darwin-arm64"))}"
    end
  end

  on_linux do
    on_arm do
      url "${cliUrl("linux-arm64")}"
      sha256 "${sha(cli("linux-arm64"))}"
    end
    on_intel do
      url "${cliUrl("linux-x64")}"
      sha256 "${sha(cli("linux-x64"))}"
    end
  end

  def install
    libexec.install Dir["*"]
    # By absolute path, not a symlink: t3 looks for its helpers beside the path it was run as.
    (bin/"mearcode").write <<~SH
      #!/bin/sh
      exec "#{libexec}/t3" "$@"
    SH
    chmod 0755, bin/"mearcode"
  end

  def caveats
    <<~TEXT
      ${UNOFFICIAL}
      The command is mearcode. Update it with brew upgrade, not mearcode update.
    TEXT
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/mearcode --version")
  end
end
`;

  // Linux names its AppImage without the version so the app can replace it in place.
  const cask = `# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "${version}"
  sha256 arm:          "${sha(`MearCode-${version}-arm64.dmg`)}",
         intel:        "${sha(`MearCode-${version}-x64.dmg`)}",
         arm64_linux:  "${sha("MearCode-arm64.AppImage")}",
         x86_64_linux: "${sha("MearCode-x86_64.AppImage")}"

  on_macos do
    arch arm: "arm64", intel: "x64"

    url "${base}/v#{version}/MearCode-#{version}-#{arch}.dmg"

    depends_on macos: :ventura

    app "MearCode.app"
  end
  on_linux do
    arch arm: "arm64", intel: "x86_64"

    url "${base}/v#{version}/MearCode-#{arch}.AppImage"

    app_image "MearCode-#{arch}.AppImage", target: "MearCode.AppImage"
  end

  name "MearCode"
  desc "${SUMMARY}"
  homepage "${homepage}"

  livecheck do
    skip "Written from each release"
  end

  caveats <<~TEXT
    ${UNOFFICIAL}
    The macOS build is signed ad hoc and is not notarised: after the first blocked launch, allow it
    in System Settings > Privacy & Security. It cannot update itself; use brew upgrade.
  TEXT
end
`;

  const scoop = {
    "##": "Written by scripts/mearcode-package-manifests.ts; do not edit by hand.",
    version,
    description: SUMMARY,
    homepage,
    license: "MIT",
    notes: [
      UNOFFICIAL,
      "The command is mearcode. Update it with scoop update, not mearcode update.",
    ],
    architecture: {
      "64bit": {
        url: cliUrl("win32-x64", "zip"),
        hash: sha(cli("win32-x64", "zip")),
        extract_dir: `t3-${version}-win32-x64`,
      },
      arm64: {
        url: cliUrl("win32-arm64", "zip"),
        hash: sha(cli("win32-arm64", "zip")),
        extract_dir: `t3-${version}-win32-arm64`,
      },
    },
    bin: [["t3.exe", "mearcode"]],
  };

  return new Map([
    [FORMULA_PATH, formula],
    [CASK_PATH, cask],
    [SCOOP_PATH, `${JSON.stringify(scoop, null, 2)}\n`],
  ]);
}

if (import.meta.main) {
  const { values } = NodeUtil.parseArgs({
    options: {
      repository: { type: "string" },
      tag: { type: "string" },
      checksums: { type: "string" },
      "download-base-url": { type: "string" },
      root: { type: "string", default: NodePath.resolve(import.meta.dirname, "..") },
    },
  });
  const { repository, tag, checksums, root } = values;
  if (repository === undefined || tag === undefined || checksums === undefined) {
    throw new Error("--repository, --tag and --checksums are required.");
  }
  const manifests = renderPackageManifests({
    repository,
    tag,
    checksums: NodeFS.readFileSync(checksums, "utf8"),
    downloadBaseUrl: values["download-base-url"],
  });
  for (const [path, content] of manifests) {
    const target = NodePath.join(root, path);
    NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
    NodeFS.writeFileSync(target, content);
  }
}
