#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import -- Runs in the release workflow with Node alone, before any install.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

/**
 * Writes the in-repository Homebrew tap (Formula/, Casks/) and Scoop bucket (bucket/) from the
 * fork's published releases. Each platform names the newest release that has its files, because a
 * release's macOS files are added after it is published.
 */

const UNOFFICIAL =
  "MearCode is an unofficial fork based on the T3 Code source code, not affiliated with, endorsed by or maintained by T3 Tools, Inc.";
// Homebrew limits a desc to 80 characters; the full statement is in the caveats and notes.
const SUMMARY = "Unofficial T3 Code fork for running coding agents on your own machines";

export const FORMULA_PATH = "Formula/mearcode.rb";
export const CASK_PATH = "Casks/mearcode-app.rb";
export const SCOOP_PATH = "bucket/mearcode.json";

/** A release as GitHub's REST API lists it. */
export interface ListedRelease {
  readonly tag_name: string;
  readonly draft: boolean;
  readonly assets: ReadonlyArray<{
    readonly name: string;
    readonly state: string;
    /** `sha256:<hex>`, which GitHub computes from the uploaded bytes. */
    readonly digest: string | null;
  }>;
}

export interface ManifestInput {
  /** `owner/name` of the repository whose releases hold the assets. */
  readonly repository: string;
  readonly releases: ReadonlyArray<ListedRelease>;
  /** Where `<tag>/<asset>` is downloaded from; defaults to the repository's GitHub releases. */
  readonly downloadBaseUrl?: string | undefined;
}

const cli = (version: string, target: string, extension = "tar.gz") =>
  `t3-${version}-${target}.${extension}`;

/** The manifests, keyed by repository path. Throws if no release has the files a platform needs. */
export function renderPackageManifests(input: ManifestInput): ReadonlyMap<string, string> {
  const newestFirst = input.releases
    .filter(({ draft, tag_name }) => !draft && /^v\d+\.\d+\.\d+$/.test(tag_name))
    .map(({ tag_name, assets }) => ({
      version: tag_name.slice(1),
      digests: new Map(
        assets.flatMap(({ name, state, digest }) => {
          const hex = /^sha256:([0-9a-f]{64})$/.exec(digest ?? "")?.[1];
          return state === "uploaded" && hex !== undefined ? [[name, hex] as const] : [];
        }),
      ),
    }))
    .toSorted((a, b) => b.version.localeCompare(a.version, "en", { numeric: true }));

  /** The newest release holding every file `names` gives for its version. */
  const newestWith = (...names: ReadonlyArray<(version: string) => string>) => {
    const release = newestFirst.find(({ version, digests }) =>
      names.every((name) => digests.has(name(version))),
    );
    if (release === undefined) {
      throw new Error(
        `No published release has ${names.map((name) => name("<version>")).join(" and ")}.`,
      );
    }
    const { version, digests } = release;
    return { version, sha: (name: (version: string) => string) => digests.get(name(version)) };
  };

  const darwinCli = (version: string) => cli(version, "darwin-arm64");
  const linuxArmCli = (version: string) => cli(version, "linux-arm64");
  const linuxIntelCli = (version: string) => cli(version, "linux-x64");
  const windowsArmCli = (version: string) => cli(version, "win32-arm64", "zip");
  const windowsIntelCli = (version: string) => cli(version, "win32-x64", "zip");
  const armDmg = (version: string) => `MearCode-${version}-arm64.dmg`;
  const intelDmg = (version: string) => `MearCode-${version}-x64.dmg`;
  // Linux names its AppImage without the version so the app can replace it in place.
  const armAppImage = () => "MearCode-arm64.AppImage";
  const intelAppImage = () => "MearCode-x86_64.AppImage";

  const macCli = newestWith(darwinCli);
  const linuxCli = newestWith(linuxArmCli, linuxIntelCli);
  const windowsCli = newestWith(windowsArmCli, windowsIntelCli);
  const armMacApp = newestWith(armDmg);
  const intelMacApp = newestWith(intelDmg);
  const linuxApp = newestWith(armAppImage, intelAppImage);

  const homepage = `https://github.com/${input.repository}`;
  const base = input.downloadBaseUrl ?? `${homepage}/releases/download`;
  const url = (version: string, name: (version: string) => string) =>
    `${base}/v${version}/${name(version)}`;

  const formula = `# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "${SUMMARY}"
  homepage "${homepage}"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      version "${macCli.version}"
      url "${url(macCli.version, darwinCli)}"
      sha256 "${macCli.sha(darwinCli)}"
    end
    on_intel do
      version "${macCli.version}"
      url "${url(macCli.version, darwinCli)}"
      sha256 "${macCli.sha(darwinCli)}"
    end
  end

  on_linux do
    on_arm do
      version "${linuxCli.version}"
      url "${url(linuxCli.version, linuxArmCli)}"
      sha256 "${linuxCli.sha(linuxArmCli)}"
    end
    on_intel do
      version "${linuxCli.version}"
      url "${url(linuxCli.version, linuxIntelCli)}"
      sha256 "${linuxCli.sha(linuxIntelCli)}"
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

  const cask = `# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  on_macos do
    arch arm: "arm64", intel: "x64"

    on_arm do
      version "${armMacApp.version}"
      sha256 "${armMacApp.sha(armDmg)}"
    end
    on_intel do
      version "${intelMacApp.version}"
      sha256 "${intelMacApp.sha(intelDmg)}"
    end

    url "${base}/v#{version}/MearCode-#{version}-#{arch}.dmg"

    depends_on macos: :ventura

    app "MearCode.app"
  end
  on_linux do
    arch arm: "arm64", intel: "x86_64"

    version "${linuxApp.version}"
    sha256 arm64_linux:  "${linuxApp.sha(armAppImage)}",
           x86_64_linux: "${linuxApp.sha(intelAppImage)}"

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
    version: windowsCli.version,
    description: SUMMARY,
    homepage,
    license: "MIT",
    notes: [
      UNOFFICIAL,
      "The command is mearcode. Update it with scoop update, not mearcode update.",
    ],
    architecture: {
      "64bit": {
        url: url(windowsCli.version, windowsIntelCli),
        hash: windowsCli.sha(windowsIntelCli),
        extract_dir: `t3-${windowsCli.version}-win32-x64`,
      },
      arm64: {
        url: url(windowsCli.version, windowsArmCli),
        hash: windowsCli.sha(windowsArmCli),
        extract_dir: `t3-${windowsCli.version}-win32-arm64`,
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
      // One release per line, as `gh api --paginate --jq '.[]'` prints them.
      releases: { type: "string" },
      "download-base-url": { type: "string" },
      root: { type: "string", default: NodePath.resolve(import.meta.dirname, "..") },
    },
  });
  const { repository, releases, root } = values;
  if (repository === undefined || releases === undefined) {
    throw new Error("--repository and --releases are required.");
  }
  const manifests = renderPackageManifests({
    repository,
    releases: NodeFS.readFileSync(releases, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as ListedRelease), // GitHub's documented response shape.
    downloadBaseUrl: values["download-base-url"],
  });
  for (const [path, content] of manifests) {
    const target = NodePath.join(root, path);
    NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
    NodeFS.writeFileSync(target, content);
  }
}
