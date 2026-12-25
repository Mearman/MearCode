import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import type {
  OrchestrationV2LinkOrigin,
  OrchestrationV2ThreadShell,
  OrchestrationV2ThreadShellSnapshot,
} from "@t3tools/contracts/orchestrationV2";
import { isRuntimeModeAbove, type RuntimeMode } from "@t3tools/contracts/providerPolicy";

import type * as ServerSettings from "../serverSettings.ts";

/** The `ceiling` the administrator's policy puts on links here, undefined when it lowers none. */
export const linkCeilingOf = (
  settings: Pick<ServerSettings.ServerSettingsService["Service"], "managedPolicy">,
): RuntimeMode | undefined => {
  const ceiling = settings.managedPolicy?.limits?.maxRuntimeMode;
  return ceiling === "full-access" ? undefined : ceiling;
};

/**
 * The level a link has on this environment: its own, or the administrator's
 * `limits.maxRuntimeMode` (`ceiling`) where that is lower. A thread's origin that a person here
 * took over is theirs, so it has full access. Undefined when the origin records no level.
 * Ask at the moment of the check and keep no answer: a policy can change.
 */
export const linkAccessHere = (
  link: AuthMcpClientAccess | Pick<OrchestrationV2LinkOrigin, "access" | "adopted"> | undefined,
  ceiling: RuntimeMode | undefined,
): AuthMcpClientAccess | undefined => {
  if (typeof link === "object" && link.adopted === true) return "full-access";
  const access = typeof link === "object" ? link.access : link;
  if (access === undefined || access === "read-only") return access;
  return ceiling !== undefined && isRuntimeModeAbove(access, ceiling) ? ceiling : access;
};

/**
 * Whether a link, or work with this origin, has full access here. A full-access link's agents
 * run as this environment's user; anything less changes only what its own link started.
 */
export const linkHasFullAccessHere = (
  link: Parameters<typeof linkAccessHere>[0],
  ceiling: RuntimeMode | undefined,
): boolean => linkAccessHere(link, ceiling) === "full-access";

/** The shell as clients get it: `linkLimited` set where the policy or the link holds it back. */
export const withLinkAnswer = (
  shell: OrchestrationV2ThreadShell,
  ceiling: RuntimeMode | undefined,
): OrchestrationV2ThreadShell =>
  ceiling !== undefined &&
  shell.linkOrigin !== undefined &&
  !linkHasFullAccessHere(shell.linkOrigin, ceiling)
    ? { ...shell, linkLimited: true }
    : shell;

export const withLinkAnswers = (
  snapshot: OrchestrationV2ThreadShellSnapshot,
  ceiling: RuntimeMode | undefined,
): OrchestrationV2ThreadShellSnapshot =>
  ceiling === undefined
    ? snapshot
    : {
        ...snapshot,
        threads: snapshot.threads.map((shell) => withLinkAnswer(shell, ceiling)),
        archivedThreads: snapshot.archivedThreads.map((shell) => withLinkAnswer(shell, ceiling)),
      };
