import { pathWithin } from "@t3tools/shared/upstreamHome";
import type * as Path from "effect/Path";

/** Which paths still belong to the home an import reads, and where the copy may point instead. */
export interface SourcePaths {
  /** Inside the source home. */
  readonly insideHome: (path: string) => boolean;
  /** Inside the source home, or a folder its settings put worktrees in. */
  readonly inside: (path: string) => boolean;
  /** Whether `text` names the source home anywhere, such as in a command. */
  readonly mentionsHome: (text: string) => boolean;
  /** The same place under the destination home. Nothing is created there. */
  readonly detach: (path: string) => string;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function makeSourcePaths(input: {
  readonly path: Path.Path;
  /** The source home as it was named, and with its symlinks resolved. */
  readonly sourceHomes: ReadonlyArray<string>;
  readonly destinationHome: string;
  readonly homeDirectory: string;
  readonly worktreeDirectories: ReadonlyArray<string>;
}): SourcePaths {
  const { path } = input;
  const spellings = input.sourceHomes.flatMap((home) => {
    const fromUser = path.relative(input.homeDirectory, home);
    return fromUser === "" || fromUser.startsWith("..") || path.isAbsolute(fromUser)
      ? [home]
      : [
          home,
          ...["~", "$HOME", "${HOME}", "%USERPROFILE%"].map((user) => path.join(user, fromUser)),
        ];
  });
  const mention = new RegExp(
    `(?:${[...new Set(spellings)].map(escapeRegExp).join("|")})(?![\\w.-])`,
    "i",
  );
  const absolute = (value: string) =>
    /^~(?=[\\/]|$)/.test(value) ? path.join(input.homeDirectory, value.slice(1)) : value;
  const within = (value: string, parent: string) => {
    const target = absolute(value);
    return path.isAbsolute(target) ? pathWithin(target, parent) : undefined;
  };
  const home = input.sourceHomes[0]!;
  const insideHome = (value: string) => within(value, home) !== undefined;
  return {
    insideHome,
    inside: (value) =>
      insideHome(value) ||
      input.worktreeDirectories.some((directory) => within(value, directory) !== undefined),
    mentionsHome: (text) => mention.test(text) || insideHome(text),
    detach: (value) => {
      const relative = within(value, home);
      return relative === undefined
        ? path.join(input.destinationHome, "worktrees", path.basename(value))
        : path.join(input.destinationHome, relative);
    },
  };
}
