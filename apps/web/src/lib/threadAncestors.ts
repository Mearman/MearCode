import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";

/** The threads above `threadRef`, nearest first, as far as `read` knows them. */
export function threadAncestors<
  Shell extends Pick<OrchestrationV2ThreadShell, "lineage" | "title">,
>(
  threadRef: ScopedThreadRef,
  read: (ref: ScopedThreadRef) => Shell | null,
): Array<{ readonly ref: ScopedThreadRef; readonly title: string }> {
  const ancestors: Array<{ readonly ref: ScopedThreadRef; readonly title: string }> = [];
  const seen = new Set([scopedThreadKey(threadRef)]);
  let parentId = read(threadRef)?.lineage.parentThreadId;
  while (parentId) {
    const ref = scopeThreadRef(threadRef.environmentId, parentId);
    const shell = read(ref);
    if (shell === null || seen.has(scopedThreadKey(ref))) break;
    seen.add(scopedThreadKey(ref));
    ancestors.push({ ref, title: shell.title });
    parentId = shell.lineage.parentThreadId;
  }
  return ancestors;
}
