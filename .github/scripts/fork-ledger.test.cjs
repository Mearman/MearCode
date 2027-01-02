const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { globToRegExp, main, parseLedger } = require("./fork-ledger.cjs");

const LEDGER = "docs/internals/fork-ledger.md";

// A test repository must not inherit the developer's hooks, templates or signing settings.
process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";

/** A ledger with one feature entry and the standard exemptions. */
const ledger = ({ paths = "`src/fork.ts`", refs = "Refs: PLACEHOLDER", extra = "" } = {}) =>
  [
    "# Fork ledger",
    "",
    "## Area",
    "",
    "### Fork feature",
    "",
    "What differs.",
    "",
    `- Paths: ${paths}, \`docs/internals/fork-ledger.md\``,
    `- ${refs}`,
    extra,
    "## Not listed",
    "",
    "### Tests",
    "",
    "- Paths: `**/*.test.ts`, `**/*.spec.ts`",
    "",
  ].join("\n");

const PR_REF = "Refs: [#12](https://github.com/Mearman/MearCode/pull/12)";

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd,
    encoding: "utf8",
  }).trim();

function write(cwd, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
    writeFileSync(path.join(cwd, name), text);
  }
}

function commit(cwd, files, message = "change") {
  write(cwd, files);
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", message);
  return git(cwd, "rev-parse", "HEAD");
}

/** A repository whose `upstream` branch holds upstream's files and whose `main` is the fork. */
function fixture(run) {
  const cwd = mkdtempSync(path.join(tmpdir(), "fork-ledger-"));
  const previous = process.cwd();
  try {
    git(cwd, "init", "-q", "--template=", "-b", "main");
    commit(cwd, { "src/upstream.ts": "a\n" }, "upstream");
    git(cwd, "branch", "upstream");
    process.chdir(cwd);
    run(cwd);
  } finally {
    process.chdir(previous);
    rmSync(cwd, { recursive: true, force: true });
  }
}

/** Runs the check and returns its exit code with what it printed. */
function check(argv, env = {}) {
  const printed = [];
  const { log, error } = console;
  console.log = (text) => printed.push(text);
  console.error = (text) => printed.push(text);
  try {
    return { code: main(argv, env), printed: printed.join("\n") };
  } finally {
    console.log = log;
    console.error = error;
  }
}

test("globs cross directories with ** and stay in one with *", () => {
  assert.ok(globToRegExp("apps/**").test("apps/web/src/a.ts"));
  assert.ok(globToRegExp("apps/*").test("apps/a.ts"));
  assert.ok(!globToRegExp("apps/*").test("apps/web/a.ts"));
  assert.ok(globToRegExp("**/*.test.ts").test("a.test.ts"));
  assert.ok(globToRegExp("**/*.test.ts").test("a/b/c.test.ts"));
  assert.ok(!globToRegExp("a.ts").test("aXts"));
});

test("entries are read with their paths, refs and exemptions", () => {
  const entries = parseLedger(ledger({ refs: PR_REF }));
  assert.deepEqual(
    entries.map(({ title, exempt }) => [title, exempt]),
    [
      ["Fork feature", false],
      ["Tests", true],
    ],
  );
  assert.deepEqual(entries[0].paths, ["src/fork.ts", "docs/internals/fork-ledger.md"]);
});

test("passes when the ledger claims every path that differs from upstream", () => {
  fixture((cwd) => {
    commit(cwd, { "src/fork.ts": "b\n", [LEDGER]: ledger({ refs: PR_REF }) });
    const result = check(["--upstream", "upstream"]);
    assert.equal(result.code, 0, result.printed);
  });
});

test("fails when a file differs from upstream and no entry claims it", () => {
  fixture((cwd) => {
    commit(cwd, {
      "src/fork.ts": "b\n",
      "src/extra.ts": "c\n",
      [LEDGER]: ledger({ refs: PR_REF }),
    });
    const result = check(["--upstream", "upstream"]);
    assert.equal(result.code, 1);
    assert.match(result.printed, /src\/extra\.ts/);
  });
});

test("fails when a change to an upstream file is not claimed", () => {
  fixture((cwd) => {
    commit(cwd, {
      "src/fork.ts": "b\n",
      "src/upstream.ts": "changed\n",
      [LEDGER]: ledger({ refs: PR_REF }),
    });
    const result = check(["--upstream", "upstream"]);
    assert.equal(result.code, 1);
    assert.match(result.printed, /src\/upstream\.ts/);
  });
});

test("fails when an entry lists a glob that matches nothing that differs", () => {
  fixture((cwd) => {
    commit(cwd, {
      "src/fork.ts": "b\n",
      [LEDGER]: ledger({ paths: "`src/fork.ts`, `src/gone.ts`", refs: PR_REF }),
    });
    const result = check(["--upstream", "upstream"]);
    assert.equal(result.code, 1);
    assert.match(result.printed, /src\/gone\.ts/);
  });
});

test("a test glob nobody has used yet is not stale", () => {
  fixture((cwd) => {
    commit(cwd, { "src/fork.ts": "b\n", [LEDGER]: ledger({ refs: PR_REF }) });
    assert.equal(check(["--upstream", "upstream"]).code, 0);
  });
});

test("fails when an entry cites nothing", () => {
  fixture((cwd) => {
    commit(cwd, { "src/fork.ts": "b\n", [LEDGER]: ledger({ refs: "Refs: soon" }) });
    const result = check(["--upstream", "upstream"]);
    assert.equal(result.code, 1);
    assert.match(result.printed, /cites no Refs/);
  });
});

test("a cited commit must be in this history", () => {
  fixture((cwd) => {
    const first = commit(cwd, { "src/fork.ts": "b\n", [LEDGER]: ledger({ refs: PR_REF }) });
    commit(cwd, { [LEDGER]: ledger({ refs: `Refs: \`${first.slice(0, 10)}\`` }) });
    assert.equal(check(["--upstream", "upstream"]).code, 0);
    commit(cwd, { [LEDGER]: ledger({ refs: "Refs: `0123456789abcdef`" }) });
    const result = check(["--upstream", "upstream"]);
    assert.equal(result.code, 1);
    assert.match(result.printed, /not a commit in this history/);
  });
});

test("an upstream ref that does not exist is an error, not a pass", () => {
  fixture((cwd) => {
    commit(cwd, { "src/fork.ts": "b\n", [LEDGER]: ledger({ refs: PR_REF }) });
    assert.throws(() => check(["--upstream", "missing"]));
    assert.throws(() => check([]), /--upstream/);
  });
});

test("a fork identical to upstream fails, because the comparison cannot be trusted", () => {
  fixture((cwd) => {
    commit(cwd, { "src/fork.ts": "b\n", [LEDGER]: ledger({ refs: PR_REF }) });
    git(cwd, "branch", "-f", "upstream", "main");
    const result = check(["--upstream", "upstream"]);
    assert.equal(result.code, 1);
    assert.match(result.printed, /Nothing differs/);
  });
});

test("an uncommitted change is checked before it is committed", () => {
  fixture((cwd) => {
    commit(cwd, { "src/fork.ts": "b\n", [LEDGER]: ledger({ refs: PR_REF }) });
    write(cwd, { "src/upstream.ts": "edited\n" });
    assert.equal(check(["--upstream", "upstream"]).code, 1);
  });
});

/** Fork main with a ledger, then a pull request branch from it. */
const withPullRequest = (run) =>
  fixture((cwd) => {
    const base = commit(cwd, { "src/fork.ts": "b\n", [LEDGER]: ledger({ refs: PR_REF }) });
    git(cwd, "checkout", "-q", "-b", "pr");
    run(cwd, base);
  });

test("a pull request that adds a file and leaves the ledger alone fails", () => {
  withPullRequest((cwd, base) => {
    commit(cwd, { "src/fork.ts": "b\n", "src/new.ts": "c\n" });
    const result = check(["--upstream", "upstream", "--base", base], { PR_BODY: "" });
    assert.equal(result.code, 1);
    assert.match(result.printed, /src\/new\.ts/);
    assert.match(result.printed, /Ledger: none/);
  });
});

test("a pull request that changes the ledger passes", () => {
  withPullRequest((cwd, base) => {
    commit(cwd, {
      "src/new.ts": "c\n",
      [LEDGER]: ledger({ paths: "`src/fork.ts`, `src/new.ts`", refs: PR_REF }),
    });
    const result = check(["--upstream", "upstream", "--base", base], { PR_BODY: "" });
    assert.equal(result.code, 0, result.printed);
  });
});

test("a declaration with a reason lets a pull request add a claimed file without a ledger change", () => {
  fixture((cwd) => {
    const base = commit(cwd, {
      "src/fork.ts": "b\n",
      [LEDGER]: ledger({ paths: "`src/*.ts`", refs: PR_REF }),
    });
    git(cwd, "checkout", "-q", "-b", "pr");
    commit(cwd, { "src/new.ts": "c\n" });
    const bare = check(["--upstream", "upstream", "--base", base], { PR_BODY: "" });
    assert.equal(bare.code, 1);
    assert.match(bare.printed, /src\/new\.ts/);
    const declared = check(["--upstream", "upstream", "--base", base], {
      PR_BODY: "Adds a helper.\n\nLedger: none (an internal helper with no user-visible effect)\n",
    });
    assert.equal(declared.code, 0, declared.printed);
  });
});

test("a declaration without a real reason does not count", () => {
  fixture((cwd) => {
    const base = commit(cwd, {
      "src/fork.ts": "b\n",
      [LEDGER]: ledger({ paths: "`src/*.ts`", refs: PR_REF }),
    });
    git(cwd, "checkout", "-q", "-b", "pr");
    commit(cwd, { "src/new.ts": "c\n" });
    for (const body of ["Ledger: none ()", "Ledger: none (no)", "ledger: none", ""]) {
      assert.equal(check(["--upstream", "upstream", "--base", base], { PR_BODY: body }).code, 1);
    }
  });
});

test("a pull request that adds only tests needs no ledger change", () => {
  withPullRequest((cwd, base) => {
    commit(cwd, { "src/fork.test.ts": "t\n" });
    const result = check(["--upstream", "upstream", "--base", base], { PR_BODY: "" });
    assert.equal(result.code, 0, result.printed);
  });
});

test("a missing base is an error, not a pass", () => {
  withPullRequest((cwd) => {
    commit(cwd, { "src/new.ts": "c\n" });
    assert.throws(() =>
      check(["--upstream", "upstream", "--base", "0".repeat(40)], { PR_BODY: "" }),
    );
  });
});

test("a pull request that only merges upstream passes, and one that adds a fork file as well fails", () => {
  fixture((cwd) => {
    const base = commit(cwd, { "src/fork.ts": "b\n", [LEDGER]: ledger({ refs: PR_REF }) });
    git(cwd, "checkout", "-q", "upstream");
    commit(cwd, { "src/from-upstream.ts": "u\n" }, "upstream moves");
    git(cwd, "checkout", "-q", "-b", "sync", "main");
    git(cwd, "merge", "-q", "--no-edit", "upstream");
    const sync = check(["--upstream", "upstream", "--base", base], { PR_BODY: "" });
    assert.equal(sync.code, 0, sync.printed);
    commit(cwd, { "src/sneaky.ts": "s\n" });
    const extra = check(["--upstream", "upstream", "--base", base], { PR_BODY: "" });
    assert.equal(extra.code, 1);
    assert.match(extra.printed, /src\/sneaky\.ts/);
    assert.ok(!extra.printed.includes("from-upstream.ts"));
  });
});
