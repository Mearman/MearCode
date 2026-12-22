const { precomputeMessages, lowerTaggedTemplates } = require("@generaltranslation/compiler/babel");

module.exports = function (api) {
  api.cache(true);
  // A fork build names its own product (babel-plugin-product-name.cjs). Tools that load this file
  // themselves pass a minimal `api`, so only `cache(true)` may be called on it.
  const productName = process.env.T3CODE_DESKTOP_PRODUCT_NAME?.trim() ?? "";
  const branding = productName ? [["./babel-plugin-product-name.cjs", { name: productName }]] : [];
  return {
    // GT's plugins run before the preset's compiler. The first hashes each message at build time,
    // which Hermes is slow to do on a phone. The second turns tagged templates into calls: React
    // Compiler skips a component that holds a tagged template with a value in it.
    plugins: [...branding, precomputeMessages, lowerTaggedTemplates],
    presets: [["babel-preset-expo", { unstable_transformImportMeta: true }]],
  };
};
