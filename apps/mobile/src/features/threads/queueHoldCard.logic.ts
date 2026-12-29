import {
  type HeldProviderSettings,
  queueHoldCard,
  type QueueHoldCommands,
} from "@t3tools/client-runtime/state/queue-hold";
import { resumeThread } from "@t3tools/client-runtime/state/resume-thread";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, MessageId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  type RuntimeMode,
} from "@t3tools/contracts/providerPolicy";
import type { ServerConfig } from "@t3tools/contracts/server";

import type { MessageResolver } from "../../i18n/messages";

type ResumeCommands<E> = Pick<
  Parameters<typeof resumeThread<E>>[0],
  "setRuntimeMode" | "setInteractionMode" | "startTurn"
>;

/** The hold card's text and button, with the commands of this client behind the button. */
export function threadQueueHoldCard<E>(input: {
  readonly environmentId: EnvironmentId;
  readonly projection: ThreadStructure;
  readonly serverConfig: ServerConfig | null;
  readonly workspaceMissing: boolean;
  readonly canOperate: boolean;
  /** What the composer has picked, which its Resume continues a run with too. */
  readonly picks: {
    readonly runtimeMode?: RuntimeMode | undefined;
    readonly modelSelection?: ModelSelection | undefined;
  };
  readonly commands: Pick<QueueHoldCommands<E>, "resumeQueue" | "retryWorkspacePreparation"> &
    ResumeCommands<E>;
  readonly openProviderSettings: (settings: HeldProviderSettings) => void;
  readonly newMessageId: () => MessageId;
  readonly resolve: MessageResolver;
}) {
  const { environmentId, projection, picks, commands } = input;
  const { thread, runs } = projection;
  return queueHoldCard<E>({
    environmentId,
    projection,
    config: input.serverConfig,
    workspaceMissing: input.workspaceMissing,
    canOperate: input.canOperate,
    commands: {
      resumeQueue: commands.resumeQueue,
      retryWorkspacePreparation: commands.retryWorkspacePreparation,
      continueThread: (runId) =>
        resumeThread({
          thread: {
            environmentId,
            id: thread.id,
            runtimeMode: thread.runtimeMode,
            interactionMode: thread.interactionMode,
            unreadableFields: thread.unreadableFields,
          },
          resumableRunId: runId,
          queueHeld: runs.some((run) => run.status === "queued" && run.queueHeld === true),
          runtimeMode: picks.runtimeMode ?? thread.runtimeMode,
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          modelSelection: picks.modelSelection ?? null,
          messageId: input.newMessageId(),
          createdAt: new Date().toISOString(),
          setRuntimeMode: commands.setRuntimeMode,
          setInteractionMode: commands.setInteractionMode,
          startTurn: commands.startTurn,
          resumeQueue: commands.resumeQueue,
        }),
      openProviderSettings: input.openProviderSettings,
    },
    resolve: input.resolve,
  });
}
