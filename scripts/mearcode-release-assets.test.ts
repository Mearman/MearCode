// oxlint-disable effecttsgo/node-builtin-import -- Serves GitHub's release API from a local HTTP server.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, beforeEach, expect, it } from "vite-plus/test";

import {
  attachPlatformAssets,
  macAssetNames,
  missingMacBuilds,
  platformAssetNames,
} from "./mearcode-release-assets.ts";

const version = "1.2.3";
const ref = "a".repeat(40);
const sha256 = (content: string) => NodeCrypto.createHash("sha256").update(content).digest("hex");

interface FakeAsset {
  readonly id: number;
  name: string;
  readonly state: string;
  readonly content: string;
}

/** The parts of GitHub's release API the script uses, with its unique-name rule. */
class FakeGitHub {
  commit = ref;
  assets: Array<FakeAsset> = [];
  writes: Array<string> = [];
  /** The write that fails instead of happening, counted from 0. */
  failAt = -1;
  /** Every state the checksums were in that a client could have read. */
  checksumsSeen: Array<string | undefined> = [];
  readonly server = NodeHttp.createServer((request, response) => {
    const chunks: Array<Buffer> = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const { status, body } = this.answer(request, Buffer.concat(chunks).toString());
      response.writeHead(status).end(body);
    });
  });

  get url() {
    const address = this.server.address();
    if (address === null || typeof address === "string") throw new Error("Expected a TCP listener");
    return `http://127.0.0.1:${address.port}`;
  }

  add(name: string, content: string, state = "uploaded") {
    const asset = { id: this.assets.length + 1000 * this.writes.length + 1, name, state, content };
    this.assets.push(asset);
    return asset;
  }

  read(name: string) {
    return this.assets.find((asset) => asset.name === name)?.content;
  }

  private describe({ id, name, state, content }: FakeAsset) {
    return { id, name, state, digest: state === "uploaded" ? `sha256:${sha256(content)}` : null };
  }

  private answer(request: NodeHttp.IncomingMessage, body: string) {
    const url = new URL(request.url ?? "/", "http://fixture");
    const json = (value: unknown) => ({ status: 200, body: JSON.stringify(value) });
    const asset = this.assets.find(({ id }) => url.pathname === `/repos/o/r/releases/assets/${id}`);
    if (request.method === "GET") {
      if (url.pathname === `/repos/o/r/commits/v${version}`) return json({ sha: this.commit });
      if (url.pathname === `/repos/o/r/releases/tags/v${version}`) {
        return json({
          upload_url: `${this.url}/upload{?name,label}`,
          assets: this.assets.map((each) => this.describe(each)),
        });
      }
      if (asset !== undefined) return { status: 200, body: asset.content };
      return { status: 404, body: "Not Found" };
    }

    if (this.writes.length === this.failAt) {
      this.failAt = -1;
      return { status: 502, body: "Bad Gateway" };
    }
    // Any other write, such as one to a release itself, is a 404 and fails the test.
    const taken = (name: string | null) => this.assets.some((each) => each.name === name);
    if (request.method === "POST" && url.pathname === "/upload") {
      const name = url.searchParams.get("name") ?? "";
      if (taken(name)) return { status: 422, body: "already_exists" };
      const added = this.add(name, body);
      this.wrote(`upload ${name}`);
      return json(this.describe(added));
    }
    if (request.method === "PATCH" && asset !== undefined) {
      const { name } = JSON.parse(body) as { name: string };
      if (taken(name)) return { status: 422, body: "already_exists" };
      this.wrote(`rename ${asset.name} to ${name}`, () => (asset.name = name));
      return json(this.describe(asset));
    }
    if (request.method === "DELETE" && asset !== undefined) {
      this.assets = this.assets.filter((each) => each !== asset);
      this.wrote(`delete ${asset.name}`);
      return { status: 200, body: "" };
    }
    return { status: 404, body: "Not Found" };
  }

  private wrote(what: string, change?: () => void) {
    change?.();
    this.writes.push(what);
    this.checksumsSeen.push(this.read("SHA256SUMS"));
  }
}

let github: FakeGitHub;
let directory: string;

const target = () => ({ apiUrl: github.url, token: "t", repository: "o/r", version });
const attach = (platform: "arm64" | "x64" | "android", builtFrom = ref) =>
  attachPlatformAssets(target(), { platform, ref: builtFrom, directory });
/** What `sha256sum` prints for every published file. */
const everyChecksum = () =>
  github.assets
    .filter(({ name }) => name !== "SHA256SUMS")
    .map(({ name, content }) => ({ name, line: `${sha256(content)}  ${name}\n` }))
    .toSorted((a, b) => (a.name < b.name ? -1 : 1))
    .map(({ line }) => line)
    .join("");

beforeEach(async () => {
  github = new FakeGitHub();
  await new Promise<void>((resolve) => github.server.listen(0, "127.0.0.1", resolve));
  github.add("MearCode-x86_64.AppImage", "linux app");
  github.add(`t3-${version}-linux-x64.tar.gz`, "linux cli");
  github.add("SHA256SUMS", everyChecksum());
  directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "mearcode-release-assets-"));
  for (const platform of ["arm64", "x64", "android"] as const) {
    for (const name of platformAssetNames(version, platform)) {
      NodeFS.writeFileSync(NodePath.join(directory, name), `built ${name}`);
    }
  }
});

afterEach(async () => {
  github.server.closeAllConnections();
  await new Promise((resolve) => github.server.close(resolve));
  NodeFS.rmSync(directory, { recursive: true, force: true });
});

it("adds each architecture in either order, and lists every published file", async () => {
  const before = everyChecksum();
  expect(await missingMacBuilds(target())).toEqual({ ref, missing: ["arm64", "x64"] });

  await attach("x64");
  expect(await missingMacBuilds(target())).toEqual({ ref, missing: ["arm64"] });
  await attach("arm64");
  expect(await missingMacBuilds(target())).toEqual({ ref, missing: [] });

  expect(github.read("SHA256SUMS")).toBe(everyChecksum());
  for (const line of before.split("\n")) expect(github.read("SHA256SUMS")).toContain(line);
  expect(github.assets.map(({ name }) => name).toSorted()).toEqual(
    [
      "MearCode-x86_64.AppImage",
      `t3-${version}-linux-x64.tar.gz`,
      "SHA256SUMS",
      ...macAssetNames(version, "arm64"),
      ...macAssetNames(version, "x64"),
    ].toSorted(),
  );
});

it("never shows checksums that contradict a published file, and hides them for one rename", async () => {
  await attach("arm64");
  await attach("x64");
  const published = new Set(everyChecksum().split("\n"));
  for (const checksums of github.checksumsSeen) {
    for (const line of (checksums ?? "").split("\n")) expect(published).toContain(line);
  }
  expect(github.checksumsSeen.filter((checksums) => checksums === undefined)).toHaveLength(2);
});

it("finishes on a second run whichever write the first one lost", async () => {
  await attach("arm64");
  const writes = github.writes.length;
  expect(writes).toBeGreaterThan(0);
  const complete = everyChecksum();

  for (let failAt = 0; failAt < writes; failAt++) {
    github.assets = [];
    github.writes = [];
    github.add("MearCode-x86_64.AppImage", "linux app");
    github.add(`t3-${version}-linux-x64.tar.gz`, "linux cli");
    github.add("SHA256SUMS", everyChecksum());
    github.failAt = failAt;
    await expect(attach("arm64"), `write ${failAt}`).rejects.toThrow("502");
    await attach("arm64");
    expect(github.read("SHA256SUMS"), `write ${failAt}`).toBe(complete);
    expect(github.assets, `write ${failAt}`).toHaveLength(3 + 3);
  }
});

it("keeps a published file when another build of it arrives, and writes nothing", async () => {
  await attach("arm64");
  const { assets, writes } = github;
  for (const name of macAssetNames(version, "arm64")) {
    NodeFS.writeFileSync(NodePath.join(directory, name), `rebuilt ${name}`);
  }
  const done = [...writes];
  await attach("arm64");
  expect(github.writes).toEqual(done);
  expect(github.assets).toEqual(assets);
});

it("replaces an upload that broke off", async () => {
  const [name = ""] = macAssetNames(version, "arm64");
  github.add(name, "half", "starter");
  await attach("arm64");
  expect(github.read(name)).toBe(`built ${name}`);
});

it("refuses files built from another commit than the release's", async () => {
  await expect(attach("arm64", "b".repeat(40))).rejects.toThrow(`v${version} is ${ref}`);
  expect(github.writes).toEqual([]);
});

it("refuses to list a file whose published checksum it does not match", async () => {
  github.assets = github.assets.filter(({ name }) => !name.endsWith(".AppImage"));
  github.add("MearCode-x86_64.AppImage", "swapped");
  await expect(attach("arm64")).rejects.toThrow("changed since SHA256SUMS was written");
});

it("repairs checksums after an APK upload and preserves the macOS files", async () => {
  await attach("x64");
  const apk = `MearCode-${version}-android.apk`;
  github.failAt = github.writes.length + 1;
  await expect(attach("android")).rejects.toThrow("502");
  expect(github.read(apk)).toBe(`built ${apk}`);
  expect(github.read("SHA256SUMS")).not.toContain(apk);
  await attach("android");
  expect(github.read("SHA256SUMS")).toBe(everyChecksum());
  expect(github.writes.filter((write) => write === `upload ${apk}`)).toHaveLength(1);
});
