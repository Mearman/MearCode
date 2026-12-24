import * as NodeModule from "node:module";

import { describe, expect, it } from "vite-plus/test";

import packageJson from "../package.json" with { type: "json" };

// Expo loads app.config.ts through require, which skips an export that names only `import`.
describe("package exports", () => {
  const require = NodeModule.createRequire(import.meta.url);

  it.each(Object.keys(packageJson.exports))("%s resolves through require", (subpath) => {
    expect(() => require.resolve(`${packageJson.name}${subpath.slice(1)}`)).not.toThrow();
  });
});
