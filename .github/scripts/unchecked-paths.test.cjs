// Proves the claim in .github/unchecked-paths: no checkout a pull request check runs in puts a
// listed file in the working tree. What it does not cover: a step that reads a file out of git's
// object store, and archivers that clone the whole workspace (eas-cli), which ship the files without
// reading them. A checkout written in a form this does not recognise fails.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "../..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const unchecked = read(".github/unchecked-paths")
  .split("\n")
  .filter((line) => line !== "" && !line.startsWith("#"));

/** The files among `unchecked` that a non-cone sparse checkout with these patterns writes. */
function written(patterns) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rules-"));
  const rules = path.join(directory, "rules");
  fs.writeFileSync(rules, `${patterns.join("\n")}\n`);
  const out = execFileSync(
    "git",
    ["sparse-checkout", "check-rules", "--no-cone", "--rules-file", rules],
    { cwd: root, input: `${unchecked.join("\n")}\n`, encoding: "utf8" },
  );
  fs.rmSync(directory, { recursive: true });
  return out.split("\n").filter(Boolean);
}

const workflow = (name) => `.github/workflows/${name}`;

/** Workflows that report checks on a pull request, with the reusable ones they call. */
function checkWorkflows() {
  const found = new Set(
    fs
      .readdirSync(path.join(root, ".github/workflows"))
      .filter((name) =>
        /^ {2}(pull_request|pull_request_target|merge_group):/m.test(read(workflow(name))),
      ),
  );
  for (const name of found) {
    for (const [, called] of read(workflow(name)).matchAll(
      /uses: \.\/\.github\/workflows\/(\S+)/g,
    )) {
      found.add(called);
    }
  }
  return [...found].sort();
}

/** Each job of a workflow as its own text, leaving out jobs that never run in this repository. */
function jobs(text) {
  return text
    .slice(text.search(/^jobs:$/m))
    .split(/^(?= {2}[\w-]+:\s*$)/m)
    .slice(1)
    .filter((job) => !/^ {4}if: github\.repository == 'pingdotgg\/t3code' &&/m.test(job));
}

const indentOf = (line) => line.length - line.trimStart().length;
const withoutComments = (text) =>
  text.split("\n").filter((line) => !line.trimStart().startsWith("#"));

/** The lines nested under `lines[start]`. */
function block(lines, start) {
  const inner = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === "") continue;
    if (indentOf(line) <= indentOf(lines[start])) break;
    inner.push(line.trim());
  }
  return inner;
}

/** What is wrong with one job's checkouts. */
function problems(job) {
  const lines = withoutComments(job);
  const text = lines.join("\n");
  const found = [];
  const check = (patterns, what) => {
    const files = written(patterns);
    if (files.length > 0) found.push(`${what} writes ${files.join(", ")}`);
  };
  const steps = text.split(/^(?= {6}- )/m);
  steps.forEach((step, index) => {
    if (!/uses: actions\/checkout@/.test(step)) return;
    const own = step.split("\n");
    const at = own.findIndex((line) => /^\s*sparse-checkout:/.test(line));
    if (at === -1) {
      if (!/git sparse-checkout set --no-cone '/.test(steps[index + 1] ?? "")) {
        found.push("a full checkout that the next step does not narrow");
      }
      return;
    }
    const inline = own[at].split("sparse-checkout:")[1].trim();
    const patterns = inline === "|" ? block(own, at) : [inline];
    if (/sparse-checkout-cone-mode: false/.test(step)) check(patterns, "a sparse checkout");
    else if (patterns.some((dir) => unchecked.some((file) => file.startsWith(`${dir}/`)))) {
      found.push("a cone checkout of a listed file's directory");
    }
  });
  for (const line of lines) {
    const command = /git sparse-checkout (\S+)(.*)/.exec(line);
    if (!command) continue;
    const [, verb, rest] = command;
    if (verb !== "set") found.push(`git sparse-checkout ${verb}`);
    else if (rest.includes("--no-cone '")) {
      check(
        [...rest.matchAll(/'([^']*)'/g)].map((match) => match[1]),
        "git sparse-checkout set",
      );
    } else if (
      !rest.includes('--stdin <<< "$SPARSE_PATTERNS"') &&
      !/^ \.github\/[\w./-]+$/.test(rest)
    ) {
      found.push(`unrecognised: ${line.trim()}`);
    }
  }
  const blocks = lines.flatMap((line, at) =>
    /^\s*SPARSE_PATTERNS: \|/.test(line) ? [block(lines, at)] : [],
  );
  for (const patterns of blocks) check(patterns, "SPARSE_PATTERNS");
  if (/\$SPARSE_PATTERNS|run: \*shallow_checkout/.test(text) && blocks.length === 0) {
    found.push("a scripted checkout without SPARSE_PATTERNS");
  }
  if (/\bgit init\b/.test(text) && !/git sparse-checkout set|run: \*shallow_checkout/.test(text)) {
    found.push("a checkout by git init with no sparse set");
  }
  return found;
}

test("no pull request check has a listed file in its working tree", () => {
  assert.ok(unchecked.length > 0);
  const found = checkWorkflows().flatMap((name) =>
    jobs(read(workflow(name))).flatMap((job) =>
      problems(job).map((problem) => `${name} ${job.split(":")[0].trim()}: ${problem}`),
    ),
  );
  assert.deepEqual(found, []);
});

test("no composite action checks out", () => {
  const actions = path.join(root, ".github/actions");
  for (const name of fs.readdirSync(actions)) {
    const file = path.join(actions, name, "action.yml");
    if (!fs.existsSync(file)) continue;
    assert.doesNotMatch(
      fs.readFileSync(file, "utf8"),
      /uses: actions\/checkout@|git sparse-checkout/,
      name,
    );
  }
});
