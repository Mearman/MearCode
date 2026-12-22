// Names a fork build's own product wherever bundled source names upstream's, the mobile
// counterpart of scripts/lib/product-name-transform.ts, so no source line has to change.
// It must run before GT's plugins, which hash each message they are given.

// The pattern of UPSTREAM_PRODUCT_PATTERN (packages/shared/src/productName.ts).
const UPSTREAM_PRODUCT_PATTERN = /T3[ -]Code(?! for GitHub)/g; // product-name: keep
const KEEP_UPSTREAM_NAME_MARKER = "product-name: keep";

module.exports = function productName(_babel, { name }) {
  const rename = (text) => text.replace(UPSTREAM_PRODUCT_PATTERN, () => name);
  return {
    name: "t3code:product-name",
    visitor: {
      Program: {
        enter(program, state) {
          const filename = state.file.opts.filename ?? "";
          if (filename.includes("node_modules")) return;
          const lines = state.file.code.split("\n");
          const kept = (node) =>
            node.loc !== undefined &&
            node.loc !== null &&
            lines[node.loc.start.line - 1].includes(KEEP_UPSTREAM_NAME_MARKER);
          // A whole-program pass, so every string is renamed before a later plugin reads it.
          program.traverse({
            "StringLiteral|JSXText"(path) {
              const value = rename(path.node.value);
              if (kept(path.node) || value === path.node.value) return;
              path.node.value = value;
              path.node.extra = undefined;
            },
            TemplateElement(path) {
              const { raw, cooked } = path.node.value;
              if (kept(path.node) || rename(raw) === raw) return;
              path.node.value = {
                raw: rename(raw),
                cooked: typeof cooked === "string" ? rename(cooked) : cooked,
              };
            },
          });
        },
      },
    },
  };
};
