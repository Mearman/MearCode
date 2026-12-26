/**
 * Providers forget background work once it ends, so each keeps the ids it listed to tell a finished
 * task from an id it never saw. The history is bounded and ends with the provider session.
 */
export const LISTED_TASK_IDS_MAX = 256;

/** Records `key`, forgetting the least recently listed one beyond the bound. */
export function rememberListedTaskId(listed: Set<string>, key: string): void {
  listed.delete(key);
  listed.add(key);
  for (const oldest of listed) {
    if (listed.size <= LISTED_TASK_IDS_MAX) break;
    listed.delete(oldest);
  }
}
