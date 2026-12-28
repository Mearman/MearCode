import type {
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { isLiveProviderSession } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { ProviderSessionManagerV2 } from "./ProviderSessionManager.ts";

/** Asks live provider sessions for the background work that a projection does not always list. */
export function makeSessionBackgroundWork(
  sessions: Pick<ProviderSessionManagerV2["Service"], "get">,
) {
  // Detaching kills background work running inside the provider process.
  // Probe even with an empty roster: Claude's native subagents never reach
  // pendingBackgroundTasks. Sessions shared across threads probe per thread.
  const sessionHasBackgroundWork = Effect.fn("sessionBackgroundWork.sessionHasBackgroundWork")(
    function* (
      detaching: OrchestrationV2ProviderSession,
      providerThreads: ReadonlyArray<OrchestrationV2ProviderThread>,
      options?: { readonly includeDetachedCommands?: boolean },
    ) {
      const session = yield* sessions
        .get(detaching.id)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(session)) return false;
      const runtime = session.value;
      const probes =
        !detaching.capabilities.sessions.supportsMultipleProviderThreadsPerSession &&
        runtime.hasPendingBackgroundWork !== undefined
          ? [runtime.hasPendingBackgroundWork]
          : providerThreads.flatMap((providerThread) =>
              providerThread.providerSessionId === detaching.id &&
              runtime.hasPendingBackgroundWorkForThread !== undefined
                ? [runtime.hasPendingBackgroundWorkForThread(providerThread)]
                : [],
            );
      if (options?.includeDetachedCommands && runtime.hasRunningDetachedCommand !== undefined) {
        probes.push(runtime.hasRunningDetachedCommand);
      }
      for (const probe of probes) {
        // A failed probe cannot confirm that the work ended.
        if (yield* probe.pipe(Effect.catchCause(() => Effect.succeed(true)))) return true;
      }
      return false;
    },
  );

  // What Stop has to reach: the same probes that refuse a session change, plus the listed work of
  // sessions behind the active one. A rewind can leave the active roster behind, so callers judge
  // that one with derivePendingBackgroundWork. A delegate's provider threads are listed too, and
  // their work is the delegate's.
  const busyProviderThreads = Effect.fn("sessionBackgroundWork.busyProviderThreads")(function* (
    projection: Pick<OrchestrationV2ThreadProjection, "providerThreads" | "providerSessions"> & {
      readonly thread: Pick<
        OrchestrationV2ThreadProjection["thread"],
        "id" | "activeProviderThreadId"
      >;
    },
  ) {
    const busy: Array<OrchestrationV2ProviderThread> = [];
    const latestFirst = projection.providerThreads
      .filter(
        (providerThread) =>
          providerThread.ownerNodeId === null &&
          providerThread.appThreadId === projection.thread.id,
      )
      .toSorted((left, right) => (right.lastRunOrdinal ?? 0) - (left.lastRunOrdinal ?? 0));
    for (const providerThread of latestFirst) {
      const session = projection.providerSessions.find(
        (candidate) =>
          candidate.id === providerThread.providerSessionId && isLiveProviderSession(candidate),
      );
      if (session === undefined) continue;
      // A session that serves one thread answers for its latest one.
      if (
        !session.capabilities.sessions.supportsMultipleProviderThreadsPerSession &&
        busy.some((candidate) => candidate.providerSessionId === session.id)
      ) {
        continue;
      }
      if (
        (providerThread.id !== projection.thread.activeProviderThreadId &&
          (providerThread.pendingBackgroundTasks?.length ?? 0) > 0) ||
        (yield* sessionHasBackgroundWork(session, [providerThread]))
      ) {
        busy.push(providerThread);
      }
    }
    return busy;
  });

  return { sessionHasBackgroundWork, busyProviderThreads };
}
