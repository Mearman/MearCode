import { build } from "esbuild";
import { writeFileSync } from "node:fs";
await build({ entryPoints: ["page.tsx"], bundle: true, outfile: "dist/page.js", format: "esm", jsx: "automatic", define: { "process.env.NODE_ENV": '"development"' } });
writeFileSync("dist/index.html", '<!doctype html><meta charset="utf-8"><body><script type="module" src="/page.js"></script>');
writeFileSync("dist/guest.html", "<!doctype html><title>guest</title>guest");
