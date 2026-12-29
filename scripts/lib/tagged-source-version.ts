// oxlint-disable-next-line effecttsgo/node-builtin-import -- Build configs resolve the tag before an Effect runtime exists.
import * as NodeChildProcess from "node:child_process";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Build configs resolve the revision before an Effect runtime exists.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Build configs resolve the revision before an Effect runtime exists.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Build configs resolve the revision before an Effect runtime exists.
import * as NodePath from "node:path";

export const releasePackageFiles = [
  "apps/server/package.json",
  "apps/desktop/package.json",
  "apps/web/package.json",
  "packages/contracts/package.json",
] as const;

/**
 * A release is tagged on the commit it was built from, and the manifest bump lands on main
 * afterwards, so source at `vX.Y.Z` still carries the previous version. Server, web and desktop
 * builds must all resolve through here, or the client reports a different version than its server.
 */
export function resolveTaggedSourceVersion(repoRoot: string, manifestVersion: string): string {
  const git = (...args: ReadonlyArray<string>) =>
    NodeChildProcess.execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", stdio: "pipe" });

  try {
    // Release jobs and the desktop packager write the version they build into the manifests.
    git("diff", "--quiet", "HEAD", "--", ...releasePackageFiles);
    const stableTags = git("tag", "--points-at", "HEAD")
      .split("\n")
      .filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag));
    if (stableTags.length === 1) return stableTags[0]!.slice(1);
  } catch {
    // No Git, a source archive, or edited manifests: the manifest is the version.
  }
  return manifestVersion;
}

/**
 * Names the source that a build is made from: its commit, with a digest of the uncommitted changes
 * and of the untracked files that Git does not ignore, if there are any. Undefined without Git, as
 * in a source archive.
 */
export function resolveSourceRevision(repoRoot: string): string | undefined {
  const git = (...args: ReadonlyArray<string>) =>
    NodeChildProcess.execFileSync("git", args, {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: "pipe",
      maxBuffer: Infinity,
    });

  let commit: string;
  try {
    commit = git("rev-parse", "HEAD").trim();
  } catch {
    return undefined;
  }
  const changes = git("diff", "--no-ext-diff", "--binary", "HEAD");
  const untracked = git("ls-files", "--others", "--exclude-standard", "-z")
    .split("\0")
    .slice(0, -1);
  if (changes === "" && untracked.length === 0) return commit;
  const digest = NodeCrypto.createHash("sha256").update(changes);
  for (const file of untracked) {
    const path = NodePath.join(repoRoot, file);
    const stats = NodeFS.lstatSync(path);
    digest.update(`\0${file}\0`);
    if (stats.isSymbolicLink()) digest.update(NodeFS.readlinkSync(path));
    else if (stats.isFile()) digest.update(NodeFS.readFileSync(path));
  }
  return `${commit}.${digest.digest("hex")}`;
}
