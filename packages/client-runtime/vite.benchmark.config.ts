import "vite-plus/test/config";
import { defineConfig } from "vite-plus";

import packageConfig from "./vite.config.ts";

/** Benchmarks against real servers, which the package's cached suite leaves out. */
export default defineConfig({
  test: {
    ...packageConfig.test,
    include: ["benchmarks/**/*.benchmark.ts"],
    // Starts three servers, plays nine agent turns and connects seven clients over links with real delays.
    testTimeout: 400_000,
  },
});
