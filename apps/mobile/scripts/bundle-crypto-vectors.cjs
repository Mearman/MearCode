// Bundles the shared crypto vectors with this app's Metro and Babel configuration, without React
// Native's start-up modules, which need a native host. Usage: node bundle-crypto-vectors.cjs <out.js>
const path = require("node:path");

const appRoot = path.resolve(__dirname, "..");
const Metro = require(require.resolve("metro", { paths: [require.resolve("expo/metro-config")] }));

async function main() {
  const [output] = process.argv.slice(2);
  const config = await require(path.join(appRoot, "metro.config.js"));
  await Metro.runBuild(
    {
      ...config,
      serializer: {
        ...config.serializer,
        getModulesRunBeforeMainModule: () => [],
        getPolyfills: () => [],
      },
    },
    {
      entry: path.resolve(appRoot, "../../packages/shared/src/testing/cryptoVectorsHermes.ts"),
      out: path.resolve(output),
      platform: "ios",
      dev: false,
      minify: false,
    },
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
