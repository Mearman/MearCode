// Bundles the shared crypto vectors with this app's Metro and Babel configuration and the Hermes
// transform profile Expo's export selects, without React Native's start-up modules, which need a
// native host. Usage: node bundle-crypto-vectors.cjs <out.js>
const path = require("node:path");

const appRoot = path.resolve(__dirname, "..");
const Metro = require(require.resolve("metro", { paths: [require.resolve("expo/metro-config")] }));

async function main() {
  const [output] = process.argv.slice(2);
  const config = await require(path.join(appRoot, "metro.config.js"));
  const { code } = await Metro.runBuild(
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
      // What Expo's export passes for a Hermes app. Without the engine, Babel picks the profile
      // for the older Hermes, which rewrites the classes the shipped app keeps.
      customTransformOptions: { engine: "hermes" },
      unstable_transformProfile: "hermes-stable",
    },
  );
  // `@noble` declares SHA-256 as a class, which the older profile rewrites into a function. The
  // match starts a line so that a class in a comment does not count.
  if (!/^\s*class _SHA256 extends /m.test(code)) {
    throw new Error("`@noble`'s SHA-256 is not a native class, so the Hermes profile is lost.");
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
