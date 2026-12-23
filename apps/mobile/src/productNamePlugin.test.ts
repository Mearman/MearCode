import * as NodeModule from "node:module";

import { describe, expect, it } from "vite-plus/test";

import { renameProduct, UPSTREAM_PRODUCT_PATTERN } from "@t3tools/shared/productName";

const require = NodeModule.createRequire(import.meta.url);
// Babel ships no types to this package; the plugin is CommonJS.
const babel: {
  transformSync: (code: string, options: Record<string, unknown>) => { code: string };
} = require("@babel/core");
const productName: unknown = require("../babel-plugin-product-name.cjs");
const upstream = ["T3", "Code"].join(" ");
const brand = (code: string) =>
  babel.transformSync(code, {
    babelrc: false,
    configFile: false,
    filename: "/repo/apps/mobile/src/example.tsx",
    parserOpts: { plugins: ["jsx", "typescript"] },
    plugins: [[productName, { name: "MearCode" }]],
  }).code;

describe("the fork's bundle plugin", () => {
  it("renames string, template and JSX text", () => {
    const code = brand(
      `const a = "${upstream}"; const b = \`Open ${upstream} on \${host}\`; const c = <Text>${upstream}</Text>;`,
    );
    expect(code.match(UPSTREAM_PRODUCT_PATTERN)).toBeNull();
    expect(code.match(/MearCode/g)).toHaveLength(3);
  });

  it("leaves a line marked to keep upstream's name", () => {
    expect(brand(`const a = "${upstream}"; // product-name: keep`)).toContain(upstream);
  });

  it("renames commands and data names as the shared rename does", () => {
    for (const text of [
      "t3 pair",
      "Run `t3` first",
      "~/.t3/userdata",
      "systemctl status t3code.service",
      "npx t3 serve",
      "sudo npx t3@1.2.3 browser setup",
      "com.t3tools.t3code.service",
    ]) {
      expect(brand(`const a = ${JSON.stringify(text)};`)).toContain(
        JSON.stringify(renameProduct(text, "MearCode")),
      );
    }
  });
});
