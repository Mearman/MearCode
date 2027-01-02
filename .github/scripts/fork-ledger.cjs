// Checks docs/internals/fork-ledger.md against what this fork changes from upstream, so the ledger stays the complete list of where MearCode differs from pingdotgg/t3code.
//
// Whole-tree check: every path that `git diff <upstream>...HEAD` reports must be claimed by an entry's Paths globs or by a "Not listed" glob, and every glob must still match a path that differs (an entry whose behaviour upstream adopted, or the fork dropped, has to go). Each entry must cite its history, and a cited commit must be an ancestor of HEAD.
//
// Pull request check: a pull request that adds a file outside the "Not listed" globs must change the ledger, or carry a line "Ledger: none (<reason>)" in its description.
//
// The check proves the ledger names a path, not that its description is accurate or that a change inside an already claimed path was written up: a reviewer still reads the entry.
const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const path = require("node:path");

const LEDGER = "docs/internals/fork-ledger.md";
const NOT_LISTED = "Not listed";
const REF_PR = /\[#\d+\]\(https:\/\/github\.com\/Mearman\/MearCode\/pull\/\d+\)/g;
const REF_COMMIT = /`([0-9a-f]{7,40})`/g;
const DECLARATION = /^Ledger: none \((.{10,})\)\s*$/m;

/** Turns a glob into an anchored RegExp: `**` crosses `/`, `*` and `?` stay within a segment. */
function globToRegExp(glob) {
  let source = "";
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === "*" && glob[index + 1] === "*") {
      source += ".*";
      index += 1;
      if (glob[index + 1] === "/") index += 1;
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}

/**
 * Reads the ledger: each `###` heading opens an entry, whose `- Paths:` and `- Refs:` bullets hold backticked globs and the links or commits that introduced it. Entries under the `## Not listed` heading are exemptions and carry no refs.
 */
function parseLedger(text) {
  const entries = [];
  let section = "";
  let entry;
  for (const line of text.split("\n")) {
    const heading = /^(#{2,3}) (.+?)(?:\s*<!--.*-->)?\s*$/.exec(line);
    if (heading) {
      if (heading[1] === "##") {
        section = heading[2];
        entry = undefined;
      } else {
        entry = { title: heading[2], section, paths: [], refs: "", exempt: section === NOT_LISTED };
        entries.push(entry);
      }
      continue;
    }
    if (entry === undefined) continue;
    const paths = /^- Paths: (.+)$/.exec(line);
    if (paths) entry.paths.push(...[...paths[1].matchAll(/`([^`]+)`/g)].map((match) => match[1]));
    const refs = /^- Refs: (.+)$/.exec(line);
    if (refs) entry.refs += ` ${refs[1]}`;
  }
  return entries;
}

/** Lists what is wrong with the ledger, given the paths that differ from upstream. */
function findProblems({ ledgerText, diffPaths, isAncestorCommit }) {
  const problems = [];
  const entries = parseLedger(ledgerText);
  if (entries.length === 0) problems.push(`${LEDGER} has no entries.`);
  if (diffPaths.length === 0) {
    problems.push("Nothing differs from upstream, so the comparison cannot be trusted.");
  }
  const matchers = entries.flatMap((entry) =>
    entry.paths.map((glob) => ({ entry, glob, regExp: globToRegExp(glob) })),
  );
  for (const entry of entries) {
    if (entry.paths.length === 0) problems.push(`"${entry.title}" has no Paths.`);
    if (entry.exempt) continue;
    const prs = entry.refs.match(REF_PR) ?? [];
    const commits = [...entry.refs.matchAll(REF_COMMIT)].map((match) => match[1]);
    if (prs.length + commits.length === 0) problems.push(`"${entry.title}" cites no Refs.`);
    for (const commit of commits) {
      if (!isAncestorCommit(commit)) {
        problems.push(`"${entry.title}" cites ${commit}, which is not a commit in this history.`);
      }
    }
  }
  const unclaimed = diffPaths.filter(
    (file) => !matchers.some((matcher) => matcher.regExp.test(file)),
  );
  if (unclaimed.length > 0) {
    problems.push(
      `${unclaimed.length} path(s) differ from upstream and no ledger entry claims them. Add each to an entry's Paths, or write a new entry:\n${unclaimed.map((file) => `  ${file}`).join("\n")}`,
    );
  }
  for (const matcher of matchers) {
    // A "Not listed" glob may name files that do not exist yet, such as a test style nobody used.
    if (matcher.entry.exempt) continue;
    if (!diffPaths.some((file) => matcher.regExp.test(file))) {
      problems.push(
        `"${matcher.entry.title}" lists \`${matcher.glob}\`, which matches nothing that differs from upstream. Remove it, or the entry if upstream now has the behaviour.`,
      );
    }
  }
  return problems;
}

/**
 * Lists what is wrong with a pull request: a file added outside the "Not listed" globs while the ledger is unchanged and the description declares no reason.
 */
function findUndeclaredAdditions({ ledgerText, addedPaths, ledgerChanged, body }) {
  if (ledgerChanged) return [];
  const exempt = parseLedger(ledgerText)
    .filter((entry) => entry.exempt)
    .flatMap((entry) => entry.paths.map(globToRegExp));
  const added = addedPaths.filter((file) => !exempt.some((regExp) => regExp.test(file)));
  if (added.length === 0) return [];
  if (DECLARATION.test(body)) return [];
  return [
    `This pull request adds ${added.length} file(s) and does not change ${LEDGER}. Describe the new behaviour there, or add the line "Ledger: none (<reason>)" to the description if it adds none:\n${added.map((file) => `  ${file}`).join("\n")}`,
  ];
}

const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const list = (...args) =>
  git(...args)
    .split("\0")
    .filter(Boolean);

function main(argv, env) {
  const option = (name) => {
    const index = argv.indexOf(name);
    return index === -1 ? undefined : argv[index + 1];
  };
  const upstream = option("--upstream");
  if (upstream === undefined) {
    throw new Error("Pass --upstream <ref>: the branch that copies pingdotgg/t3code's main.");
  }
  const ledgerText = readFileSync(
    path.join(git("rev-parse", "--show-toplevel").trim(), LEDGER),
    "utf8",
  );
  // From the merge base to the working tree, so a change is checked before it is committed. In CI
  // the working tree is HEAD, and untracked files are not seen until they are added.
  let mergeBase;
  try {
    mergeBase = git("merge-base", upstream, "HEAD").trim();
  } catch (error) {
    throw new Error(
      `Cannot compare with ${upstream}. Fetch the upstream branch first (git fetch origin upstream) and pass origin/upstream.`,
      { cause: error },
    );
  }
  const diffPaths = list("diff", "--name-only", "--no-renames", "-z", mergeBase);
  const isAncestorCommit = (commit) => {
    try {
      git("merge-base", "--is-ancestor", commit, "HEAD");
      return true;
    } catch {
      return false;
    }
  };
  const problems = findProblems({ ledgerText, diffPaths, isAncestorCommit });
  const base = option("--base");
  if (base !== undefined) {
    const changed = list("diff", "--name-only", "--no-renames", "-z", `${base}..HEAD`);
    // A file an upstream sync brings in is upstream's, so only files that still differ count.
    const added = list(
      "diff",
      "--name-only",
      "--diff-filter=A",
      "--no-renames",
      "-z",
      `${base}..HEAD`,
    );
    problems.push(
      ...findUndeclaredAdditions({
        ledgerText,
        addedPaths: added.filter((file) => diffPaths.includes(file)),
        ledgerChanged: changed.includes(LEDGER),
        body: env.PR_BODY ?? "",
      }),
    );
  }
  if (problems.length > 0) {
    console.error(problems.join("\n\n"));
    return 1;
  }
  console.log("The fork ledger names every path that differs from upstream.");
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2), process.env);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { findProblems, findUndeclaredAdditions, globToRegExp, parseLedger, main };
