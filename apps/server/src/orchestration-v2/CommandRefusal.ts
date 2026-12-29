import * as Predicate from "effect/Predicate";

/** How the recovery of a run cut during worktree setup words its result; a Stop words its own. */
export const CUT_DURING_SETUP_SUFFIX = "during worktree setup.";

// Matched by tag: these errors are declared by the orchestrator, which imports this module.
const DECISION_TAGS: ReadonlySet<unknown> = new Set([
  "CommandPolicyCapabilityUnsupportedError",
  "ProjectionStoreThreadNotFoundError",
  "OrchestratorThreadAlreadyExistsError",
  "OrchestratorSubagentThreadReadOnlyError",
  "OrchestratorImportedThreadReadOnlyError",
  "OrchestratorThreadFieldsUnreadableError",
  "OrchestratorThreadMovedError",
  "OrchestratorProviderSelectionBusyError",
  "ProviderAdapterRegistryLookupError",
]);

/**
 * Whether planning refused the command itself, as opposed to failing to carry it out. Only a
 * known refusal counts, so that a fault this does not recognise can be retried under the same id.
 */
export function isCommandDecision(error: unknown): boolean {
  if (!Predicate.isObject(error)) return false;
  switch (error._tag) {
    case "OrchestratorDispatchError":
    case "OrchestratorCommandRejectedError":
    case "ProviderSwitchPlanError":
    case "ThreadForkPlanError":
      // A refusal is a sentence, or nothing at all for a command this server does not handle.
      return (
        error.cause === undefined ||
        typeof error.cause === "string" ||
        isCommandDecision(error.cause)
      );
    case "OrchestratorProjectionError":
    case "OrchestratorProviderAdapterError":
      return isCommandDecision(error.cause);
    default:
      return DECISION_TAGS.has(error._tag);
  }
}

/** Why a command was refused, for a client that must not read the text. */
export function refusalReason(error: unknown): string | undefined {
  if (!Predicate.isObject(error)) return undefined;
  switch (error._tag) {
    case "OrchestratorThreadMovedError":
      return "moved";
    case "OrchestratorThreadFieldsUnreadableError":
      return "unreadable-settings";
    case "OrchestratorSubagentThreadReadOnlyError":
    case "OrchestratorImportedThreadReadOnlyError":
    case "OrchestratorThreadAboveModeLimitError":
    case "OrchestratorRuntimeModeAboveCeilingError":
      return "not-allowed";
    case "OrchestratorDispatchError":
    case "OrchestratorCommandRejectedError":
    case "OrchestratorCommandPreviouslyRejectedError":
      return typeof error.reason === "string" ? error.reason : refusalReason(error.cause);
    default:
      return undefined;
  }
}
