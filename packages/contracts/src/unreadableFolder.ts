/**
 * Stands in for a thread's or project's folder that could not be read, since an empty value would
 * mean the project's own. It cannot exist, because its parent is a file.
 */
export const UNREADABLE_WORKTREE_PATH = "/dev/null/unreadable-folder";

/** Whether the path is the stand-in or below it, so that nothing can ever be opened there. */
export const isInUnreadableFolder = (path: string): boolean =>
  path === UNREADABLE_WORKTREE_PATH || path.startsWith(`${UNREADABLE_WORKTREE_PATH}/`);

/** The text with a name in place of the stand-in, which means nothing to a person who reads it. */
export const nameUnreadableFolder = (text: string, name = "unreadable folder"): string =>
  text.replaceAll(UNREADABLE_WORKTREE_PATH, name);
