import type { AcpAdapterFlavor } from "@t3tools/provider-acp/server/adapter";
import type { AcpToolCallState } from "@t3tools/provider-acp/server/runtimeModel";
import * as Predicate from "effect/Predicate";

import type { AcpRegistrySettings } from "../settings.ts";

const ANTIGRAVITY_REGISTRY_AGENT_ID = "antigravity-acp";
const ANTIGRAVITY_COMMAND = /^(?:agy|antigravity)(?:\.(?:exe|cmd|bat))?$/i;

// agy keeps its own `schedule` call in progress until the wake fires, then replies by itself.
const ANTIGRAVITY_SCHEDULE_TITLES: ReadonlySet<string> = new Set([
  "Run schedule",
  "Running schedule",
]);

/** The registry's `antigravity-acp` agent, or a local `agy` or `antigravity` command. */
export function isAntigravityAgent(settings: AcpRegistrySettings): boolean {
  return settings.source === "local"
    ? ANTIGRAVITY_COMMAND.test(settings.commandPath.split(/[\\/]/).pop() ?? "")
    : settings.agentId === ANTIGRAVITY_REGISTRY_AGENT_ID;
}

/**
 * The agent goes on running a command or a scheduled wake after its prompt ends, and replies by
 * itself when it finishes. A daemon may never finish. Mirrors `antigravityToolOutlivesPrompt` in
 * apps/server's AntigravityProtocol.ts, which this package cannot import: keep the two in step.
 */
export function antigravityToolOutlivesPrompt(toolCall: AcpToolCallState): boolean {
  if (toolCall.title !== undefined && ANTIGRAVITY_SCHEDULE_TITLES.has(toolCall.title)) return true;
  return antigravityCommandOutlivesPrompt(toolCall);
}

/** A non-daemon command the agent awaits; unlike a schedule, it reports progress while it runs. Mirrors the server's `antigravityCommandOutlivesPrompt`. */
export function antigravityCommandOutlivesPrompt(toolCall: AcpToolCallState): boolean {
  if (toolCall.title !== undefined && ANTIGRAVITY_SCHEDULE_TITLES.has(toolCall.title)) return false;
  const input = toolCall.data.rawInput;
  return toolCall.kind === "execute" && !(Predicate.isObject(input) && input.IsDaemon === true);
}

/** How the agent behaves once its prompt has ended; the same for the registry agent and a local `agy`. */
export const ANTIGRAVITY_FLAVOR = {
  wakeOnDetachedRequest: true,
  replyEndsWithUsageUpdate: true,
  toolOutlivesPrompt: antigravityToolOutlivesPrompt,
  // agy sometimes loses the terminal update or wake for a background command, which would hold
  // the turn in Working forever. 30 minutes still leaves long commands room.
  postSettleCommandHold: {
    timeout: "30 minutes",
    isCommand: antigravityCommandOutlivesPrompt,
  },
} as const satisfies Partial<AcpAdapterFlavor>;
