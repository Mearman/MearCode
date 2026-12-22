// @ts-expect-error -- Babel ships no types to this package.
import { transformSync } from "@babel/core";
import { describe, expect, it } from "vite-plus/test";

import { UPSTREAM_PRODUCT_PATTERN } from "@t3tools/shared/productName";

// @ts-expect-error -- a CommonJS Babel plugin.
import productName from "../babel-plugin-product-name.cjs";

const upstream = ["T3", "Code"].join(" ");
const brand = (code: string) =>
  transformSync(code, {
    babelrc: false,
    configFile: false,
    filename: "/repo/apps/mobile/src/example.tsx",
    parserOpts: { plugins: ["jsx", "typescript"] },
    plugins: [[productName, { name: "MearCode" }]],
  })?.code as string;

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
});
