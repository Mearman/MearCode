import type { ThreadRelayedQuestion } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";

import type * as ProjectionStore from "./ProjectionStore.ts";

/**
 * `questions` without those this server knows are closed. One asked in another environment has no
 * record here and is kept: only a client connected there can tell.
 */
export const openRelayedQuestions = (
  projections: Pick<ProjectionStore.ProjectionStoreV2["Service"], "getRuntimeRequest">,
  questions: ReadonlyArray<ThreadRelayedQuestion>,
) =>
  Effect.filter(questions, ({ threadId, requestId }) =>
    projections.getRuntimeRequest(threadId, requestId).pipe(
      Effect.map((request) => request === undefined || request.status === "pending"),
      Effect.orElseSucceed(() => true),
    ),
  );
