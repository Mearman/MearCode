// Bundles define this from the build's product name (scripts/lib/product-name-define.ts).
declare const __T3CODE_DESKTOP_PRODUCT_NAME__: string | undefined;

// Set by scripts/lib/product-name-define.ts: true only for a build that is provably upstream's.
declare const __T3CODE_BUILD_PROVABLY_UPSTREAM__: boolean | undefined;

/**
 * Whether this build is provably upstream's: built with no product name of its own and with
 * upstream's release repository. Anything else, including a build with no such fact at all, is
 * not, so a feature that must stay off outside upstream (usage data) fails closed.
 */
export const IS_PROVABLY_UPSTREAM_BUILD: boolean =
  typeof __T3CODE_BUILD_PROVABLY_UPSTREAM__ === "undefined"
    ? false
    : __T3CODE_BUILD_PROVABLY_UPSTREAM__;

export const UPSTREAM_PRODUCT_NAME = "T3 Code"; // product-name: keep

/**
 * Upstream's product name in any spelling (spaced or hyphenated). T3's own GitHub App keeps its
 * real name, so "T3 Code for GitHub" is not matched. Global, so use it with `replace` or
 * `matchAll`, never `test`.
 */
export const UPSTREAM_PRODUCT_PATTERN = /T3[ -]Code(?! for GitHub)/g; // product-name: keep

/**
 * Upstream's command where text tells someone to run it: before a subcommand, or alone or before an
 * argument in inline code. A package runner's `npx t3` names the published package, and settings
 * search terms name the T3 Connect service in lower case, so both stay. Global, as above.
 */
const UPSTREAM_COMMAND_PATTERN =
  /(?<![\w./@-]|npx |bunx |dlx |watch |mailbox |saved )(?!t3 connect devices)t3(?= (?:app|auth|browser|connect|doctor|environment|feedback|help|import|install|mcp|pair|permissions|policy|project|serve|service|start|status|theme|thread|trace|triage|uninstall|up|update|usage|workflow|--help|--version)\b|(?<=`t3)(?:\\?`| [[./<]| command))/g;

/** Upstream's home folder and Linux service unit, as text shows them to people. Global, as above. */
const UPSTREAM_DATA_PATTERN =
  /(?<=(?:~\/|\$HOME\\|%USERPROFILE%\\)\.)t3(?![\w-])|(?<![\w.])t3code(?=\.service\b)/g;

/**
 * A package runner fetching upstream's CLI, at any version. A fork publishes no package, so text
 * names its installed command instead. Global, as above.
 */
const UPSTREAM_RUNNER_PATTERN =
  /(sudo )?(?<![\w-])(?:(?:pnpm|yarn) dlx|npx|bunx) t3(?:@(?:\$\{[^}]*\}|<[^>]*>|[\w.-]+))?(?![\w-])/g;

/** `code` with upstream's command, home folder and service unit replaced by those of `name`. */
export function renameCommand(code: string, name: string): string {
  const command = name.replace(/[^A-Za-z0-9]+/g, "").toLowerCase();
  // `sudo` searches its own PATH, which need not hold the folder an installed command is in. No
  // quotes: the text may be the inside of a string literal in source.
  return code
    .replace(UPSTREAM_RUNNER_PATTERN, (_match, sudo) =>
      sudo === undefined ? command : `sudo $(command -v ${command})`,
    )
    .replace(UPSTREAM_COMMAND_PATTERN, command)
    .replace(UPSTREAM_DATA_PATTERN, command);
}

/** The product name this build shows: upstream's, or the fork build's own. */
export const PRODUCT_NAME: string =
  typeof __T3CODE_DESKTOP_PRODUCT_NAME__ === "undefined"
    ? UPSTREAM_PRODUCT_NAME
    : __T3CODE_DESKTOP_PRODUCT_NAME__;

/** Whether this build is a fork under its own name, so T3's marks and channels are not shown. */
export const IS_FORK_PRODUCT = PRODUCT_NAME !== UPSTREAM_PRODUCT_NAME;

/** `text` with upstream's product name, command and data names replaced by those of `name`. */
export function renameProduct(text: string, name: string): string {
  if (name === UPSTREAM_PRODUCT_NAME) return text;
  return renameCommand(text.replace(UPSTREAM_PRODUCT_PATTERN, name), name);
}

/** Names this build's own product wherever `text` names upstream's. */
export function brandText(text: string): string {
  return renameProduct(text, PRODUCT_NAME);
}
