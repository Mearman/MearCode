// A fork's database migrations run ahead of upstream's, and upstream refuses a database holding
// migrations it does not know. So a fork must never open upstream's data folder, however it was named.
// oxlint-disable effecttsgo/node-builtin-import -- the desktop app resolves its home before any Effect runtime.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { IS_FORK_PRODUCT, PRODUCT_NAME, UPSTREAM_PRODUCT_NAME } from "./productName.ts";

// Symlinks and letter case resolved as far as the path exists.
function canonical(path: string): string {
  try {
    return NodeFS.realpathSync.native(path);
  } catch {
    const parent = NodePath.dirname(path);
    return parent === path ? path : NodePath.join(canonical(parent), NodePath.basename(path));
  }
}

/** Upstream's data folder under `homeDirectory`. */
export const upstreamHome = (homeDirectory: string) => NodePath.join(homeDirectory, ".t3");

/** The path of `directory` relative to `parent`, however each is named, or undefined when it is outside. */
export function pathWithin(directory: string, parent: string): string | undefined {
  const relative = NodePath.relative(
    canonical(NodePath.resolve(parent)),
    canonical(NodePath.resolve(directory)),
  );
  return !NodePath.isAbsolute(relative) && relative.split(NodePath.sep)[0] !== ".."
    ? relative
    : undefined;
}

/** Whether `directory` is upstream's data folder under `homeDirectory`, or inside it. */
export function isWithinUpstreamHome(directory: string, homeDirectory: string): boolean {
  return pathWithin(directory, upstreamHome(homeDirectory)) !== undefined;
}

/** Throws when this is a fork build and `baseDir` is upstream's data folder. */
export function assertOwnHome(baseDir: string, homeDirectory: string): void {
  if (!IS_FORK_PRODUCT || !isWithinUpstreamHome(baseDir, homeDirectory)) return;
  throw new Error(
    `${PRODUCT_NAME} does not open ${UPSTREAM_PRODUCT_NAME}'s data folder (${baseDir}): it would ` +
      `upgrade the database past what ${UPSTREAM_PRODUCT_NAME} can read. Unset T3CODE_HOME, or ` +
      `pass another --base-dir.`,
  );
}
