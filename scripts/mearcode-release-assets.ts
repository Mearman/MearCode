#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- Runs in the release workflow with Node alone, before any install.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

/**
 * Adds platform files to a release that mearcode-release.yml published without them. It only ever adds
 * files to the release of its own version: which release is the latest, and every file already
 * published, stay as they are, so it can run late, twice, or after a newer release.
 */

const ARCHES = ["arm64", "x64"] as const;
type Arch = (typeof ARCHES)[number];
const PLATFORMS = [...ARCHES, "android"] as const;
type Platform = (typeof PLATFORMS)[number];

const CHECKSUMS = "SHA256SUMS";
// GitHub cannot replace a release file in place. The new checksums are uploaded under one name and
// swapped in by two renames, the only moment the file is missing.
const NEXT_CHECKSUMS = `${CHECKSUMS}.next`;
const PREVIOUS_CHECKSUMS = `${CHECKSUMS}.previous`;

interface Asset {
  readonly id: number;
  readonly name: string;
  readonly state: string;
  /** `sha256:<hex>`, which GitHub computes from the uploaded bytes. */
  readonly digest: string | null;
}

interface Release {
  readonly upload_url: string;
  readonly assets: ReadonlyArray<Asset>;
}

interface Target {
  /** GitHub's REST API, such as `https://api.github.com`. */
  readonly apiUrl: string;
  readonly token: string;
  /** `owner/name` of the repository that holds the release. */
  readonly repository: string;
  readonly version: string;
}

/** The files one architecture adds. There is no Intel CLI archive. */
export function macAssetNames(version: string, arch: Arch): ReadonlyArray<string> {
  return [
    `MearCode-${version}-${arch}.dmg`,
    `MearCode-${version}-${arch}.zip`,
    // Last, because `mearcode update` offers a release once this is there.
    ...(arch === "arm64" ? [`t3-${version}-darwin-arm64.tar.gz`] : []),
  ];
}

/** The files a deferred platform build publishes. */
export function platformAssetNames(version: string, platform: Platform): ReadonlyArray<string> {
  return platform === "android"
    ? [`MearCode-${version}-android.apk`]
    : macAssetNames(version, platform);
}

const isUploaded = (asset: Asset) => asset.state === "uploaded";

/** `SHA256SUMS` for a release: a line for every published file, from the digests GitHub computed. */
function renderChecksums(release: Release): string {
  return release.assets
    .filter((asset) => isUploaded(asset) && !asset.name.startsWith(CHECKSUMS))
    .map(({ name, digest }) => {
      const hex = /^sha256:([0-9a-f]{64})$/.exec(digest ?? "")?.[1];
      if (hex === undefined) throw new Error(`GitHub has no SHA-256 digest for ${name}.`);
      return { name, line: `${hex}  ${name}\n` };
    })
    .toSorted((a, b) => (a.name < b.name ? -1 : 1))
    .map(({ line }) => line)
    .join("");
}

function github({ apiUrl, token, repository, version }: Target) {
  const request = async (method: string, url: string, init: RequestInit = {}) => {
    const response = await fetch(url, {
      ...init,
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        ...init.headers,
      },
    });
    if (!response.ok) {
      throw new Error(`${method} ${url} returned ${response.status}: ${await response.text()}`);
    }
    return response;
  };
  const repo = `${apiUrl}/repos/${repository}`;
  const assetUrl = (asset: Asset) => `${repo}/releases/assets/${asset.id}`;

  return {
    /** The commit the version's tag names. */
    commit: async () => {
      const response = await request("GET", `${repo}/commits/v${version}`);
      return ((await response.json()) as { readonly sha: string }).sha; // GitHub's documented shape.
    },
    /** The version's published release; GitHub answers 404 for a draft. */
    release: async () => {
      const response = await request("GET", `${repo}/releases/tags/v${version}`);
      return (await response.json()) as Release; // GitHub's documented shape.
    },
    text: async (asset: Asset) => {
      const headers = { Accept: "application/octet-stream" };
      return (await request("GET", assetUrl(asset), { headers })).text();
    },
    remove: (asset: Asset) => request("DELETE", assetUrl(asset)),
    rename: (asset: Asset, name: string) =>
      request("PATCH", assetUrl(asset), { body: JSON.stringify({ name }) }),
    upload: async (release: Release, name: string, body: Blob) => {
      const url = `${release.upload_url.replace(/\{.*$/, "")}?name=${encodeURIComponent(name)}`;
      const headers = { "Content-Type": "application/octet-stream" };
      const response = await request("POST", url, { headers, body });
      return (await response.json()) as Asset; // GitHub's documented shape.
    },
  };
}
type GitHub = ReturnType<typeof github>;

const named = (release: Release, name: string) =>
  release.assets.find((asset) => asset.name === name);

/** What the release's checksums say now, also when an earlier run stopped halfway through a swap. */
const publishedChecksums = async (api: GitHub, release: Release) => {
  const asset = named(release, CHECKSUMS) ?? named(release, PREVIOUS_CHECKSUMS);
  if (asset === undefined) throw new Error(`The release has no ${CHECKSUMS}.`);
  return api.text(asset);
};

const checksumLines = (checksums: string) => checksums.split("\n").filter(Boolean);

/** The architectures the release still lacks, and the commit to build them from. */
export async function missingMacBuilds(target: Target) {
  const api = github(target);
  const release = await api.release();
  const listed = new Set(
    checksumLines(await publishedChecksums(api, release)).map((line) => line.slice(66)),
  );
  return {
    ref: await api.commit(),
    missing: ARCHES.filter((arch) =>
      macAssetNames(target.version, arch).some((name) => !listed.has(name)),
    ),
  };
}

/** Makes `SHA256SUMS` list every published file, and never contradict one. */
async function publishChecksums(api: GitHub) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const release = await api.release();
    const published = await publishedChecksums(api, release);
    const checksums = renderChecksums(release);
    const lines = new Set(checksumLines(checksums));
    const contradicted = checksumLines(published).filter((line) => !lines.has(line));
    if (contradicted.length > 0) {
      throw new Error(
        `Published files changed since ${CHECKSUMS} was written:\n${contradicted.join("\n")}`,
      );
    }

    const current = named(release, CHECKSUMS);
    for (const name of [NEXT_CHECKSUMS, ...(current === undefined ? [] : [PREVIOUS_CHECKSUMS])]) {
      const leftover = named(release, name);
      if (leftover !== undefined) await api.remove(leftover);
    }
    if (current !== undefined && published === checksums) return;

    const next = await api.upload(release, NEXT_CHECKSUMS, new Blob([checksums]));
    if (current !== undefined) await api.rename(current, PREVIOUS_CHECKSUMS);
    try {
      await api.rename(next, CHECKSUMS);
    } catch (error) {
      if (current !== undefined) await api.rename(current, CHECKSUMS);
      throw error;
    }
    // Round again to delete the old file, and to pick up any file published in the meantime.
  }
  throw new Error(`${CHECKSUMS} did not settle. Run this again.`);
}

/** Uploads a platform's files from `directory`, then lists them in the release's checksums. */
export async function attachPlatformAssets(
  target: Target,
  {
    platform,
    ref,
    directory,
  }: { readonly platform: Platform; readonly ref: string; readonly directory: string },
) {
  const api = github(target);
  const commit = await api.commit();
  if (commit !== ref) {
    throw new Error(`v${target.version} is ${commit}, but these files were built from ${ref}.`);
  }
  const release = await api.release();
  for (const name of platformAssetNames(target.version, platform)) {
    const existing = named(release, name);
    if (existing !== undefined && isUploaded(existing)) {
      process.stdout.write(`${name} is already published.\n`);
      continue;
    }
    // An upload that broke off leaves its name taken.
    if (existing !== undefined) await api.remove(existing);
    const file = await NodeFS.openAsBlob(NodePath.join(directory, name));
    const hash = NodeCrypto.createHash("sha256");
    for await (const chunk of file.stream()) hash.update(chunk);
    const digest = `sha256:${hash.digest("hex")}`;
    const uploaded = await api.upload(release, name, file);
    if (uploaded.digest !== digest) {
      await api.remove(uploaded);
      throw new Error(`GitHub received ${name} as ${uploaded.digest}, not ${digest}.`);
    }
    process.stdout.write(`Published ${name}.\n`);
  }
  await publishChecksums(api);
}

if (import.meta.main) {
  const { values, positionals } = NodeUtil.parseArgs({
    allowPositionals: true,
    options: {
      version: { type: "string" },
      platform: { type: "string" },
      ref: { type: "string" },
      directory: { type: "string" },
    },
  });
  const required = (name: string, value: string | undefined) => {
    if (value === undefined || value === "") throw new Error(`${name} is required.`);
    return value;
  };
  const version = required("--version", values.version);
  const target = () => ({
    apiUrl: process.env.GITHUB_API_URL ?? "https://api.github.com",
    token: required("GH_TOKEN", process.env.GH_TOKEN),
    repository: required("GITHUB_REPOSITORY", process.env.GITHUB_REPOSITORY),
    version,
  });
  const [command] = positionals;
  if (command === "plan") {
    const { ref, missing } = await missingMacBuilds(target());
    process.stdout.write(`ref=${ref}\n`);
    for (const arch of ARCHES) process.stdout.write(`${arch}=${missing.includes(arch)}\n`);
  } else {
    const platform = PLATFORMS.find((candidate) => candidate === values.platform);
    if (platform === undefined) throw new Error(`--platform must be ${PLATFORMS.join(", ")}.`);
    const directory = required("--directory", values.directory);
    const absent = platformAssetNames(version, platform).filter(
      (name) => !NodeFS.existsSync(NodePath.join(directory, name)),
    );
    if (absent.length > 0) throw new Error(`The build made no ${absent.join(", ")}.`);
    if (command === "attach") {
      await attachPlatformAssets(target(), {
        platform,
        ref: required("--ref", values.ref),
        directory,
      });
    } else if (command !== "check") {
      throw new Error(
        "Usage: mearcode-release-assets.ts plan|check|attach --version <version> ...",
      );
    }
  }
}
