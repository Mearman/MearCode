#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import -- Runs in the release workflow with Node alone, before any install.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeUtil from "node:util";

/**
 * Chooses the commit mearcode-release.yml releases, from the commits whose CI run passed, and
 * checks that choice again just before it publishes.
 */

interface ReleaseCandidates {
  /** The checkout, with main's full history and every tag. */
  readonly cwd: string;
  /** The ref that holds main. */
  readonly main: string;
  /** Commits with a passing CI run for a push to main, in any order. */
  readonly passed: ReadonlyArray<string>;
}

interface ReleaseChoice {
  readonly commit: string | undefined;
  readonly reason: string;
}

/** The newest passing commit on main, unless it is released, older than a release, or cannot be tagged. */
export function releaseCommit({ cwd, main, passed }: ReleaseCandidates): ReleaseChoice {
  const git = (...args: ReadonlyArray<string>) =>
    NodeChildProcess.execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      maxBuffer: Number.POSITIVE_INFINITY,
    }).trim();
  const releases = (...args: ReadonlyArray<string>) =>
    git("tag", "--list", ...args)
      .split("\n")
      .filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag));

  // Topological order puts every commit before its ancestors, whatever the commit dates say.
  const passing = new Set(passed);
  const commit = git("rev-list", "--topo-order", main)
    .split("\n")
    .find((sha) => passing.has(sha));
  if (commit === undefined) {
    return { commit: undefined, reason: "No commit on main has passed CI." };
  }

  const [release] = [
    ...releases("--points-at", commit),
    ...releases("--merged", main, "--no-merged", commit),
  ];
  if (release !== undefined) {
    return { commit: undefined, reason: `${release} already releases ${commit}.` };
  }

  // GitHub refuses GITHUB_TOKEN a tag on a commit whose workflow files differ from the default branch's.
  const workflows = (ref: string) => git("rev-parse", `${ref}:.github/workflows`);
  if (workflows(commit) !== workflows(main)) {
    return {
      commit: undefined,
      reason: `main's workflow files have changed since ${commit}; a later commit's CI releases it.`,
    };
  }
  return { commit, reason: `${commit} is the newest commit on main that passed CI.` };
}

if (import.meta.main) {
  const { values } = NodeUtil.parseArgs({ options: { main: { type: "string" } } });
  if (values.main === undefined) {
    throw new Error("Usage: mearcode-release-commit.ts --main <ref> < passing-commits");
  }
  const { commit, reason } = releaseCommit({
    cwd: process.cwd(),
    main: values.main,
    passed: NodeFS.readFileSync(0, "utf8").split("\n").filter(Boolean),
  });
  process.stderr.write(`::notice::${reason}\n`);
  if (commit !== undefined) process.stdout.write(`${commit}\n`);
}
