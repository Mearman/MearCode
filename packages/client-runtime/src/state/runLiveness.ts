import type { ProjectId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  RUN_LIVENESS_STATES,
  type OrchestrationV2RunLiveness,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  firstListedModel,
  isProviderRunnable,
  type ModelListSource,
} from "@t3tools/shared/listedModels";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { threadRuntimeIsActive, type EnvironmentThreadShell } from "./models.ts";
import { resolveProviderInstanceDisplayName } from "./providerInstanceDisplay.ts";

type LivenessThread = Pick<EnvironmentThreadShell, "runtime"> & {
  readonly runLiveness?: OrchestrationV2RunLiveness | undefined;
};

/**
 * What the server says the active run is short of: it has not started, it is quiet, or it is quiet
 * while a command or tool still runs. Null while it makes progress, for a server that says nothing
 * about it, and for a state this build does not know.
 */
export function runLivenessKind(
  thread: LivenessThread,
): "not_started" | "quiet" | "running_work" | null {
  const { runLiveness } = thread;
  if (runLiveness === undefined || !threadRuntimeIsActive(thread.runtime)) return null;
  const state = RUN_LIVENESS_STATES.find((known) => known === runLiveness.state);
  if (state === undefined) return null;
  return state === "quiet" && runLiveness.lastSeen?.running === true ? "running_work" : state;
}

export interface RunLivenessPresentation {
  readonly kind: NonNullable<ReturnType<typeof runLivenessKind>>;
  readonly runId: RunId;
  /** Names this one silence, so a dismissed notice returns for the next one. */
  readonly key: string;
  readonly title: string;
  readonly description: string;
}

function lastSeenText(lastSeen: OrchestrationV2RunLiveness["lastSeen"], resolve: M): string {
  if (lastSeen === undefined) return resolve(msg("Nothing was seen since the turn started."));
  const { label } = lastSeen;
  switch (lastSeen.type) {
    case "assistant_message":
      return resolve(msg("Last seen: a reply."));
    case "reasoning":
      return resolve(msg("Last seen: thinking."));
    case "command_execution":
      return label === undefined
        ? resolve(msg("Last seen: a command."))
        : resolve(msg`Last seen: the command ${{ label }}`);
    case "file_change":
      return resolve(msg("Last seen: a file change."));
    default:
      return label === undefined
        ? resolve(msg("Last seen: a step of the turn."))
        : resolve(msg`Last seen: ${{ label }}`);
  }
}

/** The notice for an active run that is quiet or has not started. */
export function presentRunLiveness(
  thread: LivenessThread,
  formatTime: (iso: string) => string,
  resolve: M = mSource,
): RunLivenessPresentation | null {
  const kind = runLivenessKind(thread);
  const { runLiveness } = thread;
  const runId = thread.runtime?.activeRunId;
  if (kind === null || runLiveness === undefined || runId == null) return null;
  const time = formatTime(runLiveness.since);
  const base = { kind, runId, key: `${runId}:${runLiveness.state}:${runLiveness.since}` };
  if (kind === "not_started") {
    return {
      ...base,
      title: resolve(msg`The agent has not started since ${{ time }}`),
      description:
        runLiveness.phase === "workspace"
          ? resolve(msg("The folder is still being prepared."))
          : runLiveness.phase === "session"
            ? resolve(msg("The provider did not open a session, so it has not seen the message."))
            : resolve(
                msg(
                  "The provider did not confirm the message. It may have seen it, so a retry can repeat work.",
                ),
              ),
    };
  }
  if (kind === "running_work") {
    const label = runLiveness.lastSeen?.label;
    return {
      ...base,
      title:
        label === undefined
          ? resolve(msg("A step of the turn is still running"))
          : resolve(msg`Still running: ${{ label }}`),
      description: resolve(msg`Nothing else was reported since ${{ time }}.`),
    };
  }
  return {
    ...base,
    title: resolve(msg`The agent has been quiet since ${{ time }}`),
    description: lastSeenText(runLiveness.lastSeen, resolve),
  };
}

export interface ProviderChoice {
  readonly instanceId: ProviderInstanceId;
  readonly label: string;
  readonly modelSelection: ModelSelection;
}

/** The other providers that can run in the project now, each with the model its picker lists first. */
export function otherProviderChoices(
  source: ModelListSource | null | undefined,
  projectId: ProjectId,
  currentInstanceId: ProviderInstanceId,
): ReadonlyArray<ProviderChoice> {
  if (source == null) return [];
  return source.providers.flatMap((provider) => {
    if (
      provider.instanceId === currentInstanceId ||
      !isProviderRunnable(source, projectId, provider)
    ) {
      return [];
    }
    const modelSelection = firstListedModel(source, projectId, provider.instanceId);
    return modelSelection?.instanceId === provider.instanceId
      ? [
          {
            instanceId: provider.instanceId,
            label: resolveProviderInstanceDisplayName(provider),
            modelSelection,
          },
        ]
      : [];
  });
}
