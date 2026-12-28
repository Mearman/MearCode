// oxlint-disable effecttsgo/node-builtin-import -- Builds real git histories in temporary directories.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, beforeEach, expect, it } from "vite-plus/test";

import { releaseCommit } from "./mearcode-release-commit.ts";

let cwd: string;

// Without the developer's git config, whose hooks and signing would run on every commit.
const gitEnv = {
  PATH: process.env.PATH,
  GIT_CONFIG_GLOBAL: NodeOS.devNull,
  GIT_CONFIG_SYSTEM: NodeOS.devNull,
};

const git = (...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { cwd, encoding: "utf8", env: gitEnv, stdio: ["ignore", "pipe", "pipe"] },
  ).trim();

const commit = (file: string, content: string) => {
  const path = NodePath.join(cwd, file);
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  NodeFS.writeFileSync(path, content);
  git("add", file);
  git("commit", "-m", `change ${file} to ${content}`);
  return git("rev-parse", "HEAD");
};

const choose = (...passed: ReadonlyArray<string>) =>
  releaseCommit({ cwd, main: "main", passed }).commit;

let released: string;

beforeEach(() => {
  cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "mearcode-release-commit-"));
  git("init", "--initial-branch=main");
  commit(".github/workflows/ci.yml", "1");
  released = commit("app", "released");
  git("tag", "v0.9.0", "HEAD^");
  git("tag", "v0.10.0");
});

afterEach(() => NodeFS.rmSync(cwd, { recursive: true, force: true }));

it("releases a commit that passed CI after main moved on, and the newest of several", () => {
  const first = commit("app", "first");
  const second = commit("app", "second");
  commit("app", "still in CI");
  expect(choose(released, first)).toBe(first);
  expect(choose(second, first)).toBe(second);
  expect(choose(first, second)).toBe(second);
});

it("finds a passing commit that a merge left off main's first-parent line", () => {
  git("switch", "-c", "feature");
  commit("feature", "work");
  git("switch", "main");
  const passed = commit("app", "passed");
  git("switch", "feature");
  git("merge", "--no-edit", "main");
  git("switch", "main");
  git("merge", "--ff-only", "feature");
  expect(git("rev-list", "--first-parent", "main")).not.toContain(passed);
  expect(choose(passed)).toBe(passed);
});

it("never releases a released commit again or an older commit after a newer one", () => {
  const older = commit("app", "older");
  const newer = commit("app", "newer");
  git("tag", "v0.11.0", newer);
  commit("app", "still in CI");
  expect(choose(newer)).toBeUndefined();
  expect(choose(older)).toBeUndefined();
  expect(choose(older, newer)).toBeUndefined();
});

it("releases nothing that did not pass CI or is not on main", () => {
  commit("app", "unfinished");
  git("switch", "-c", "elsewhere");
  const elsewhere = commit("app", "elsewhere");
  expect(choose()).toBeUndefined();
  expect(choose(elsewhere)).toBeUndefined();
  expect(choose("0".repeat(40))).toBeUndefined();
});

it("waits for a commit with main's workflow files, which the run's token must match to tag", () => {
  const before = commit("app", "before");
  const changed = commit(".github/workflows/ci.yml", "2");
  commit("app", "still in CI");
  expect(choose(before)).toBeUndefined();
  expect(choose(before, changed)).toBe(changed);
});
