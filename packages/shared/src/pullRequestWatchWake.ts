import type {
  OrchestrationV2Notification,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import type {
  ThreadLinkedPullRequest,
  ThreadPullRequestLink,
  ThreadPullRequestWatch,
} from "@t3tools/contracts/threadPullRequest";
import * as DateTime from "effect/DateTime";

export type MonitorPullRequestStamp = NonNullable<
  Extract<OrchestrationV2Notification["source"], { readonly kind: "monitor" }>["pullRequest"]
>;

/** Pull request identity depends on the source control providers, which the caller knows. */
export interface WatchedPullRequests {
  readonly threadPullRequestsOf: (thread: {
    readonly pullRequests?: ReadonlyArray<ThreadPullRequestLink> | undefined;
    readonly linkedPullRequest?: ThreadLinkedPullRequest | null | undefined;
  }) => ReadonlyArray<ThreadPullRequestLink>;
  readonly threadPullRequestKeysEqual: (
    left: ThreadPullRequestLink | MonitorPullRequestStamp,
    right: ThreadPullRequestLink | MonitorPullRequestStamp,
  ) => boolean;
}

/** The thread fields a wake is judged on. */
type WatchProjection = {
  readonly thread: Pick<
    OrchestrationV2ThreadProjection["thread"],
    "pullRequests" | "linkedPullRequest"
  >;
  readonly messages: OrchestrationV2ThreadProjection["messages"];
};

export function makePullRequestWatchWakes({
  threadPullRequestsOf,
  threadPullRequestKeysEqual,
}: WatchedPullRequests) {
  function pullRequestSnapshotEndsWatch(
    snapshot: ThreadPullRequestLink["snapshot"],
    watchStartedAt: ThreadPullRequestWatch["startedAt"],
  ): boolean {
    return (
      snapshot?.state === "merged" ||
      // A restarted watch can see a closed snapshot from before the PR reopened.
      (snapshot?.state === "closed" &&
        DateTime.isGreaterThanOrEqualTo(
          DateTime.makeUnsafe(snapshot.syncedAt),
          DateTime.makeUnsafe(watchStartedAt),
        ))
    );
  }

  function monitorPullRequestStamps(
    source: OrchestrationV2Notification["source"] | undefined,
  ): ReadonlyArray<MonitorPullRequestStamp> {
    if (source?.kind !== "monitor" || source.pullRequest === undefined) return [];
    return [source.pullRequest, ...(source.otherPullRequests ?? [])];
  }

  function isStalePullRequestWatchStamp(
    projection: WatchProjection,
    stamp: MonitorPullRequestStamp,
  ): boolean {
    const link = threadPullRequestsOf(projection.thread).find(
      (candidate) =>
        candidate.source !== "stack-dismissed" && threadPullRequestKeysEqual(candidate, stamp),
    );
    if (link === undefined) return true;
    if (stamp.watchEnded === true) {
      // The final notice outlives its watch, but a replacement watch supersedes it.
      const latestWatch = link.watch ?? link.endedWatch;
      return latestWatch?.startedAt !== stamp.watchStartedAt;
    }
    if (link.watch === undefined) {
      // A watch the server ended with a final notice still owes the wakes it queued before it.
      const endedWithNotice = projection.messages.some((message) =>
        monitorPullRequestStamps(message.notification?.source).some(
          (ending) =>
            ending.watchEnded === true &&
            ending.watchStartedAt === stamp.watchStartedAt &&
            threadPullRequestKeysEqual(ending, stamp),
        ),
      );
      return (
        !endedWithNotice ||
        link.endedWatch?.startedAt !== stamp.watchStartedAt ||
        pullRequestSnapshotEndsWatch(link.snapshot, stamp.watchStartedAt)
      );
    }
    return (
      link.watch.startedAt !== stamp.watchStartedAt ||
      (stamp.headSha !== null && link.watch.headSha !== stamp.headSha) ||
      pullRequestSnapshotEndsWatch(link.snapshot, link.watch.startedAt)
    );
  }

  /**
   * A push cleared the answer of every watch this wake names, and none has read its new head yet. The
   * wake waits for those reads, which start the queue again; later queued work goes ahead of it. A
   * wake with any current news, such as another pull request's comments, does not wait.
   */
  function pullRequestWatchWakeAwaitsRead(
    projection: WatchProjection,
    run: OrchestrationV2Run,
  ): boolean {
    // Sections already stale are dropped when the wake starts, so only the others decide.
    const stamps = monitorPullRequestStamps(
      projection.messages.find((message) => message.id === run.userMessageId)?.notification?.source,
    ).filter((stamp) => !isStalePullRequestWatchStamp(projection, stamp));
    return (
      stamps.length > 0 &&
      stamps.every(
        (stamp) =>
          // A wake with remarks has no head, since a push does not make its news stale.
          stamp.headSha !== null &&
          stamp.watchEnded !== true &&
          threadPullRequestsOf(projection.thread).some(
            (link) =>
              link.source !== "stack-dismissed" &&
              threadPullRequestKeysEqual(link, stamp) &&
              link.watch?.startedAt === stamp.watchStartedAt &&
              link.watch.checksPending === undefined,
          ),
      )
    );
  }

  function isStalePullRequestWatchWake(
    projection: WatchProjection,
    run: OrchestrationV2Run,
  ): boolean {
    const stamps = monitorPullRequestStamps(
      projection.messages.find((message) => message.id === run.userMessageId)?.notification?.source,
    );
    return (
      stamps.length > 0 && stamps.every((stamp) => isStalePullRequestWatchStamp(projection, stamp))
    );
  }

  return {
    isStalePullRequestWatchStamp,
    isStalePullRequestWatchWake,
    monitorPullRequestStamps,
    pullRequestSnapshotEndsWatch,
    pullRequestWatchWakeAwaitsRead,
  };
}
