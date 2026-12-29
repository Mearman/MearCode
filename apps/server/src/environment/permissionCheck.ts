import * as Effect from "effect/Effect";

import { type BlockedPath, BlockedPaths } from "../process/blockedPaths.ts";
import { ProbeDeadline, ProbeSlots } from "../process/probeSlots.ts";
import type * as ProjectService from "../project/ProjectService.ts";

export interface PermissionCheck {
  /** False when a place that does not answer kept others from being checked. */
  readonly complete: boolean;
  readonly blocked: ReadonlyArray<BlockedPath>;
}

/**
 * Asks again about every place listed as blocked, looks into every project folder, and answers with
 * what this server cannot use. Only the server's own process can tell: macOS decides by the program
 * that started it.
 */
export const checkPermissions = Effect.fn("environment.checkPermissions")(function* (
  projects: Pick<ProjectService.ProjectService["Service"], "checkFoldersNow">,
  options?: { readonly onlyIfDue: true },
): Effect.fn.Return<PermissionCheck> {
  const blockedPaths = yield* BlockedPaths;
  const allAnswered = yield* blockedPaths.askAgain(yield* ProbeDeadline);
  const allLookedInto = yield* projects.checkFoldersNow(options);
  // While a call hangs, no listed place is asked again.
  const hangs = (yield* ProbeSlots).anyOverdue();
  return { complete: allAnswered && allLookedInto && !hangs, blocked: blockedPaths.current() };
});
