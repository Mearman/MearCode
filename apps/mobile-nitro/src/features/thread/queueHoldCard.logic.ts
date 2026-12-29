import {
  type HeldProviderSettings,
  queueHoldCard,
  type QueueHoldCommands,
} from "@t3tools/client-runtime/state/queue-hold";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import type { M } from "gt-i18n";

/** apps/mobile's threadQueueHoldCard: the text and button, with this client's commands behind it. */
export function threadQueueHoldCard<E>(input: {
  readonly environmentId: EnvironmentId;
  readonly projection: ThreadStructure;
  readonly serverConfig: ServerConfig | null;
  readonly workspaceMissing: boolean;
  readonly canOperate: boolean;
  readonly commands: Pick<QueueHoldCommands<E>, "resumeQueue" | "retryWorkspacePreparation"> & {
    /** The composer's Resume, which continues the run it finds and then releases the queue. */
    readonly resumeThread: () => ReturnType<QueueHoldCommands<E>["continueThread"]>;
  };
  /** Closes the sheet the card is in before another page opens. */
  readonly onLeave?: (() => void) | undefined;
  readonly openProviderSettings: (settings: HeldProviderSettings) => void;
  readonly resolve: M;
}) {
  const { commands } = input;
  return queueHoldCard<E>({
    environmentId: input.environmentId,
    projection: input.projection,
    config: input.serverConfig,
    workspaceMissing: input.workspaceMissing,
    canOperate: input.canOperate,
    commands: {
      resumeQueue: commands.resumeQueue,
      retryWorkspacePreparation: commands.retryWorkspacePreparation,
      continueThread: commands.resumeThread,
      openProviderSettings: (settings) => {
        input.onLeave?.();
        input.openProviderSettings(settings);
      },
    },
    resolve: input.resolve,
  });
}
