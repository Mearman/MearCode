import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { TurnItemId, type MessageId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import type { M, Msg } from "gt-i18n";

import { parseThreadKey, threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import type { ThreadFeedEntry } from "../work-log/threadFeed.ts";
import { sameData } from "./sameData.ts";
import type { EnvironmentThreadState } from "./threadState.ts";
import { resolveThreadListStatus, type ThreadListStatus } from "./threadStatus.ts";

const PROVISIONAL_ITEM_PREFIX = "provisional:";

/**
 * Whether a timeline row stands in for a message the thread's detail has yet to bring. Its text
 * can be cut and its turn item is not the server's, so it must not be copied, quoted or forked.
 */
export const isProvisionalTurnItem = (item: { readonly id: string } | undefined): boolean =>
  item?.id.startsWith(PROVISIONAL_ITEM_PREFIX) ?? false;

/** The provisional message in a feed, by its own id, or null once the detail has replaced it. */
export function provisionalFeedMessageId(feed: ReadonlyArray<ThreadFeedEntry>): MessageId | null {
  const entry = feed.find(
    (candidate) =>
      candidate.type === "message" && isProvisionalTurnItem(candidate.message.projectedItem?.item),
  );
  return entry?.type === "message" ? entry.message.id : null;
}

/** How long a provisional row is on screen before it counts as read and has to keep its place. */
export const PROVISIONAL_ROW_READ_MS = 400;

// Even one-line tool rows fill a tall viewport by this many.
const ROWS_THAT_FILL_A_VIEWPORT = 40;

/**
 * What the loaded rows need for a provisional message to keep its place at the end of the
 * viewport. `held`: rows follow it, and a list resting at its end would push it up. `needsSpace`:
 * the thread may have too little above the message for the list to scroll it back down.
 */
export function provisionalRowPlacement(input: {
  readonly rows: ReadonlyArray<{ readonly id: string }>;
  readonly messageId: string;
  readonly hasMoreHistory: boolean;
}): { readonly held: boolean; readonly needsSpace: boolean } {
  const index = input.rows.findIndex((row) => row.id === input.messageId);
  if (index < 0) return { held: false, needsSpace: false };
  return {
    held: index < input.rows.length - 1,
    needsSpace: !input.hasMoreHistory && index < ROWS_THAT_FILL_A_VIEWPORT,
  };
}

/** What a thread with nothing saved on this device can show before its detail arrives. */
export interface OpeningThread {
  /** Null when the thread is at rest with nothing finished to name. */
  readonly status: ThreadListStatus | null;
  /**
   * The newest message in the thread list as a timeline row, or none. It carries the message's own
   * id, which every timeline keys rows by, so the detail's row takes its place.
   */
  readonly rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
}

const NO_ROWS: OpeningThread["rows"] = Object.freeze([]);

function provisionalRows(source: EnvironmentThreadShell["source"]): OpeningThread["rows"] {
  const message = source.latestVisibleMessage;
  if (message === null || message.role === "system") return NO_ROWS;
  const id = TurnItemId.make(`${PROVISIONAL_ITEM_PREFIX}${message.id}`);
  const base = {
    id,
    threadId: source.id,
    // A finished turn's run would fold the row with a turn whose other rows are missing. A running
    // one never folds, and names the reply as part of it, so it gets no footer it would then lose.
    runId: message.role === "assistant" ? source.activeRunId : null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: message.updatedAt,
    updatedAt: message.updatedAt,
    messageId: message.id,
    text: message.text,
  } as const;
  return [
    {
      position: 0,
      visibility: "local",
      sourceThreadId: source.id,
      sourceItemId: id,
      item:
        message.role === "assistant"
          ? {
              ...base,
              type: "assistant_message",
              streaming: false,
              ...(message.attachments === undefined ? {} : { attachments: message.attachments }),
            }
          : {
              ...base,
              type: "user_message",
              createdBy: "user",
              creationSource: source.creationSource,
              inputIntent: "turn_start",
              attachments: [],
            },
    },
  ];
}

/**
 * Null once the detail is there, while a saved copy may still turn up, and when there is nothing to
 * wait for: the thread is empty, gone, or its load failed, which the clients report in its place.
 */
function deriveOpeningThread(
  shell: EnvironmentThreadShell | null,
  state: Pick<EnvironmentThreadState, "data" | "status" | "savedCopyRead" | "error">,
): OpeningThread | null {
  if (
    shell === null ||
    shell.source.visibleItemCount === 0 ||
    !state.savedCopyRead ||
    Option.isSome(state.data) ||
    Option.isSome(state.error) ||
    state.status === "deleted"
  ) {
    return null;
  }
  const status = resolveThreadListStatus(shell);
  return {
    status: status === "ready" && shell.latestRun?.status !== "completed" ? null : status,
    rows: provisionalRows(shell.source),
  };
}

/** The provisional rows, less a message this client is still showing as one it sent. */
export const openingThreadRows = (
  opening: OpeningThread,
  sent: ReadonlyArray<{ readonly messageId: string }>,
): OpeningThread["rows"] =>
  opening.rows.some(
    ({ item }) => "messageId" in item && sent.some(({ messageId }) => messageId === item.messageId),
  )
    ? NO_ROWS
    : opening.rows;

export function createOpeningThreadAtoms(input: {
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
  readonly detail: {
    readonly stateAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadState>;
  };
}) {
  const family = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    let previous: OpeningThread | null = null;
    return Atom.make((get) => {
      const next = deriveOpeningThread(
        get(input.threadShellAtom(ref)),
        get(input.detail.stateAtom(ref)),
      );
      if (!sameData(previous, next)) previous = next;
      return previous;
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-opening-thread:${key}`));
  });
  return { openingThreadAtom: (ref: ScopedThreadRef) => family(threadKey(ref)) };
}

const STATUS_LABELS: Record<ThreadListStatus, string | Msg> = {
  connecting: msg({ context: "connection status" })`Connecting`,
  reconnecting: msg({ context: "connection status" })`Reconnecting`,
  offline: msg({ context: "connection status" })`Offline`,
  approval: msg({ context: "thread status, waiting for approval" })`Approval`,
  input: msg({ context: "thread status, waiting for user input" })`Input`,
  action: msg({
    context: "thread status, the agent waits until the user does something outside the thread",
  })`Needs you`,
  request: msg({ context: "thread status, a guest request is waiting" })`Request`,
  preparing: msg({ context: "thread status, its workspace is being set up" })`Setting up`,
  working: msg({ context: "thread status" })`Working`,
  waiting: msg({ context: "thread status" })`Waiting`,
  failed: msg({ context: "thread status" })`Failed`,
  limited: msg({ context: "thread status, usage limit reached" })`Limited`,
  ready: msg({ context: "thread status, turn finished" })`Done`,
};

const CONNECTION_STATUSES: ReadonlySet<ThreadListStatus> = new Set([
  "connecting",
  "reconnecting",
  "offline",
]);

/**
 * The thread's state as its list row names it, then `detail`: what its messages or its connection
 * are doing. A state that is only the connection's gives way to `detail`, which says it already.
 */
export function openingThreadLabel(
  opening: OpeningThread,
  detail: string | null,
  resolve: M,
): string | null {
  const status =
    opening.status === null || (detail !== null && CONNECTION_STATUSES.has(opening.status))
      ? null
      : resolve(STATUS_LABELS[opening.status]);
  return [status, detail].filter((part) => part !== null).join(" · ") || null;
}
