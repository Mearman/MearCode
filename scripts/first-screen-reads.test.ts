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

/** What a module exports that reaches `read`, directly or through its other declarations. */
const exportsReaching = (text: string, read: string) => {
  const declarations = text
    .split(/^(?=(?:export )?(?:async )?(?:function|const) \w)/m)
    .flatMap((source) => {
      const [, exported, name] =
        /^(export )?(?:async )?(?:function|const) (\w+)/.exec(source) ?? [];
      return name === undefined ? [] : [{ name, exported: exported !== undefined, source }];
    });
  const reaching = new Set<string>();
  for (let size = -1; size !== reaching.size;) {
    size = reaching.size;
    for (const { name, source } of declarations) {
      const words = source.match(/\w+/g) ?? [];
      if (source.includes(read) || words.some((word) => reaching.has(word))) reaching.add(name);
    }
  }
  return declarations.filter(({ name, exported }) => exported && reaching.has(name));
};

/** The files mounted for every machine that hold `read`, or import what reaches it. */
const everyMachineUsers = (
  { app, everyMachineFiles }: AppReads,
  { file, read }: AppReads["firstScreen"][number],
) => {
  const root = `${app}/src/`;
  const exported = sources(root + file).flatMap(({ text }) => exportsReaching(text, read));
  return everyMachineFiles
    .flatMap((path) => sources(root + (path.endsWith("/") ? `${path}**/*.{ts,tsx}` : path)))
    .filter(({ file: user, text }) => {
      const imported = [...text.matchAll(/^import\s([^;]*?)\sfrom\s/gm)].flatMap(
        ([, names]) => names?.match(/\w+/g) ?? [],
      );
      return user === root + file || exported.some(({ name }) => imported.includes(name));
    })
    .map(({ file: user }) => user.slice(root.length));
};

it.each([WEB_READS, MOBILE_READS, MOBILE_NITRO_READS])(
  "lists what $app asks every machine for the direct connection benchmark",
  (reads) => {
    // What such a file reads belongs in `everyEnvironment` of firstScreens.ts, with `everyMachine`.
    for (const entry of reads.firstScreen) {
      const { file, read, everyMachine = false, laterIn = [] } = entry;
      const users = everyMachineUsers(reads, entry);
      expect(users, `${file} ${read}`).toEqual(expect.arrayContaining([...laterIn]));
      const first = users.filter((user) => !laterIn.includes(user));
      expect(everyMachine, `${file} ${read} is used by [${first.join(", ")}]`).toBe(
        first.length > 0,
      );
    }
  },
);

it.each([WEB_READS, MOBILE_READS, MOBILE_NITRO_READS])(
  "lists what $app mounts on its first screen for the direct connection benchmark",
  (reads) => {
    // A subscription added to the app belongs in `firstScreen`, with firstScreens.ts, or in `later`.
    const listed = [
      ...reads.firstScreen,
      ...Object.entries(reads.later).flatMap(([file, later]) =>
        later.map((read) => ({ file, read })),
      ),
    ];
    expect(subscriptionReads(reads)).toEqual(
      inOrder(
        listed
          .filter(({ read }) => SUBSCRIPTIONS.has(read.slice(read.lastIndexOf(".") + 1)))
          .map(({ file, read }) => `${file} ${read}`),
      ),
    );

    for (const { file, read } of listed) {
      const text = NodeFS.readFileSync(NodePath.join(ROOT, reads.app, "src", file), "utf8");
      expect(text, `${file} no longer reads ${read}`).toContain(read);
    }
  },
);

it.each([WEB_READS, MOBILE_READS, MOBILE_NITRO_READS])(
  "$app leaves out what waits in low-data mode",
  ({ app, firstScreen }) => {
    for (const { file, read } of firstScreen.filter(({ waits }) => waits === "app")) {
      const text = NodeFS.readFileSync(NodePath.join(ROOT, app, "src", file), "utf8");
      expect(text, `${file} reads ${read} without inBackground`).toContain("inBackground(");
    }
  },
);
