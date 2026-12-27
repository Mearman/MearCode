import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";

// Imports nothing else of this package: the thread models use it, and `peerLinks.ts` uses them.
export type UnreadableThread = Pick<OrchestrationV2AppThread, "unreadableFields">;

export const isUnreadable = (thread: UnreadableThread, field: keyof OrchestrationV2AppThread) =>
  thread.unreadableFields?.includes(field) === true;

/** The thread's place, without the path and branch that stand in for ones that cannot be read. */
export const readableThreadPlace = (
  thread: UnreadableThread & Pick<OrchestrationV2AppThread, "branch" | "worktreePath">,
) => ({
  branch: isUnreadable(thread, "branch") ? null : thread.branch,
  worktreePath: isUnreadable(thread, "worktreePath") ? null : thread.worktreePath,
});

/** The branch that a new thread can start on beside this one, or null when its place is not known. */
export const branchForNewThread = (thread: Parameters<typeof readableThreadPlace>[0]) =>
  isUnreadable(thread, "worktreePath") ? null : readableThreadPlace(thread).branch;

/**
 * The folder to show or copy as the thread's, or null when it cannot be read. The project's folder
 * is no answer then, since the thread may run somewhere else.
 */
export const shownThreadFolder = (
  thread: UnreadableThread & Pick<OrchestrationV2AppThread, "worktreePath">,
  projectFolder: string | null | undefined,
): string | null =>
  isUnreadable(thread, "worktreePath") ? null : (thread.worktreePath ?? projectFolder ?? null);
