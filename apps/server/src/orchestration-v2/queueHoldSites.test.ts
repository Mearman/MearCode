// oxlint-disable effecttsgo/node-builtin-import -- reads the server's own sources
import * as NodeFS from "node:fs";

import { describe, expect, it } from "vite-plus/test";

const sources = (directory: URL): ReadonlyArray<URL> =>
  NodeFS.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return sources(new URL(`${entry.name}/`, directory));
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")
      ? [new URL(entry.name, directory)]
      : [];
  });

describe("queue hold sites", () => {
  // Writing the flag by hand holds a run with no cause, or releases it and leaves a stale one.
  it("holds and releases only through the shared helpers, which keep the cause in step", () => {
    const offenders = sources(new URL("../", import.meta.url)).filter((file) =>
      /queueHeld: (?:true|false)\b/.test(NodeFS.readFileSync(file, "utf8")),
    );
    expect(offenders.map((file) => file.pathname.split("/src/").at(-1))).toEqual([]);
  });
});
