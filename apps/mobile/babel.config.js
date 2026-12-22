const { precomputeMessages, lowerTaggedTemplates } = require("@generaltranslation/compiler/babel");

module.exports = function (api) {
  // A fork build names its own product (babel-plugin-product-name.cjs).
  const productName = api.cache.using(() => process.env.T3CODE_DESKTOP_PRODUCT_NAME?.trim() ?? "");
  const branding = productName ? [["./babel-plugin-product-name.cjs", { name: productName }]] : [];
  return {
    // GT's plugins run before the preset's compiler. The first hashes each message at build time,
    // which Hermes is slow to do on a phone. The second turns tagged templates into calls: React
    // Compiler skips a component that holds a tagged template with a value in it.
    plugins: [...branding, precomputeMessages, lowerTaggedTemplates],
    presets: [["babel-preset-expo", { unstable_transformImportMeta: true }]],
  };
};
