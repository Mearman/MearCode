// oxlint-disable effecttsgo/node-builtin-import -- Part of a one-shot CI check; synchronous Node APIs keep it small.
/**
 * The pinned release's contracts, in a checkout of its own with the copy of Effect that release
 * was built with.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import pin from "./pin.json" with { type: "json" };

/** Seven days. */
const MINIMUM_RELEASE_AGE_MINUTES = 7 * 24 * 60;

function run(command: string, args: ReadonlyArray<string>, cwd: string): string {
  return NodeChildProcess.execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
}

/**
 * Returns the checkout's `packages/contracts`, fetching it under `cache` first if needed. Throws if
 * it cannot: the check never passes without the release it compares against.
 */
export function stockContracts(cache: string, install: ReadonlyArray<string>): string {
  const checkout = NodePath.join(cache, pin.commit);
  const contracts = NodePath.join(checkout, "packages/contracts");
  const done = NodePath.join(checkout, ".installed");
  if (NodeFS.existsSync(done)) return contracts;

  NodeFS.rmSync(checkout, { recursive: true, force: true });
  NodeFS.mkdirSync(checkout, { recursive: true });
  run("git", ["init", "--quiet"], checkout);
  run(
    "git",
    ["fetch", "--quiet", "--depth", "1", pin.repository, `refs/tags/${pin.tag}`],
    checkout,
  );
  const fetched = run("git", ["rev-parse", "FETCH_HEAD^{commit}"], checkout);
  if (fetched !== pin.commit) {
    throw new Error(`${pin.tag} is at ${fetched}, not at the pinned ${pin.commit}.`);
  }
  const paths = ["/packages/contracts/", "/patches/", "/package.json", "/pnpm-workspace.yaml"];
  run("git", ["sparse-checkout", "set", "--no-cone", ...paths], checkout);
  run("git", ["checkout", "--quiet", "FETCH_HEAD"], checkout);

  // Only `effect` is needed to load the contracts, at the release's version and with its patch.
  const workspace = NodeFS.readFileSync(NodePath.join(checkout, "pnpm-workspace.yaml"), "utf8");
  const version = /^ {2}effect: (\d\S*)$/m.exec(workspace)?.[1];
  if (version === undefined) throw new Error(`${pin.tag} declares no effect version.`);
  const patch = `patches/effect@${version}.patch`;
  const manifest = JSON.parse(
    NodeFS.readFileSync(NodePath.join(checkout, "package.json"), "utf8"),
  ) as { readonly packageManager: string };
  NodeFS.writeFileSync(
    NodePath.join(checkout, "package.json"),
    `${JSON.stringify({
      private: true,
      type: "module",
      packageManager: manifest.packageManager,
      dependencies: { effect: version },
    })}\n`,
  );
  // There is no lockfile for this cut-down install, so the age policy is stated here.
  const patched = NodeFS.existsSync(NodePath.join(checkout, patch))
    ? `patchedDependencies:\n  effect@${version}: ${patch}\n`
    : "";
  NodeFS.writeFileSync(
    NodePath.join(checkout, "pnpm-workspace.yaml"),
    `packages: []\nminimumReleaseAge: ${MINIMUM_RELEASE_AGE_MINUTES}\n${patched}`,
  );
  const [command, ...args] = install as [string, ...string[]];
  run(command, args, checkout);
  NodeFS.writeFileSync(done, "");
  return contracts;
}
