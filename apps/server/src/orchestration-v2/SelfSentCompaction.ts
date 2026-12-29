import {
  idleCompactionOf,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";

import type { ProjectionStoreV2Error, ProjectionStoreV2Shape } from "./ProjectionStore.ts";

type CompactionRun = Pick<OrchestrationV2Run, "id" | "threadId" | "userMessageId">;

/** Whether the run is a `/compact` that nobody asked for. */
export const isSelfSentCompaction = Effect.fn("SelfSentCompaction.isSelfSentCompaction")(function* (
  projections: Pick<ProjectionStoreV2Shape, "getMessagesById">,
  run: CompactionRun,
) {
  const messages = yield* projections.getMessagesById(run.threadId, [run.userMessageId]);
  const message = messages.get(run.userMessageId);
  return message !== undefined && idleCompactionOf(message) !== undefined;
});

/** Whether the run is one that ended as done although it failed, was cut or never started. */
export const endedWithoutCompacting = Effect.fn("SelfSentCompaction.endedWithoutCompacting")(
  function* (
    projections: Pick<ProjectionStoreV2Shape, "getMessagesById" | "getThreadRecords">,
    run: CompactionRun & Pick<OrchestrationV2Run, "status" | "startedAt">,
  ) {
    if (run.status !== "completed" || !(yield* isSelfSentCompaction(projections, run)))
      return false;
    if (run.startedAt === null) return true;
    const { turnItems } = yield* projections.getThreadRecords(run.threadId, ["turnItems"], {
      turnItemRunIds: [run.id],
      turnItemTypes: ["error", "system_notice"],
    });
    // A restart that cuts a run leaves its notice instead of an error.
    const cutNoticeId = IdAllocator.derive.runSignalTurnItem({
      runId: run.id,
      signal: "server-recovery",
    });
    return turnItems.some(
      (item) => item.id === cutNoticeId || (item.type === "error" && item.status === "failed"),
    );
  },
);

/**
 * Whether a run that failed or was cut ends as done, so that what waits behind it goes on. Every
 * route that ends one asks here. A compaction nobody asked for left the conversation as it was and
 * is not continued. A usage limit would stop what waits too, and a Stop or a failed read holds it.
 */
export const endsAsDone = Effect.fn("SelfSentCompaction.endsAsDone")(
  function* (
    projections: Pick<ProjectionStoreV2Shape, "getMessagesById" | "hasRunInterruptRequest">,
    run: CompactionRun,
    options: {
      readonly failureClass?: OrchestrationV2ProviderFailure["class"];
      /** Where more than the run's own Stop counts. */
      readonly stopRequested?: Effect.Effect<boolean, ProjectionStoreV2Error>;
    },
  ) {
    if (options.failureClass === "usage_limit") return false;
    if (!(yield* isSelfSentCompaction(projections, run))) return false;
    return !(yield* (
      options.stopRequested ?? projections.hasRunInterruptRequest(run.threadId, run.id)
    ));
  },
  (effect, _projections, run) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("Could not read whether an ended run was a compaction T3 Code sent", {
              threadId: run.threadId,
              runId: run.id,
              cause,
            }).pipe(Effect.as(false)),
      ),
    ),
);
