import { expect, it } from "vite-plus/test";

import {
  CASK_PATH,
  FORMULA_PATH,
  renderPackageManifests,
  SCOOP_PATH,
} from "./mearcode-package-manifests.ts";

const version = "1.2.3-nightly.20260101.4";
const assets = [
  `t3-${version}-darwin-arm64.tar.gz`,
  `t3-${version}-linux-arm64.tar.gz`,
  `t3-${version}-linux-x64.tar.gz`,
  `t3-${version}-win32-x64.zip`,
  `MearCode-${version}-arm64.dmg`,
  `MearCode-${version}-x64.dmg`,
  "MearCode-Nightly-arm64.AppImage",
  "MearCode-Nightly-x86_64.AppImage",
];
const digest = (index: number) => index.toString(16).repeat(64);
const checksums = assets.map((asset, index) => `${digest(index)}  ${asset}\n`).join("");
const input = { repository: "owner/repo", tag: `v${version}`, checksums };

it("gives every asset its own checksum in the manifest that downloads it", () => {
  const manifests = renderPackageManifests(input);
  const formula = manifests.get(FORMULA_PATH) ?? "";
  const cask = manifests.get(CASK_PATH) ?? "";
  const scoop = JSON.parse(manifests.get(SCOOP_PATH) ?? "") as unknown;
  for (const [index, asset] of assets.slice(0, 3).entries()) {
    expect(formula.replace(/\n\s+/g, "\n")).toContain(
      `releases/download/v${version}/${asset}"\nsha256 "${digest(index)}"`,
    );
  }
  expect(cask).toContain(`arm:          "${digest(4)}"`);
  expect(cask).toContain(`intel:        "${digest(5)}"`);
  expect(cask).toContain(`arm64_linux:  "${digest(6)}"`);
  expect(cask).toContain(`x86_64_linux: "${digest(7)}"`);
  expect(scoop).toMatchObject({
    version,
    architecture: {
      "64bit": {
        url: `https://github.com/owner/repo/releases/download/v${version}/${assets[3]}`,
        hash: digest(3),
        extract_dir: `t3-${version}-win32-x64`,
      },
    },
  });
});

it("refuses a release that lacks an asset", () => {
  for (const missing of assets) {
    const partial = checksums
      .split("\n")
      .filter((line) => !line.endsWith(`  ${missing}`))
      .join("\n");
    expect(() => renderPackageManifests({ ...input, checksums: partial })).toThrow(missing);
  }
});

it("says in every manifest that MearCode is unofficial, and names only its own repository", () => {
  for (const content of renderPackageManifests(input).values()) {
    expect(content).toContain("not affiliated with, endorsed by or maintained by T3 Tools, Inc.");
    expect(content).not.toMatch(/pingdotgg|t3\.codes/);
  }
});
