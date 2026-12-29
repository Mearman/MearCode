// Names a fork build's own product wherever bundled source names upstream's, the mobile
// counterpart of scripts/lib/product-name-transform.ts, so no source line has to change.
// It must run before GT's plugins, which hash each message they are given.

// The pattern of UPSTREAM_PRODUCT_PATTERN (packages/shared/src/productName.ts).
const UPSTREAM_PRODUCT_PATTERN = /T3[ -]Code(?! for GitHub)/g; // product-name: keep
// The patterns of the command and data names, from the same module.
const UPSTREAM_COMMAND_PATTERN =
  /(?<![\w./@-]|npx |bunx |dlx |watch |mailbox |saved )(?!t3 connect devices)t3(?= (?:app|auth|browser|connect|doctor|environment|feedback|help|install|mcp|pair|permissions|policy|project|serve|service|start|status|theme|thread|trace|triage|uninstall|up|update|usage|workflow|--help|--version)\b|(?<=`t3)(?:\\?`| [[./<]| command))/g;
const UPSTREAM_DATA_PATTERN = /(?<=~\/\.)t3(?![\w-])|(?<![\w.])t3code(?=\.service\b)/g;
const UPSTREAM_RUNNER_PATTERN =
  /(sudo )?(?<![\w-])(?:(?:pnpm|yarn) dlx|npx|bunx) t3(?:@(?:\$\{[^}]*\}|<[^>]*>|[\w.-]+))?(?![\w-])/g;
const KEEP_UPSTREAM_NAME_MARKER = "product-name: keep";

module.exports = function productName(_babel, { name }) {
  const command = name.replace(/[^A-Za-z0-9]+/g, "").toLowerCase();
  const rename = (text) =>
    text
      .replace(UPSTREAM_PRODUCT_PATTERN, () => name)
      .replace(UPSTREAM_RUNNER_PATTERN, (_match, sudo) =>
        sudo === undefined ? command : `sudo $(command -v ${command})`,
      )
      .replace(UPSTREAM_COMMAND_PATTERN, command)
      .replace(UPSTREAM_DATA_PATTERN, command);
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
