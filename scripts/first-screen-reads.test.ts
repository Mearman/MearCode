// oxlint-disable effecttsgo/node-builtin-import -- Reads the apps' sources.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { expect, it } from "vite-plus/test";

import {
  type AppReads,
  MOBILE_NITRO_READS,
  MOBILE_READS,
  WEB_READS,
} from "../packages/client-runtime/benchmarks/directConnection/firstScreenReads.ts";

const ROOT = NodePath.join(import.meta.dirname, "..");
const sources = (pattern: string) =>
  NodeFS.globSync(pattern, { cwd: ROOT })
    .filter((file) => !file.includes(".test."))
    .map((file) => ({
      file: file.replaceAll(NodePath.sep, "/"),
      text: NodeFS.readFileSync(NodePath.join(ROOT, file), "utf8"),
    }));

/** Atoms that `client-runtime` makes from a subscription without naming the factory beside them. */
const DERIVED_SUBSCRIPTIONS = ["metadata", "status", "workflowsLiveAcross"];
const SUBSCRIPTIONS = new Set([
  ...DERIVED_SUBSCRIPTIONS,
  ...sources("packages/client-runtime/src/state/*.ts").flatMap(({ text }) =>
    [...text.matchAll(/(\w+)\s*[=:]\s*createEnvironment(?:Rpc)?SubscriptionAtomFamily\(/g)].flatMap(
      ([, name]) => name ?? [],
    ),
  ),
]);

const inOrder = (reads: Iterable<string>) => [...new Set(reads)].toSorted();

/** Every `file read` of a live subscription in the app, outside the screens that are never first. */
const subscriptionReads = ({ app, otherScreens }: AppReads) =>
  inOrder(
    sources(`${app}/src/**/*.{ts,tsx}`)
      .map(({ file, text }) => ({ file: file.slice(`${app}/src/`.length), text }))
      .filter(({ file }) => !otherScreens.some((folder) => file.startsWith(folder)))
      .flatMap(({ file, text }) =>
        [...text.matchAll(/\b\w+Environment(?:\.v2)?\.(\w+)\b/g)]
          .filter(([, name]) => name !== undefined && SUBSCRIPTIONS.has(name))
          .map(([read]) => `${file} ${read}`),
      ),
  );

it.each([WEB_READS, MOBILE_READS, MOBILE_NITRO_READS])(
  "lists what $app mounts on its first screen for the direct connection benchmark",
  (reads) => {
    // A subscription added to the app belongs in `firstScreen`, with firstScreens.ts, or in `later`.
    const listed = [
      ...reads.firstScreen
        .filter(({ read }) => SUBSCRIPTIONS.has(read.slice(read.lastIndexOf(".") + 1)))
        .map(({ file, read }) => `${file} ${read}`),
      ...Object.entries(reads.later).flatMap(([file, later]) =>
        later.map((read) => `${file} ${read}`),
      ),
    ];
    expect(subscriptionReads(reads)).toEqual(inOrder(listed));

    for (const { file, read } of reads.firstScreen) {
      const text = NodeFS.readFileSync(NodePath.join(ROOT, reads.app, "src", file), "utf8");
      expect(text, `${file} no longer reads ${read}`).toContain(read);
    }
  },
);
