#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Standalone repository script.
/**
 * Names MearCode, not upstream's product, in the documentation, which no build step renames.
 * Builds rename web, server and desktop text (scripts/lib/product-name-transform.ts) and mobile
 * text (apps/mobile/babel-plugin-product-name.cjs); images come from scripts/export-mearcode-icons.ts.
 *
 * Run it after merging upstream. With `--check` it writes nothing and fails on whatever it would change.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { renameProduct } from "@t3tools/shared/productName";

import { KEEP_UPSTREAM_NAME_MARKER } from "./lib/product-name-transform.ts";

const PRODUCT = "MearCode";
const REPO_ROOT = NodePath.resolve(import.meta.dirname, "..");

const DOCUMENT = /\.mdx?$/;
// Upstream's trademark policy and history, and vendored projects, keep their wording. The contribution
// and security policies are MearCode's own, written by hand: renaming upstream's text into them would
// state upstream's rules as this fork's. So does the triage
// playbook: it must stay byte-identical to the prompt in source, which a fork build renames itself.
const UNTOUCHED =
  /^(?:\.repos\/|\.macroscope\/|(?:TRADEMARK|CONTRIBUTING|SECURITY)\.md$|\.github\/triage\/PLAYBOOK\.md$)|CHANGELOG/;
// A line that attributes, or talks about upstream, names it as a fact.
const ATTRIBUTION =
  /unofficial|affiliated|based on the T3 Code|derived from|fork of|T3 Tools|pingdotgg|upstream|trademark/i;
// Applications that upstream publishes for itself and MearCode does not ship.
const REMOVED = ["apps/marketing/", "infra/status/", ".github/workflows/deploy-status.yml"];
// How upstream's wordmark path starts. Built from parts so this file never contains it.
const WORDMARK_PATH = ["M33", "4509"].join(".");
const VECTOR = /\.(?:svg|xml|tsx?|kt|swift)$/;

/** `text` with upstream's product name replaced, except on lines `keep` accepts. */
export function rebrandText(text: string, keep: (line: string) => boolean): string {
  return text
    .split("\n")
    .map((line) => (keep(line) ? line : renameProduct(line, PRODUCT)))
    .join("\n");
}

const trackedFiles = () =>
  NodeChildProcess.execFileSync("git", ["ls-files", "-z"], { cwd: REPO_ROOT, maxBuffer: 1 << 28 })
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
    .filter((file) =>
      NodeFS.lstatSync(NodePath.join(REPO_ROOT, file), { throwIfNoEntry: false })?.isFile(),
    );

const keepLine = (line: string) =>
  line.includes(KEEP_UPSTREAM_NAME_MARKER) || ATTRIBUTION.test(line);

/** The repository-relative paths that still name upstream's product or ship what was removed. */
export function findUpstreamBranding(): ReadonlyArray<string> {
  const findings: Array<string> = [];
  for (const file of trackedFiles()) {
    if (REMOVED.some((prefix) => file.startsWith(prefix))) findings.push(file);
    if (
      VECTOR.test(file) &&
      !UNTOUCHED.test(file) &&
      NodeFS.readFileSync(NodePath.join(REPO_ROOT, file), "utf8").includes(WORDMARK_PATH)
    ) {
      findings.push(file);
    }
    if (!DOCUMENT.test(file) || UNTOUCHED.test(file)) continue;
    const text = NodeFS.readFileSync(NodePath.join(REPO_ROOT, file), "utf8");
    if (rebrandText(text, keepLine) !== text) findings.push(file);
  }
  return findings;
}

function rebrand() {
  const findings = findUpstreamBranding();
  for (const file of findings) {
    const path = NodePath.join(REPO_ROOT, file);
    if (REMOVED.some((prefix) => file.startsWith(prefix))) NodeFS.rmSync(path);
    else if (DOCUMENT.test(file)) {
      NodeFS.writeFileSync(path, rebrandText(NodeFS.readFileSync(path, "utf8"), keepLine));
    } else
      console.error(`${file} draws upstream's wordmark; replace it with assets/mearcode/logo.svg.`);
  }
  console.log(`Rebranded ${findings.length} files.`);
}

if (import.meta.main) {
  if (process.argv.includes("--check")) {
    const findings = findUpstreamBranding();
    if (findings.length > 0) {
      console.error(
        `These files still carry upstream's branding; run node scripts/rebrand-mearcode.ts:\n${findings.join("\n")}`,
      );
      process.exit(1);
    }
  } else {
    rebrand();
  }
}
