// The minimums are the supported ranges in each package's SECURITY.md, e.g.
// https://github.com/paulmillr/noble-hashes/blob/main/SECURITY.md. Third-party packages in the
// lockfile may still bring their own older copy; this covers what the workspace itself asks for.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- reads the lockfile as text.
import * as NodeFS from "node:fs";

import { expect, it } from "vite-plus/test";

const MINIMUM: Record<string, readonly [major: number, minor: number]> = {
  "@noble/ciphers": [2, 5],
  "@noble/curves": [2, 4],
  "@noble/hashes": [2, 5],
};

it("locks only supported @noble releases for the workspace's own dependencies", () => {
  const lockfile = NodeFS.readFileSync(new URL("../pnpm-lock.yaml", import.meta.url), "utf8");
  // Only an importer's dependency has a name at six spaces with its specifier below it.
  const locked = [
    ...lockfile.matchAll(
      /^ {6}'(@noble\/[^']+)':\n {8}specifier: .*\n {8}version: (\d+)\.(\d+)\./gmu,
    ),
  ].map(([, name, major, minor]) => ({ name: name!, major: Number(major), minor: Number(minor) }));
  const unsupported = locked.filter(({ name, major, minor }) => {
    const [minimumMajor, minimumMinor] = MINIMUM[name]!;
    return major < minimumMajor || (major === minimumMajor && minor < minimumMinor);
  });

  expect(new Set(locked.map(({ name }) => name))).toEqual(new Set(Object.keys(MINIMUM)));
  expect(unsupported).toEqual([]);
});
