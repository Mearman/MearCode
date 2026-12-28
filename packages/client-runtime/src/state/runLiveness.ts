import type { ProjectId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  RUN_LIVENESS_STATES,
  type RunLivenessState,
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
 * What the server says the active run is short of: it has not started, it is held back until a limit
 * ends or a slot is free, it is quiet, or it is quiet while a command or tool still runs. Null while
 * it makes progress, for a server that says nothing about it, and for a state this build does not
 * know.
 */
export function runLivenessKind(thread: LivenessThread): RunLivenessState | "running_work" | null {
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

/** What an unstarted run waits for. A Stop does not end an earlier step, so a retry waits too. */
function notStartedText(
  { phase, lastSeen }: Pick<OrchestrationV2RunLiveness, "phase" | "lastSeen">,
  resolve: M,
): string {
  switch (phase) {
    case "workspace":
      return resolve(msg("The folder is still being prepared."));
    case "session":
      return resolve(msg("The provider did not open a session, so it has not seen the message."));
    case "prompt":
      return resolve(
        msg(
          "The provider did not confirm the message. It may have seen it, so a retry can repeat work.",
        ),
      );
    case "earlier_step":
      return lastSeen?.type === "provider-turn.interrupt"
        ? resolve(
            msg(
              "Stopping earlier work of the thread has not finished. The message waits for it, and so does a retry.",
            ),
          )
        : resolve(
            msg(
              "An earlier step of the thread has not finished. The message waits for it, and so does a retry.",
            ),
          );
    case "retrying":
      return resolve(
        msg("The server has not managed to start the turn, and it keeps trying by itself."),
      );
    default:
      return resolve(msg("The server has not said what the message waits for."));
  }
}

/** The notice for an active run that is quiet or has not started. */
export function presentRunLiveness(
  thread: LivenessThread,
  format: {
    readonly time: (iso: string) => string;
    /** For a time to come, which can be on another day. */
    readonly upcoming: (iso: string) => string;
  },
  resolve: M = mSource,
): RunLivenessPresentation | null {
  const kind = runLivenessKind(thread);
  const { runLiveness } = thread;
  const runId = thread.runtime?.activeRunId;
  if (kind === null || runLiveness === undefined || runId == null) return null;
  const time = format.time(runLiveness.since);
  const base = { kind, runId, key: `${runId}:${runLiveness.state}:${runLiveness.since}` };
  if (kind === "usage_limit") {
    return {
      ...base,
      title:
        runLiveness.resetAt === undefined
          ? resolve(msg("Waiting for the provider's usage limit"))
          : resolve(
              msg`Usage limit reached. Resets ${{ time: format.upcoming(runLiveness.resetAt) }}`,
            ),
      description: resolve(msg("The task has not started. It starts by itself after the limit.")),
    };
  }
  if (kind === "waiting_slot") {
    return {
      ...base,
      title: resolve(msg`Waiting to start since ${{ time }}`),
      description: resolve(msg("Other agents are starting first. This one starts by itself.")),
    };
  }
  if (kind === "not_started") {
    return {
      ...base,
      title: resolve(msg`The agent has not started since ${{ time }}`),
      description: notStartedText(runLiveness, resolve),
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
