import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  PullRequestWatchRemarks,
  type ThreadPullRequestLink,
} from "@t3tools/contracts/threadPullRequest";
import { type M, msg } from "gt-i18n";

export const PULL_REQUEST_WATCH_REMARKS_LABELS = {
  all: msg("All comments"),
  people: msg("People only"),
  none: msg("No comments"),
} satisfies Record<PullRequestWatchRemarks, unknown>;

/** The choices for whose comments wake a watch, in the order clients list them. */
export const PULL_REQUEST_WATCH_REMARKS = PullRequestWatchRemarks.literals;

/** What a watch card shows: the stored filter with its defaults filled in. */
export function pullRequestWatchFilter(link: Pick<ThreadPullRequestLink, "watch">) {
  return {
    remarksFrom: link.watch?.remarksFrom ?? "all",
    mutedAuthors: link.watch?.mutedAuthors ?? [],
  } as const;
}

/** Whether the watch mutes any comment, so wording about what wakes it has to say so. */
export function isPullRequestWatchFiltered(link: Pick<ThreadPullRequestLink, "watch"> | null) {
  return link?.watch?.remarksFrom !== undefined || link?.watch?.mutedAuthors !== undefined;
}

/** The card's one line about the filter, such as "People only · Muted: ci". */
export function pullRequestWatchFilterSummary(link: Pick<ThreadPullRequestLink, "watch">, m: M) {
  const { remarksFrom, mutedAuthors } = pullRequestWatchFilter(link);
  const label = m(PULL_REQUEST_WATCH_REMARKS_LABELS[remarksFrom]);
  if (mutedAuthors.length === 0) return label;
  return `${label} · ${m(msg`Muted: ${{ names: mutedAuthors.join(", ") }}`)}`;
}

/**
 * Names typed as one line, separated by commas, without a leading "@", each once whatever its case.
 * Spaces are kept: some hosts use a display name as the login.
 */
export function parseMutedAuthors(text: string): ReadonlyArray<string> {
  const names = new Map<string, string>();
  for (const entry of text.split(",")) {
    const name = entry.trim().replace(/^@/, "");
    if (name !== "") names.set(name.toLowerCase(), name);
  }
  return [...names.values()];
}

/** The list to save from a field that started as `stored`, or null when it was not changed. */
export function editedMutedAuthors(
  text: string,
  stored: ReadonlyArray<string>,
): ReadonlyArray<string> | null {
  const shown = stored.join(", ");
  if (text === shown) return null;
  const next = parseMutedAuthors(text);
  return next.join(", ") === shown ? null : next;
}

/**
 * The `watchPullRequest` input that changes a running watch's filter. It never turns a watch back
 * on: the server ignores it once the watch the card shows has ended.
 */
export function pullRequestWatchFilterInput(
  threadId: ThreadId,
  link: ThreadPullRequestLink,
  change: {
    readonly remarksFrom?: PullRequestWatchRemarks;
    readonly mutedAuthors?: ReadonlyArray<string>;
  },
) {
  return {
    threadId,
    host: link.host,
    repository: link.repository,
    number: link.number,
    watching: true,
    expectedEndedWatch: link.endedWatch?.startedAt ?? null,
    ...change,
  };
}
