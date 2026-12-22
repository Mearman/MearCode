#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Standalone repository script.
/**
 * Names MearCode, not upstream's product, wherever a user or reader sees it in text that no build
 * step renames: the mobile apps and the documentation. Web, server and desktop bundles are renamed
 * by scripts/lib/product-name-transform.ts, and images by scripts/export-mearcode-icons.ts.
 *
 * Run it after merging upstream. With `--check` it writes nothing and fails on whatever it would change.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { renameProduct } from "@t3tools/shared/productName";

import { loadGtHashSource } from "./lib/gt-hash.ts";
import { KEEP_UPSTREAM_NAME_MARKER, renameCatalog } from "./lib/product-name-transform.ts";

const PRODUCT = "MearCode";
const REPO_ROOT = NodePath.resolve(import.meta.dirname, "..");

const MOBILE_SOURCE = /^apps\/mobile(-nitro)?\/.*\.(?:ts|tsx|js|json|swift|kt|xml|plist|strings)$/;
const MOBILE_CATALOGS = "apps/mobile/src/i18n/translations";
const VENDORED = /\/(?:Vendor|generated|node_modules)\//;
const DOCUMENT = /\.mdx?$/;
// Upstream's own policy and history, and vendored projects, keep their wording. So does the triage
// playbook: it must stay byte-identical to the prompt in source, which a fork build renames itself.
const UNTOUCHED =
  /^(?:\.repos\/|\.macroscope\/|TRADEMARK\.md$|\.github\/triage\/PLAYBOOK\.md$)|CHANGELOG/;
// A line that attributes, or talks about upstream, names it as a fact.
const ATTRIBUTION =
  /unofficial|affiliated|based on the T3 Code|derived from|fork of|T3 Tools|pingdotgg|upstream|trademark/i;
// Applications that upstream publishes for itself and MearCode does not ship.
const REMOVED = ["apps/marketing/"];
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

const isCatalog = (file: string) => file.startsWith(`${MOBILE_CATALOGS}/`);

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
    const document = DOCUMENT.test(file) && !UNTOUCHED.test(file);
    if (!document && !(MOBILE_SOURCE.test(file) && !VENDORED.test(file))) continue;
    const text = NodeFS.readFileSync(NodePath.join(REPO_ROOT, file), "utf8");
    const keep = (line: string) =>
      line.includes(KEEP_UPSTREAM_NAME_MARKER) || (document && ATTRIBUTION.test(line));
    if (rebrandText(text, keep) !== text) findings.push(file);
  }
  return findings;
}

async function rebrand() {
  const hashSource = await loadGtHashSource(
    NodeURL.pathToFileURL(NodePath.join(REPO_ROOT, "apps/web/package.json")).href,
  );
  const read = (file: string) => NodeFS.readFileSync(NodePath.join(REPO_ROOT, file), "utf8");
  const findings = findUpstreamBranding();
  const english = JSON.parse(read(`${MOBILE_CATALOGS}/en.json`));
  for (const file of findings) {
    const path = NodePath.join(REPO_ROOT, file);
    if (REMOVED.some((prefix) => file.startsWith(prefix))) {
      NodeFS.rmSync(path);
    } else if (isCatalog(file)) {
      // A catalogue keys each entry by a hash of its English text, so renamed entries move.
      const renamed = renameCatalog({
        english,
        translated: JSON.parse(read(file)),
        name: PRODUCT,
        hashSource,
      });
      NodeFS.writeFileSync(path, `${JSON.stringify(renamed, null, 2)}\n`);
    } else {
      const document = DOCUMENT.test(file);
      const keep = (line: string) =>
        line.includes(KEEP_UPSTREAM_NAME_MARKER) || (document && ATTRIBUTION.test(line));
      NodeFS.writeFileSync(path, rebrandText(read(file), keep));
    }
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
    await rebrand();
  }
}
