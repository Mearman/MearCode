// oxlint-disable effecttsgo/global-date -- list rows read the wall clock for labels and snooze menus.
import {
  threadGroupRows,
  groupRowsEqual,
  type ThreadGroupRow,
  adjacentGroupMembers,
  placePinnedGroups,
  threadGroupIcons,
  threadGroupCollapsed,
  resolveThreadHeadingShelves,
  headingBlock,
  type HeadingBlockRow,
  type ThreadListHeadingRow,
  type ThreadListHeadingRowPlacement,
  threadFolderHeadingKey,
  type HeadingShelf,
  type ThreadHeadingContent,
  type ThreadHeadingState,
  threadGroups,
  threadGroupPullRequestCount,
  pinnedThreadsByGroup,
  threadGroupPinTargets,
} from "./threadGroups.ts";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import {
  type ThreadGroup,
  sameThreadGroup,
  isListedThreadLineage,
  isProviderNativeSubagentThread,
} from "@t3tools/contracts/orchestrationV2";
import type { SnoozePresetSetting } from "@t3tools/contracts/settings";
import { foldSearchQuery } from "@t3tools/shared/paletteSearch";
import * as Schema from "effect/Schema";
import { mSource, msg, type M } from "gt-i18n";

import { formatCompactRelativeElapsed, relativeTimeElapsedMs } from "../relativeTime.ts";
import { resolveThreadProviderStack, type EnvironmentThreadShell } from "./models.ts";
import { createInboxReturnTracker, isThreadWorking } from "./threadInbox.ts";
import { canMarkThreadUnread } from "./threadSelection.ts";
import { threadLimitRecoveryOwnsSnooze } from "./threadExecution.ts";
import { threadHandoffClosesComposer } from "./peerLinks.ts";
import {
  createMemoizedSectionThreadSorters,
  createMemoizedSettledThreadSorter,
  deriveThreadListShelves,
  filterVisibleThreadListThreads,
  partitionThreadList,
  resolveThreadListSection,
  searchThreadList,
  type ThreadListMessageMatches,
  type ThreadListSection,
} from "./threadList.ts";
import {
  applyPendingThreadOrder,
  reconcilePendingThreadOrder,
  type PendingThreadOrder,
  type ThreadMoveAvailability,
} from "./threadOrder.ts";
import type { ThreadListProvider } from "./threadListEnvironments.ts";
import { filterSearchableThreads, threadSearchMatchKey } from "./threadSearch.ts";
import {
  canSnooze,
  effectiveSnoozed,
  hasQueuedTurnStart,
  pickSnoozePreset,
  QUEUED_TURN_START_GRACE_MS,
  resolveSnoozePresets,
  snoozeWakeLabel,
  threadWokeAt,
  type SnoozePreset,
} from "./threadSettled.ts";
import { resolveSettledThreadTimestamp, resolveThreadActivityTimestamp } from "./threadSort.ts";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  resolveThreadListStatus,
  type ThreadListRowStatusInput,
  type ThreadListStatus,
} from "./threadStatus.ts";

/** A queued or drafted task listed above the threads; each app brings its own shape. */
export interface ThreadListPendingTask {
  readonly key: string;
}

/** A row menu entry; structurally an app's native menu action. */
export interface ThreadListMenuAction {
  readonly id?: string;
  readonly title: string;
  readonly image?: string;
}

/** An app's menu action, or a submenu the list layout groups them under. */
export type ThreadListMenuGroup<A> =
  | A
  | {
      id: string;
      title: string;
      image: string;
      subactions: ThreadListMenuGroup<A>[];
    };

export const threadListInboxReturns = createInboxReturnTracker();

export function resolveThreadListProviderStack(
  thread: Pick<EnvironmentThreadShell, "providerInstanceHistory" | "modelSelection" | "runtime">,
  providers: ReadonlyArray<ThreadListProvider> | undefined,
): ReadonlyArray<ThreadListProvider> {
  if (providers === undefined) return [];
  const stack = resolveThreadProviderStack(thread).flatMap((instanceId) => {
    const provider = providers.find((candidate) => candidate.instanceId === instanceId);
    return provider === undefined ? [] : [provider];
  });
  const currentInstanceId = thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
  return stack.at(-1)?.instanceId === currentInstanceId ? stack : [];
}

export function resolveThreadListProviderDrivers(
  thread: Pick<EnvironmentThreadShell, "providerInstanceHistory" | "modelSelection" | "runtime">,
  providers: ReadonlyArray<ThreadListProvider> | undefined,
): ReadonlyArray<string> {
  return resolveThreadListProviderStack(thread, providers).map((provider) => provider.driver);
}

export type { ThreadListStatus };
export type ThreadListSwipeAction = "archive" | "settle" | "unsettle" | "snooze" | "unsnooze";

export function threadTitleDeadline(thread: EnvironmentThreadShell | null) {
  if (!thread) return null;
  const grace = resolveThreadListSnoozeGateExpiryMs(thread, {
    now: thread.latestUserMessageAt ?? "",
  });
  return grace === null ? null : grace + 1;
}

export function canSettleSnoozedThread(input: {
  readonly settledOverride: EnvironmentThreadShell["settledOverride"];
  readonly settlementSupported: boolean;
}) {
  return input.settlementSupported && input.settledOverride !== "settled";
}

export function threadTitleActions(thread: EnvironmentThreadShell, now: string) {
  if (
    thread.archivedAt !== null ||
    !isListedThreadLineage(thread.lineage) ||
    isProviderNativeSubagentThread(thread.source) ||
    threadHandoffClosesComposer(thread.handoff)
  )
    return null;

  const snoozed = effectiveSnoozed(thread, { now });
  if (snoozed && threadLimitRecoveryOwnsSnooze(thread, Date.parse(now))) return null;
  return {
    pin: thread.pinnedAt == null ? "pinThread" : "unpinThread",
    primary: snoozed
      ? "unsnoozeThread"
      : thread.settledOverride === "settled"
        ? "unsettleThread"
        : "settleThread",
    snooze: !snoozed && canSnooze(thread, { now }),
    settleSnoozed:
      snoozed &&
      canSettleSnoozedThread({
        settledOverride: thread.settledOverride,
        settlementSupported: true,
      }),
  } as const;
}

export function threadTitleSnoozes(now: Date, presets: readonly SnoozePresetSetting[], resolve: M) {
  const shown = resolveSnoozePresets(now, { presets }, resolve);
  return shown.map(({ id, label, whenLabel }) => ({
    id,
    title: label,
    subtitle: whenLabel,
    pick: () => pickSnoozePreset({ id, shown, now: new Date(), presets, resolve })?.snoozedUntil,
  }));
}

/**
 * Presets for a row's snooze menu, read at the list's minute instead of the
 * clock: the compiler keys a row's memo on its inputs, so a clock read inside
 * it would keep the times from the row's first render.
 */
export function resolveThreadListSnoozePresets(
  input: {
    readonly secondary: "snooze" | null;
    readonly now: string;
    readonly presets: ReadonlyArray<SnoozePresetSetting> | undefined;
  },
  resolve: M = mSource,
): ReadonlyArray<SnoozePreset> {
  return input.secondary === "snooze"
    ? resolveSnoozePresets(new Date(input.now), presetOptions(input.presets), resolve)
    : [];
}

function presetOptions(presets: ReadonlyArray<SnoozePresetSetting> | undefined) {
  return presets ? { presets } : {};
}

export function resolveThreadListSnoozeMenuSelection(input: {
  readonly event: string;
  readonly displayedPresets: ReadonlyArray<SnoozePreset>;
  readonly now: Date;
  readonly presets: ReadonlyArray<SnoozePresetSetting> | undefined;
  readonly resolve?: M;
}):
  | { readonly _tag: "selected"; readonly preset: SnoozePreset }
  | { readonly _tag: "expired" }
  | { readonly _tag: "not-snooze" } {
  if (!input.event.startsWith("snooze:")) return { _tag: "not-snooze" };
  const preset = pickSnoozePreset({
    shown: input.displayedPresets,
    id: input.event.slice("snooze:".length),
    now: input.now,
    ...presetOptions(input.presets),
    resolve: input.resolve ?? mSource,
  });
  return preset ? { _tag: "selected", preset } : { _tag: "expired" };
}

export function resolveThreadListSwipeActions(input: {
  readonly variant: ThreadListVariant;
  readonly settlementSupported: boolean;
  readonly snoozeSupported: boolean;
  readonly snoozable: boolean;
  readonly snoozed?: boolean;
}): {
  readonly primary: Exclude<ThreadListSwipeAction, "snooze">;
  readonly secondary: "snooze" | null;
} {
  if (input.snoozed === true) {
    return { primary: "unsnooze", secondary: null };
  }
  const primary = input.settlementSupported
    ? input.variant === "slim"
      ? "unsettle"
      : "settle"
    : "archive";
  return {
    primary,
    secondary: input.snoozeSupported && input.snoozable ? "snooze" : null,
  };
}

export const THREAD_SWIPE_ACTIONS = [
  "settle",
  "pin",
  "copy-thread",
  "mark-unread",
  "snooze",
] as const;

export const ThreadSwipePreferences = Schema.Struct({
  full: Schema.Literals(THREAD_SWIPE_ACTIONS),
  secondary: Schema.Literals(THREAD_SWIPE_ACTIONS),
}).check(Schema.makeFilter(({ full, secondary }) => full !== secondary));
export type ThreadSwipePreferences = typeof ThreadSwipePreferences.Type;

export const DEFAULT_THREAD_SWIPES: ThreadSwipePreferences = {
  full: "settle",
  secondary: "snooze",
};

export function hasDefaultThreadSwipes(preferences: ThreadSwipePreferences) {
  return (
    preferences.full === DEFAULT_THREAD_SWIPES.full &&
    preferences.secondary === DEFAULT_THREAD_SWIPES.secondary
  );
}

export function changeThreadSwipe(
  current: ThreadSwipePreferences,
  slot: keyof ThreadSwipePreferences,
  id: string,
): ThreadSwipePreferences {
  const action = THREAD_SWIPE_ACTIONS.find((choice) => choice === id);
  if (!action || current[slot] === action) return current;
  if (slot === "secondary") {
    return action === current.full ? current : { ...current, secondary: action };
  }
  return {
    full: action,
    secondary: action === current.secondary ? current.full : current.secondary,
  };
}

export function resolveThreadSwipeButtons(
  defaults: ReturnType<typeof resolveThreadListSwipeActions>,
  preferences: ThreadSwipePreferences = DEFAULT_THREAD_SWIPES,
  thread: Pick<EnvironmentThreadShell, "pinnedAt" | "latestRun" | "runtime" | "source">,
  canOperate: boolean,
  pinningSupported: boolean,
) {
  if (defaults.primary === "unsnooze" || hasDefaultThreadSwipes(preferences)) return defaults;
  function resolve(id: ThreadSwipePreferences["full"]) {
    if (id === "settle") return defaults.primary;
    if (id === "snooze") return defaults.secondary;
    if (!canOperate) return null;
    if (id === "pin") return pinningSupported ? (thread.pinnedAt == null ? "pin" : "unpin") : null;
    if (id === "mark-unread" && !canMarkThreadUnread(thread)) return null;
    return id;
  }
  // A missing primary leaves the second button tap-only.
  return {
    primary: resolve(preferences.full),
    secondary: resolve(preferences.secondary),
  } as const;
}

function submenuOrSingle<A extends ThreadListMenuAction>(
  group: { readonly id: string; readonly title: string; readonly image: string },
  children: readonly ThreadListMenuGroup<A>[],
): ThreadListMenuGroup<A>[] {
  return children.length <= 1 ? [...children] : [{ ...group, subactions: [...children] }];
}

// Keeps row menus short on both platforms; on iOS a taller menu scrolls and
// cancels press-drag-release selection, and on Android it covers the screen.
export function layoutThreadListRowMenuActions<A extends ThreadListMenuAction>(
  input: {
    readonly direct: readonly A[];
    readonly secondary?: readonly A[];
    readonly organize?: readonly A[];
    readonly handOff?: readonly A[];
    readonly trailing?: readonly A[];
    readonly destructive?: readonly A[];
  },
  resolve: M = mSource,
): ThreadListMenuGroup<A>[] {
  const moreSubactions: ThreadListMenuGroup<A>[] = [
    ...(input.secondary ?? []),
    ...submenuOrSingle(
      {
        id: "organize-menu",
        title: resolve(
          msg({ context: "submenu of thread actions that move or arrange a thread" })`Organize`,
        ),
        image: "folder",
      },
      input.organize ?? [],
    ),
    ...submenuOrSingle(
      {
        id: "hand-off-menu",
        title: resolve(
          msg({ context: "submenu for moving a thread to another machine or person" })`Hand off`,
        ),
        image: "arrow.up.right",
      },
      input.handOff ?? [],
    ),
    ...(input.trailing ?? []),
  ];
  return [
    ...input.direct,
    ...submenuOrSingle(
      {
        id: "more",
        title: resolve(msg({ context: "menu that holds more thread actions" })`More`),
        image: "ellipsis.circle",
      },
      moreSubactions,
    ),
    ...(input.destructive ?? []),
  ];
}

export function resolveThreadListSnoozeGateExpiryMs(
  thread: Pick<
    EnvironmentThreadShell,
    | "hasPendingApprovals"
    | "hasPendingUserInput"
    | "pendingSubagentRequest"
    | "latestRun"
    | "latestUserMessageAt"
    | "runtime"
  >,
  options: { readonly now: string },
): number | null {
  if (thread.hasPendingApprovals) return null;
  if (thread.pendingSubagentRequest != null) return null;
  if (!hasQueuedTurnStart(thread, options)) return null;
  const messageAtMs = Date.parse(thread.latestUserMessageAt ?? "");
  if (Number.isNaN(messageAtMs)) return null;
  return messageAtMs + QUEUED_TURN_START_GRACE_MS;
}

/** The earliest `snoozedUntil` strictly after `nowMs`, in epoch ms. */
export function nextSnoozeWakeAfter(
  threads: ReadonlyArray<{ readonly snoozedUntil?: string | null }>,
  nowMs: number,
): number | null {
  let next: number | null = null;
  for (const thread of threads) {
    if (thread.snoozedUntil == null) continue;
    const wakeAtMs = Date.parse(thread.snoozedUntil);
    if (wakeAtMs > nowMs && (next === null || wakeAtMs < next)) next = wakeAtMs;
  }
  return next;
}

// Outside search, the clock only changes list membership/order at snooze deadlines.
export function threadListLayoutTime(input: {
  readonly threads: ReadonlyArray<{ readonly snoozedUntil?: string | null }>;
  readonly now: string;
  readonly searchQuery: string;
}) {
  if (input.searchQuery !== "") return input.now;
  const nowMs = Date.parse(input.now);
  if (!Number.isFinite(nowMs)) return input.now;
  let previousWakeAt: number | undefined;
  let nextWakeAt: number | undefined;
  for (const thread of input.threads) {
    if (thread.snoozedUntil == null) continue;
    const wakeAt = Date.parse(thread.snoozedUntil);
    if (!Number.isFinite(wakeAt)) continue;
    if (wakeAt <= nowMs) previousWakeAt = Math.max(previousWakeAt ?? wakeAt, wakeAt);
    else nextWakeAt = Math.min(nextWakeAt ?? wakeAt, wakeAt);
  }
  return new Date(previousWakeAt ?? (nextWakeAt === undefined ? 0 : nextWakeAt - 1)).toISOString();
}

export { hasUnseenCompletion as threadHasUnseenCompletion };

export function resolveThreadListWokeAt(
  thread: EnvironmentThreadShell,
  options: { readonly now: string },
): string | null {
  // Older servers cannot persist an acknowledgement.
  if (thread.lastVisitedAt === undefined || thread.settledOverride === "settled") return null;
  const wokeAt = threadWokeAt(thread, options);
  if (wokeAt === null) return null;
  const wokeAtMs = Date.parse(wokeAt);
  const lastVisitedAtMs = Date.parse(thread.lastVisitedAt ?? "");
  return !Number.isNaN(wokeAtMs) && (Number.isNaN(lastVisitedAtMs) || lastVisitedAtMs < wokeAtMs)
    ? wokeAt
    : null;
}

export { resolveThreadListStatus, resolveThreadListRowStatus };

/** The minute snooze menus resolve their times against. */
export function threadListMinute(now: string) {
  return `${now.slice(0, 16)}:00.000Z`;
}

// Shared by getThreadListOrderedSection and the layout so a shell update sorts each section once.
let sortSectionsReusingLast:
  | ReturnType<typeof createMemoizedSectionThreadSorters<EnvironmentThreadShell>>
  | undefined;

export function getThreadListOrderedSection(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly section: "pinned" | "active";
  readonly pendingOrder?: PendingThreadOrder | null;
  readonly now: string;
  readonly delegatedUnderParent?: ReadonlySet<string>;
  readonly queuedThreadKeys?: ReadonlySet<string>;
}): EnvironmentThreadShell[] {
  const queuedThreadKeys = input.queuedThreadKeys?.size ? input.queuedThreadKeys : undefined;
  const visible = filterVisibleThreadListThreads(input.threads, {
    delegatedUnderParent: input.delegatedUnderParent,
  });
  const pinned: EnvironmentThreadShell[] = [];
  const active: EnvironmentThreadShell[] = [];
  for (const thread of visible) {
    const snoozed = effectiveSnoozed(thread, { now: input.now });
    const settled =
      thread.settledOverride === "settled" &&
      queuedThreadKeys?.has(`${thread.environmentId}:${thread.id}`) !== true;
    const section = resolveThreadListSection({ snoozed, settled, pinned: thread.pinnedAt != null });
    if (section === "pinned") pinned.push(thread);
    else if (section === "active") active.push(thread);
  }
  // Unpinned members of a pinned group list under Pinned and hold no place of their own.
  placePinnedGroups([...pinned], active);
  const threads = input.section === "pinned" ? pinned : active;
  sortSectionsReusingLast ??= createMemoizedSectionThreadSorters<EnvironmentThreadShell>();
  const ordered =
    input.section === "pinned"
      ? sortSectionsReusingLast.pinned(threads)
      : sortSectionsReusingLast.active(threads, visible);
  const pending =
    input.pendingOrder?.section === input.section
      ? reconcilePendingThreadOrder(input.pendingOrder, ordered)
      : null;
  // Moves plan against the visible order, which keeps group members together.
  return [
    ...adjacentGroupMembers(
      applyPendingThreadOrder(ordered, input.section, pending),
      input.section !== "pinned",
    ),
  ];
}

export type ThreadListVariant = "card" | "slim" | "folder";
export type ProjectFolderDot = "attention" | "failed" | "unread" | "working";

export interface ThreadListProjectFolders {
  readonly groups: ReadonlyArray<{
    readonly key: string;
    readonly memberProjectRefs: ReadonlyArray<ScopedProjectRef>;
    readonly keepEmpty?: boolean;
  }>;
  readonly collapsedKeys: ReadonlySet<string>;
}

export interface ThreadListProjectFolder {
  readonly key: string;
  readonly collapsed: boolean;
  readonly state: ThreadHeadingState;
  /** The shelves with something on them. */
  readonly present: readonly HeadingShelf[];
  readonly startIndex: number;
  readonly rowCount: number;
  readonly hiddenCount: number;
  readonly dot: ProjectFolderDot | null;
  /** The shelf rows among the folder's thread rows, by list index. */
  readonly extraRows: ReadonlyArray<ThreadListHeadingRowPlacement>;
}

export function resolveProjectFolderDot(
  threads: ReadonlyArray<ThreadListRowStatusInput>,
): ProjectFolderDot | null {
  let hasFailed = false;
  let hasUnread = false;
  let hasWorking = false;
  for (const thread of threads) {
    const status = resolveThreadListRowStatus(thread);
    if (
      status === "input" ||
      status === "action" ||
      status === "approval" ||
      status === "request" ||
      status === "limited"
    )
      return "attention";
    if (status === "failed") hasFailed = true;
    else if (status === "ready" && hasUnseenCompletion(thread)) hasUnread = true;
    else if (
      status === "working" ||
      status === "preparing" ||
      status === "waiting" ||
      status === "quiet" ||
      status === "not_started"
    )
      hasWorking = true;
  }
  return hasFailed ? "failed" : hasWorking ? "working" : hasUnread ? "unread" : null;
}

export type { ThreadListHeadingRow, ThreadListHeadingRowPlacement };

type HeadingContents = ReadonlyMap<string, ThreadHeadingContent<EnvironmentThreadShell>>;

/** Boring mode: the folders that list, with their active threads. */
function bucketProjectFolders(
  groups: ThreadListProjectFolders["groups"],
  activeThreads: ReadonlyArray<EnvironmentThreadShell>,
) {
  const groupIndexByProject = new Map<string, number>();
  groups.forEach((group, index) => {
    for (const ref of group.memberProjectRefs) {
      groupIndexByProject.set(`${ref.environmentId}:${ref.projectId}`, index);
    }
  });
  const buckets = groups.map((): EnvironmentThreadShell[] => []);
  for (const thread of activeThreads) {
    const idx = groupIndexByProject.get(`${thread.environmentId}:${thread.projectId}`);
    if (idx !== undefined) buckets[idx]!.push(thread);
  }
  return groups.flatMap((group, index) =>
    buckets[index]!.length === 0 && !group.keepEmpty ? [] : [{ group, threads: buckets[index]! }],
  );
}

/** Each folder's rows: nothing but the open thread when closed, else the main rows and shelves. */
function buildProjectFolderSections(input: {
  readonly buckets: ReturnType<typeof bucketProjectFolders>;
  readonly collapsedKeys: ReadonlySet<string>;
  readonly contents: HeadingContents;
  readonly startIndex: number;
  readonly selectedThreadKey: string | null;
}) {
  const folders: ThreadListProjectFolder[] = [];
  const rows: HeadingBlockRow<EnvironmentThreadShell>[] = [];
  for (const { group, threads } of input.buckets) {
    const collapsed = input.collapsedKeys.has(group.key);
    const key = threadFolderHeadingKey(group.key);
    const content = input.contents.get(key)!;
    const isSelected = (thread: EnvironmentThreadShell) =>
      `${thread.environmentId}:${thread.id}` === input.selectedThreadKey;
    const main = collapsed
      ? threads.filter(isSelected)
      : threads.filter((thread) => !content.shelved.has(thread));
    const hiddenThreads = collapsed ? threads.filter((thread) => !isSelected(thread)) : [];
    const startIndex = input.startIndex + rows.length;
    const block = headingBlock(key, main, content, startIndex);
    folders.push({
      key: group.key,
      collapsed,
      state: content.state,
      present: content.present,
      startIndex,
      rowCount: block.rows.length,
      hiddenCount: hiddenThreads.length,
      dot: resolveProjectFolderDot(hiddenThreads),
      extraRows: block.extraRows,
    });
    rows.push(...block.rows);
  }
  return { folders, rows };
}

export interface ThreadListGroupHeading {
  /** `group:<section>:<group id>`; a group with threads in two sections has a heading in each. */
  readonly key: string;
  readonly group: ThreadGroup;
  readonly section: ThreadListSection;
  readonly count: number;
  /** The shelf lists only some of the group's loaded threads, so the count reads "3+". */
  readonly partial: boolean;
  readonly collapsed: boolean;
  readonly state: ThreadHeadingState;
  /** The shelves with something on them. */
  readonly present: readonly HeadingShelf[];
  /** The group holds the selected thread. */
  readonly active: boolean;
  /** Only while collapsed: the most urgent state among the group's threads. */
  readonly dot: ProjectFolderDot | null;
  readonly pullRequestCount: number;
  /** Every thread under a Snoozed heading wakes at this time. */
  readonly sharedWakeAt: string | null;
  /** The machines of the threads under the heading, sorted. */
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  /** `<environment id>:<thread id>` of the threads under the heading, also while collapsed. */
  readonly threadKeys: ReadonlyArray<string>;
}

export type ThreadGroupHeadingAction = "pin" | "settle" | "snooze" | "wake";

export type ThreadGroupHeadingActionPlan =
  | {
      readonly kind: "pin" | "unpin" | "settle" | "unsettle" | "snooze" | "unsnooze";
      readonly threads: ReadonlyArray<EnvironmentThreadShell>;
    }
  /** A thread under the heading cannot snooze yet, so the group keeps its threads together. */
  | {
      readonly kind: "cannot-snooze";
      readonly thread: EnvironmentThreadShell;
      /** Why, for the alert. */
      readonly reason: string;
    };

// The order canSnooze checks in: what waits on the user, then a guest's message, then a turn starting.
function snoozeBlockedReason(thread: EnvironmentThreadShell) {
  const request = thread.source?.pendingRuntimeRequest;
  if (
    thread.hasPendingApprovals ||
    thread.pendingSubagentRequest != null ||
    (request != null && request.kind !== "user_input")
  ) {
    return msg("This thread is waiting on you. Respond to the pending request before snoozing it.");
  }
  if ((thread.pendingGuestMessageCount ?? 0) > 0) {
    return msg("A guest sent this thread a message. Review it before snoozing the thread.");
  }
  return msg("This thread is still starting a turn. Try again once it's running.");
}

/** Which of a group heading's menu items this connection may use on every machine under it. */
export function threadGroupHeadingPermissions(input: {
  readonly heading: Pick<ThreadListGroupHeading, "environmentIds">;
  readonly canOperate: (environmentId: EnvironmentId) => boolean;
  /** Settle, snooze and their undo, which a triage-only connection may also do. */
  readonly canTriage: (environmentId: EnvironmentId) => boolean;
  readonly pinningEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly settlementEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly snoozeEnvironmentIds: ReadonlySet<EnvironmentId>;
}) {
  const every = (allowed: (environmentId: EnvironmentId) => boolean) =>
    input.heading.environmentIds.every(allowed);
  return {
    canEdit: every(input.canOperate),
    canPin: every((id) => input.canOperate(id) && input.pinningEnvironmentIds.has(id)),
    canSettle: every((id) => input.canTriage(id) && input.settlementEnvironmentIds.has(id)),
    canSnooze: every((id) => input.canTriage(id) && input.snoozeEnvironmentIds.has(id)),
  };
}

/**
 * What a group heading's menu item does to the current threads under it, as the web sidebar's
 * group menu does: Pin and Settle turn into Unpin and Reopen in their own sections.
 */
export function resolveThreadGroupHeadingAction(input: {
  readonly heading: Pick<ThreadListGroupHeading, "section" | "group" | "threadKeys">;
  readonly action: ThreadGroupHeadingAction;
  /** Every loaded thread shell. */
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly now: string;
}): ThreadGroupHeadingActionPlan {
  const { heading, action } = input;
  const byKey = new Map<string, EnvironmentThreadShell>(
    input.threads.map((thread) => [`${thread.environmentId}:${thread.id}`, thread]),
  );
  // In the heading's order, so pinning keeps the group's order. The keys date from the last
  // render, so a thread that has since left the group is dropped.
  const members = heading.threadKeys.flatMap((key) => {
    const thread = byKey.get(key);
    return thread?.group?.id === heading.group.id ? [thread] : [];
  });
  switch (action) {
    case "pin":
      return {
        kind: heading.section === "pinned" ? "unpin" : "pin",
        threads: threadGroupPinTargets(
          { section: heading.section, groupId: heading.group.id },
          members,
          pinnedThreadsByGroup(input.threads),
        ),
      };
    case "settle":
      return { kind: heading.section === "settled" ? "unsettle" : "settle", threads: members };
    case "wake":
      return { kind: "unsnooze", threads: members };
    case "snooze": {
      const blocked = members.find((thread) => !canSnooze(thread, { now: input.now }));
      return blocked
        ? { kind: "cannot-snooze", thread: blocked, reason: snoozeBlockedReason(blocked) }
        : { kind: "snooze", threads: members };
    }
  }
}

export interface ThreadListGroupHeadingPlacement {
  /** Lists before `items[index]`, or last in its section when no row of the section follows. */
  readonly index: number;
  readonly heading: ThreadListGroupHeading;
}

export type ThreadListPlacement =
  | ThreadListGroupHeadingPlacement
  | (ThreadListHeadingRowPlacement & { readonly section: ThreadListSection });

export function threadGroupHeadingsEqual(a: ThreadListGroupHeading, b: ThreadListGroupHeading) {
  return (
    a.key === b.key &&
    sameThreadGroup(a.group, b.group) &&
    a.count === b.count &&
    a.partial === b.partial &&
    a.collapsed === b.collapsed &&
    a.state === b.state &&
    a.present.join() === b.present.join() &&
    a.active === b.active &&
    a.dot === b.dot &&
    a.pullRequestCount === b.pullRequestCount &&
    a.sharedWakeAt === b.sharedWakeAt &&
    a.environmentIds.join("\n") === b.environmentIds.join("\n") &&
    a.threadKeys.join("\n") === b.threadKeys.join("\n")
  );
}

/**
 * Headings for the groups in one section's rows, and the rows left once collapsed groups hide
 * theirs. A collapsed group still lists the selected thread. `loaded` is every loaded thread of
 * the shelf when `threads` shows part of it.
 */
function layoutThreadGroupSection(input: {
  readonly groupIcons: ReturnType<typeof threadGroupIcons>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly loaded?: ReadonlyArray<EnvironmentThreadShell>;
  readonly section: ThreadListSection;
  /** The list index of the section's first row. */
  readonly startIndex: number;
  readonly toggledGroupKeys: ReadonlySet<string> | undefined;
  readonly selectedThreadKey: string | null;
  readonly contents: HeadingContents;
}) {
  const { threads, section } = input;
  const groups = threadGroups(threads);
  const placements: ThreadListPlacement[] = [];
  const ends = new Set<EnvironmentThreadShell>();
  const activeIds = new Set<string>();
  // Rows listed from a shelf under a heading.
  const shelved = new Map<EnvironmentThreadShell, HeadingShelf>();
  if (groups.size === 0) {
    return { threads, outlines: null, placements, ends, activeIds, shelved };
  }
  const loadedGroups =
    input.loaded === undefined || input.loaded === threads ? null : threadGroups(input.loaded);
  const outlines = threadGroupRows(threads);
  const shown: EnvironmentThreadShell[] = [];
  const listedGroups = new Set<string>();
  for (const thread of threads) {
    const group = thread.group;
    if (!group) {
      shown.push(thread);
      continue;
    }
    // A group's members are adjacent, so its whole block lists at the first one.
    if (listedGroups.has(group.id)) continue;
    listedGroups.add(group.id);
    const members = groups.get(group.id)!;
    const collapsed = threadGroupCollapsed(section, group.id, input.toggledGroupKeys);
    const wake = members[0]!.snoozedUntil ?? null;
    const selected = members.find(
      (member) => `${member.environmentId}:${member.id}` === input.selectedThreadKey,
    );
    const key = `group:${section}:${group.id}`;
    const content = input.contents.get(key);
    const main = collapsed
      ? selected
        ? [selected]
        : []
      : members.filter((member) => !content?.shelved.has(member));
    const index = input.startIndex + shown.length;
    const block = headingBlock(key, main, content, index);
    if (selected) activeIds.add(group.id);
    const icon = input.groupIcons.get(group.id);
    placements.push({
      index,
      heading: {
        key,
        group: icon ? { ...group, icon } : group,
        section,
        count: members.length,
        partial: (loadedGroups?.get(group.id)?.length ?? 0) > members.length,
        collapsed,
        state: content?.state ?? (collapsed ? "collapsed" : "unsettled"),
        present: content?.present ?? [],
        active: selected !== undefined,
        dot: collapsed ? resolveProjectFolderDot(members) : null,
        pullRequestCount: threadGroupPullRequestCount(members),
        sharedWakeAt:
          section === "snoozed" && members.every((member) => member.snoozedUntil === wake)
            ? wake
            : null,
        environmentIds: [...new Set(members.map((member) => member.environmentId))].sort(),
        threadKeys: members.map((member) => `${member.environmentId}:${member.id}`),
      },
    });
    placements.push(...block.extraRows.map((placement) => ({ ...placement, section })));
    const rowOutline = outlines.get(members.at(-1)!)!;
    for (const row of block.rows) {
      if (row.shelf !== null) {
        shelved.set(row.thread, row.shelf);
        outlines.set(row.thread, { ...rowOutline, heading: null });
      }
      shown.push(row.thread);
    }
    const last = block.rows.at(-1)?.thread;
    if (last) ends.add(last);
  }
  return { threads: shown, outlines, placements, ends, activeIds, shelved };
}

export interface ThreadListItem {
  readonly outline?: ThreadGroupRow | undefined;
  /** The last row its group's heading lists. */
  readonly groupEnd?: boolean;
  /** Its group holds the selected thread. */
  readonly groupActive?: boolean;
  readonly thread: EnvironmentThreadShell;
  readonly variant: ThreadListVariant;
  readonly snoozed: boolean;
  readonly pinned: boolean;
  readonly wokeAt: string | null;
  readonly isLast: boolean;
}

export interface ThreadListLayout {
  readonly items: ThreadListItem[];
  readonly projectFolders?: ReadonlyArray<ThreadListProjectFolder> | null;
  readonly hiddenSettledCount: number;
  /** The loaded settled rows that may list, before the shelf's visible limit. */
  readonly listedSettledThreads: ReadonlyArray<EnvironmentThreadShell>;
  /** How many of those no heading lists. */
  readonly listedShelfSettledCount?: number;
  readonly workingCount: number;
  readonly workingShelfHeaderIndex: number | null;
  readonly snoozedCount: number;
  readonly snoozedShelfHeaderIndex: number | null;
  readonly settledCount: number;
  readonly settledShelfHeaderIndex: number | null;
  /** Arm a timeout here to repartition at snooze expiry rather than the next minute tick. */
  readonly nextSnoozeWakeAt: string | null;
  /** Threads listed only because their messages match the search. */
  readonly contentOnlyThreadKeys: ReadonlySet<string>;
  /** Group headings and the rows under them that are not threads, in list order. */
  readonly groupHeadings?: ReadonlyArray<ThreadListPlacement>;
}

export interface ThreadListGroupListItem {
  readonly type: "list-group";
  readonly key: string;
  readonly heading: ThreadListGroupHeading;
  readonly sharedWakeLabelText: string | undefined;
}

export interface ThreadListThreadRow {
  readonly type: "list-thread";
  readonly key: string;
  readonly item: ThreadListItem;
  readonly snoozeWakeLabelText: string | undefined;
  readonly timeLabel: string;
  readonly showTrailingDivider: boolean;
  /** Include queued state in item equality; outbox writes do not update thread shells. */
  readonly hasQueuedMessages: boolean;
  readonly reorderSupported: boolean;
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
}

export interface ThreadListPendingListItem<
  P extends ThreadListPendingTask = ThreadListPendingTask,
> {
  readonly type: "list-pending";
  readonly key: string;
  readonly pendingTask: P;
  readonly showPendingDivider: boolean;
  readonly showTrailingDivider: boolean;
}

export interface ThreadListWorkingShelfListItem {
  readonly type: "list-working-shelf";
  readonly key: "list-working-shelf";
  readonly count: number;
  readonly expanded: boolean;
  readonly disabled: boolean;
}

export interface ThreadListSnoozedShelfListItem {
  readonly type: "list-snoozed-shelf";
  readonly key: "list-snoozed-shelf";
  readonly count: number;
  readonly expanded: boolean;
  /** Include disabled state in item equality; recycled cells ignore render-closure updates. */
  readonly disabled: boolean;
}

export interface ThreadListSettledShelfListItem {
  readonly type: "list-settled-shelf";
  readonly key: "list-settled-shelf";
  readonly count: number;
  readonly expanded: boolean;
  readonly disabled: boolean;
}

export interface ThreadListProjectFolderListItem {
  readonly type: "list-project-folder";
  readonly key: string;
  readonly folderKey: string;
  readonly collapsed: boolean;
  readonly state: ThreadHeadingState;
  readonly present: readonly HeadingShelf[];
  readonly hiddenCount: number;
  readonly dot: ProjectFolderDot | null;
  readonly disabled: boolean;
}

export interface ThreadListHeadingShelfListItem {
  readonly type: "list-heading-shelf";
  readonly key: string;
  readonly headingKey: string;
  readonly shelf: HeadingShelf;
  readonly count: number;
  readonly open: boolean;
  readonly disabled: boolean;
}

export interface ThreadListHeadingOlderListItem {
  readonly type: "list-heading-older";
  readonly key: string;
  readonly row: Extract<ThreadListHeadingRow, { kind: "older" }>;
  /** Carried in the item: recycled cells ignore render-closure updates. */
  readonly state: "loading" | "failed" | undefined;
}

export type ThreadListRowItem<P extends ThreadListPendingTask = ThreadListPendingTask> =
  | ThreadListThreadRow
  | ThreadListGroupListItem
  | ThreadListPendingListItem<P>
  | ThreadListProjectFolderListItem
  | ThreadListHeadingShelfListItem
  | ThreadListHeadingOlderListItem
  | ThreadListWorkingShelfListItem
  | ThreadListSnoozedShelfListItem
  | ThreadListSettledShelfListItem;

type HeadingRowItem = ThreadListHeadingShelfListItem | ThreadListHeadingOlderListItem;

function toHeadingRowItem(
  row: ThreadListHeadingRow,
  shelfDisabled: boolean,
  olderStates: ReadonlyMap<string, ThreadListHeadingOlderListItem["state"]> | undefined,
): HeadingRowItem {
  return row.kind === "older"
    ? {
        type: "list-heading-older",
        key: `list-heading-older:${row.headingKey}`,
        row,
        state: olderStates?.get(row.headingKey),
      }
    : {
        type: "list-heading-shelf",
        key: `list-heading-shelf:${row.shelf}:${row.headingKey}`,
        headingKey: row.headingKey,
        shelf: row.shelf,
        count: row.count,
        open: row.open,
        disabled: shelfDisabled,
      };
}

/**
 * Interleaves placed rows with the rows at `start` up to `end` of `rows`. A placement at `end`
 * closes the range; `listed` holds only the placements of the range's own sections.
 */
function withPlacements<Row, Placement extends { readonly index: number }, Item>(
  rows: ReadonlyArray<Row>,
  start: number,
  end: number,
  listed: ReadonlyArray<Placement>,
  toItem: (placement: Placement) => Item,
): Array<Row | Item> {
  if (listed.length === 0) return rows.slice(start, end);
  const out: Array<Row | Item> = [];
  let next = 0;
  for (let index = start; index <= end; index += 1) {
    while (next < listed.length && listed[next]!.index <= index) {
      out.push(toItem(listed[next]!));
      next += 1;
    }
    if (index < end) out.push(rows[index]!);
  }
  return out;
}

function spliceProjectFolderListItems<Item>(
  threadItems: ReadonlyArray<Item>,
  activeEnd: number,
  folders: ReadonlyArray<ThreadListProjectFolder>,
  shelfDisabled: boolean,
  olderStates: ReadonlyMap<string, ThreadListHeadingOlderListItem["state"]> | undefined,
): Array<Item | ThreadListProjectFolderListItem | HeadingRowItem> {
  const out: Array<Item | ThreadListProjectFolderListItem | HeadingRowItem> = threadItems.slice(
    0,
    folders[0]?.startIndex ?? activeEnd,
  );
  for (const folder of folders) {
    out.push({
      type: "list-project-folder",
      key: `list-project-folder:${folder.key}`,
      folderKey: folder.key,
      collapsed: folder.collapsed,
      state: folder.state,
      present: folder.present,
      hiddenCount: folder.hiddenCount,
      dot: folder.dot,
      disabled: shelfDisabled,
    });
    out.push(
      ...withPlacements(
        threadItems,
        folder.startIndex,
        folder.startIndex + folder.rowCount,
        folder.extraRows,
        (placement) => toHeadingRowItem(placement.row, shelfDisabled, olderStates),
      ),
    );
  }
  return out;
}

function projectFolderListItemsAreEqual(
  previous: { readonly type: string },
  item: ThreadListProjectFolderListItem,
): boolean {
  const prev = previous as ThreadListProjectFolderListItem;
  return (
    prev.type === "list-project-folder" &&
    prev.folderKey === item.folderKey &&
    prev.collapsed === item.collapsed &&
    prev.state === item.state &&
    prev.present.join() === item.present.join() &&
    prev.hiddenCount === item.hiddenCount &&
    prev.dot === item.dot &&
    prev.disabled === item.disabled
  );
}

/** Compare rebuilt items by content so minute ticks and partition runs do not re-render every mounted row. */
export function threadListRowsAreEqual<P extends ThreadListPendingTask>(
  previous: ThreadListRowItem<P>,
  item: ThreadListRowItem<P>,
): boolean {
  switch (item.type) {
    case "list-thread":
      return (
        previous.type === "list-thread" &&
        previous.key === item.key &&
        previous.item.thread === item.item.thread &&
        groupRowsEqual(previous.item.outline, item.item.outline) &&
        previous.item.groupEnd === item.item.groupEnd &&
        previous.item.groupActive === item.item.groupActive &&
        previous.item.variant === item.item.variant &&
        previous.item.snoozed === item.item.snoozed &&
        previous.item.pinned === item.item.pinned &&
        previous.item.wokeAt === item.item.wokeAt &&
        previous.snoozeWakeLabelText === item.snoozeWakeLabelText &&
        previous.timeLabel === item.timeLabel &&
        previous.showTrailingDivider === item.showTrailingDivider &&
        previous.hasQueuedMessages === item.hasQueuedMessages &&
        previous.reorderSupported === item.reorderSupported &&
        previous.canMoveUp === item.canMoveUp &&
        previous.canMoveDown === item.canMoveDown
      );
    case "list-group":
      return (
        previous.type === "list-group" &&
        previous.sharedWakeLabelText === item.sharedWakeLabelText &&
        threadGroupHeadingsEqual(previous.heading, item.heading)
      );
    case "list-pending":
      return (
        previous.type === "list-pending" &&
        previous.key === item.key &&
        previous.pendingTask === item.pendingTask &&
        previous.showPendingDivider === item.showPendingDivider &&
        previous.showTrailingDivider === item.showTrailingDivider
      );
    case "list-project-folder":
      return projectFolderListItemsAreEqual(previous, item);
    case "list-heading-shelf":
      return (
        previous.type === "list-heading-shelf" &&
        previous.key === item.key &&
        previous.count === item.count &&
        previous.open === item.open &&
        previous.disabled === item.disabled
      );
    case "list-heading-older":
      return (
        previous.type === item.type && previous.key === item.key && previous.state === item.state
      );
    case "list-working-shelf":
      return (
        previous.type === "list-working-shelf" &&
        previous.count === item.count &&
        previous.expanded === item.expanded &&
        previous.disabled === item.disabled
      );
    case "list-snoozed-shelf":
      return (
        previous.type === "list-snoozed-shelf" &&
        previous.count === item.count &&
        previous.expanded === item.expanded &&
        previous.disabled === item.disabled
      );
    case "list-settled-shelf":
      return (
        previous.type === "list-settled-shelf" &&
        previous.count === item.count &&
        previous.expanded === item.expanded &&
        previous.disabled === item.disabled
      );
  }
}

// Shells are replaced on change, so a shell's status checks and parsed label time stay valid.
const threadTimeLabelSources = new WeakMap<
  EnvironmentThreadShell,
  {
    readonly variant: ThreadListVariant;
    readonly snoozed: boolean;
    readonly timestamp: number | null;
  }
>();

/** The epoch ms a row's time label counts from, or null when its status replaces the label. */
function threadTimeLabelTimestamp(
  thread: EnvironmentThreadShell,
  variant: ThreadListVariant,
  snoozed: boolean,
): number | null {
  const cached = threadTimeLabelSources.get(thread);
  if (cached?.variant === variant && cached.snoozed === snoozed) return cached.timestamp;
  const timestamp =
    variant !== "slim" &&
    (resolveThreadListRowStatus(thread) !== "ready" || hasUnseenCompletion(thread))
      ? null
      : Date.parse(
          (variant === "slim" && !snoozed ? resolveSettledThreadTimestamp(thread) : null) ??
            resolveThreadActivityTimestamp(thread) ??
            thread.createdAt,
        );
  threadTimeLabelSources.set(thread, { variant, snoozed, timestamp });
  return timestamp;
}

/**
 * Resolves row time labels for one list build. Rows share few distinct elapsed times, so each
 * is translated once per resolver; make a new one per build so the clock and language stay current.
 */
function createThreadListTimeLabelResolver(resolve: M) {
  const elapsedLabels = new Map<number, string>();
  return (item: ThreadListItem, showSnoozeWakeLabel: boolean): string => {
    if (showSnoozeWakeLabel || (item.variant !== "slim" && item.wokeAt !== null)) return "";
    const timestamp = threadTimeLabelTimestamp(item.thread, item.variant, item.snoozed);
    if (timestamp === null) return "";
    const elapsedMs = relativeTimeElapsedMs(timestamp);
    if (elapsedMs === null) return "";
    let label = elapsedLabels.get(elapsedMs);
    if (label === undefined) {
      label = formatCompactRelativeElapsed(elapsedMs, resolve);
      elapsedLabels.set(elapsedMs, label);
    }
    return label;
  };
}

export function buildThreadListRowItems<P extends ThreadListPendingTask>(input: {
  readonly items: ReadonlyArray<ThreadListItem>;
  readonly pendingTasks: ReadonlyArray<P>;
  readonly projectFolders?: ThreadListLayout["projectFolders"];
  readonly workingCount?: number;
  readonly workingShelfExpanded?: boolean;
  readonly workingShelfHeaderIndex?: number | null;
  readonly snoozedCount?: number;
  readonly snoozedShelfExpanded?: boolean;
  readonly snoozedShelfHeaderIndex?: number | null;
  readonly settledCount?: number;
  readonly settledShelfExpanded?: boolean;
  readonly settledShelfHeaderIndex?: number | null;
  readonly snoozeLabelNow?: string;
  /** Rows report `reorderSupported` only when the app passes these. */
  readonly pinReorderEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly activeReorderEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly workingShelfEnabled?: boolean;
  readonly queuedThreadKeys?: ReadonlySet<string>;
  readonly moveAvailability?: ReadonlyMap<string, ThreadMoveAvailability>;
  readonly shelfPreferencesLoading?: boolean;
  readonly groupHeadings?: ThreadListLayout["groupHeadings"];
  /** Older settled threads are loading, or their last read failed. */
  /** By heading key; a heading with no entry is idle. */
  readonly headingOlderStates?: ReadonlyMap<string, ThreadListHeadingOlderListItem["state"]>;
  readonly resolve?: M;
}): ThreadListRowItem<P>[] {
  const resolve = input.resolve ?? mSource;
  const queuedThreadKeys = input.queuedThreadKeys?.size ? input.queuedThreadKeys : undefined;
  const placements = input.groupHeadings ?? [];
  // A Snoozed heading that shows one wake time for its rows replaces their own labels.
  const sharedWakeGroups = new Set(
    placements.flatMap((placement) =>
      "heading" in placement && placement.heading.sharedWakeAt !== null
        ? [placement.heading.group.id]
        : [],
    ),
  );
  const timeLabel = createThreadListTimeLabelResolver(resolve);
  const threadItems = input.items.map((item): ThreadListRowItem<P> => {
    const snoozeWakeLabelText =
      item.snoozed &&
      item.thread.snoozedUntil != null &&
      input.snoozeLabelNow !== undefined &&
      !(item.thread.group && sharedWakeGroups.has(item.thread.group.id))
        ? snoozeWakeLabel(item.thread.snoozedUntil, { now: input.snoozeLabelNow }, resolve)
        : undefined;
    const move =
      item.variant === "card"
        ? input.moveAvailability?.get(`${item.thread.environmentId}:${item.thread.id}`)
        : undefined;
    const reorderSupported =
      !item.snoozed &&
      (item.pinned
        ? input.pinReorderEnvironmentIds?.has(item.thread.environmentId) === true
        : input.workingShelfEnabled !== true &&
          input.activeReorderEnvironmentIds?.has(item.thread.environmentId) === true);
    return {
      type: "list-thread",
      key: `list-thread:${item.thread.environmentId}:${item.thread.id}`,
      item,
      snoozeWakeLabelText,
      timeLabel: timeLabel(item, snoozeWakeLabelText !== undefined),
      showTrailingDivider: false,
      hasQueuedMessages:
        queuedThreadKeys?.has(`${item.thread.environmentId}:${item.thread.id}`) === true,
      reorderSupported,
      canMoveUp: move?.canMoveUp === true,
      canMoveDown: move?.canMoveDown === true,
    };
  });
  const pendingItems = input.pendingTasks.map((pendingTask, index): ThreadListRowItem<P> => ({
    type: "list-pending",
    key: `list-${pendingTask.key}`,
    pendingTask,
    showPendingDivider: index === 0,
    showTrailingDivider: false,
  }));
  const workingCount = input.workingCount ?? 0;
  const workingShelfHeaderIndex = input.workingShelfHeaderIndex ?? null;
  const snoozedCount = input.snoozedCount ?? 0;
  const snoozedShelfHeaderIndex = input.snoozedShelfHeaderIndex ?? null;
  const settledCount = input.settledCount ?? 0;
  const settledShelfHeaderIndex = input.settledShelfHeaderIndex ?? null;
  const snoozedEnd = settledShelfHeaderIndex ?? threadItems.length;
  const workingEnd = snoozedShelfHeaderIndex ?? snoozedEnd;
  const activeEnd = workingShelfHeaderIndex ?? workingEnd;
  const shelfDisabled = input.shelfPreferencesLoading === true;
  const toGroupItem = (heading: ThreadListGroupHeading): ThreadListGroupListItem => ({
    type: "list-group",
    key: `list-${heading.key}`,
    heading,
    sharedWakeLabelText:
      heading.sharedWakeAt !== null && input.snoozeLabelNow !== undefined
        ? snoozeWakeLabel(heading.sharedWakeAt, { now: input.snoozeLabelNow }, resolve)
        : undefined,
  });
  const section = (start: number, end: number, sections: ReadonlyArray<ThreadListSection>) =>
    withPlacements(
      threadItems,
      start,
      end,
      placements.filter((placement) =>
        sections.includes("heading" in placement ? placement.heading.section : placement.section),
      ),
      (placement) =>
        "heading" in placement
          ? toGroupItem(placement.heading)
          : toHeadingRowItem(placement.row, shelfDisabled, input.headingOlderStates),
    );
  const folders = input.projectFolders;
  // Folders list only the active section, whose rows have no headings.
  const pinnedEnd = folders?.[0]?.startIndex ?? activeEnd;
  const result: ThreadListRowItem<P>[] = [
    ...pendingItems,
    ...(folders != null
      ? [
          ...section(0, pinnedEnd, ["pinned"]),
          ...spliceProjectFolderListItems(
            threadItems,
            activeEnd,
            folders,
            shelfDisabled,
            input.headingOlderStates,
          ).slice(pinnedEnd),
        ]
      : section(0, activeEnd, ["pinned", "active"])),
  ];
  if (workingShelfHeaderIndex !== null && workingCount > 0) {
    result.push({
      type: "list-working-shelf",
      key: "list-working-shelf",
      count: workingCount,
      expanded: input.workingShelfExpanded === true,
      disabled: shelfDisabled,
    });
    result.push(...section(workingShelfHeaderIndex, workingEnd, ["working"]));
  }
  if (snoozedShelfHeaderIndex !== null && snoozedCount > 0) {
    result.push({
      type: "list-snoozed-shelf",
      key: "list-snoozed-shelf",
      count: snoozedCount,
      expanded: input.snoozedShelfExpanded === true,
      disabled: shelfDisabled,
    });
    result.push(...section(snoozedShelfHeaderIndex, snoozedEnd, ["snoozed"]));
  }
  if (settledShelfHeaderIndex !== null && settledCount > 0) {
    result.push({
      type: "list-settled-shelf",
      key: "list-settled-shelf",
      count: settledCount,
      expanded: input.settledShelfExpanded !== false,
      disabled: shelfDisabled,
    });
    result.push(...section(settledShelfHeaderIndex, threadItems.length, ["settled"]));
  }
  const divided = result.map((entry, index) => {
    if (entry.type !== "list-thread" && entry.type !== "list-pending") return entry;
    const next = result[index + 1];
    const showTrailingDivider =
      next?.type === "list-thread" || (next?.type === "list-pending" && !next.showPendingDivider);
    return showTrailingDivider === entry.showTrailingDivider
      ? entry
      : { ...entry, showTrailingDivider };
  });
  return divided;
}

// threadList.ts re-exports this module and is the entry apps import, so this module runs first:
// nothing imported from it may be read until a function here is called.
let sortSettledThreadsReusingLast:
  | ReturnType<typeof createMemoizedSettledThreadSorter<EnvironmentThreadShell>>
  | undefined;

const NO_CONTENT_ONLY_KEYS: ReadonlySet<string> = new Set();

export function buildThreadListItems(input: {
  readonly pendingOrder?: PendingThreadOrder | null;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly environmentId: EnvironmentId | null;
  readonly projectRefs?: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  }> | null;
  readonly delegatedUnderParent?: ReadonlySet<string>;
  readonly searchQuery: string;
  readonly messageMatches?: ThreadListMessageMatches;
  /** Titles a search also matches, by `environmentId:projectId`; leave scratch projects out. */
  readonly projectTitleByKey?: ReadonlyMap<string, string>;
  readonly environmentLabelById?: ReadonlyMap<EnvironmentId, string>;
  readonly settledLimit?: number;
  readonly now: string;
  readonly workingShelfEnabled?: boolean;
  readonly workingShelfExpanded?: boolean;
  readonly projectFolders?: ThreadListProjectFolders | null;
  readonly isWorking?: (thread: EnvironmentThreadShell) => boolean;
  readonly inboxReturnAt?: (thread: EnvironmentThreadShell) => number | undefined;
  readonly snoozedShelfExpanded?: boolean;
  readonly settledShelfExpanded?: boolean;
  readonly selectedThreadKey?: string | null;
  readonly queuedThreadKeys?: ReadonlySet<string>;
  /** Whether the shelf may list a settled row yet; older settled rows load in pages. */
  readonly isListedSettled?: (thread: EnvironmentThreadShell) => boolean;
  /** Settled threads in scope that are not local (older settled threads not loaded). */
  readonly unloadedSettledCount?: number;
  /** Groups toggled away from how their section starts (see threadGroupCollapseKey). */
  readonly toggledGroupKeys?: ReadonlySet<string>;
  /** `headingShelfKey` of every open shelf under a group or folder heading. */
  readonly openShelfKeys?: ReadonlySet<string>;
  /** Settled threads not loaded yet, by `<environment id>:<project id>`. */
  readonly unloadedSettledByProject?: ReadonlyMap<string, number>;
  readonly unloadedSettledByGroup?: ReadonlyMap<string, ReadonlyMap<string, number>>;
}): ThreadListLayout {
  const now = input.now;
  const pending =
    input.pendingOrder == null
      ? null
      : reconcilePendingThreadOrder(
          input.pendingOrder,
          getThreadListOrderedSection({
            ...input,
            section: input.pendingOrder.section,
            pendingOrder: null,
          }),
        );
  const scopedProjectKeys = input.projectRefs
    ? new Set(input.projectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`))
    : null;
  const projectFolders = input.projectFolders ?? null;
  const workingShelfEnabled = input.workingShelfEnabled === true && projectFolders === null;
  sortSettledThreadsReusingLast ??= createMemoizedSettledThreadSorter<EnvironmentThreadShell>();
  sortSectionsReusingLast ??= createMemoizedSectionThreadSorters<EnvironmentThreadShell>();
  const partition = partitionThreadList({
    threads: input.threads,
    now,
    environmentId: input.environmentId,
    scopedProjectKeys,
    delegatedUnderParent: input.delegatedUnderParent,
    queuedThreadKeys: input.queuedThreadKeys?.size ? input.queuedThreadKeys : undefined,
    workingShelfEnabled,
    sortActiveBySend: projectFolders !== null,
    isWorking: input.isWorking,
    inboxReturnAt: input.inboxReturnAt,
    sortSettled: sortSettledThreadsReusingLast,
    sortSections: sortSectionsReusingLast,
  });

  if (foldSearchQuery(input.searchQuery).length > 0) {
    // Searching lists every match across shelves, in the order the palette and
    // the web sidebar use. Each row keeps its shelf's look.
    const { projectTitleByKey, environmentLabelById } = input;
    const { results, contentMatches } = searchThreadList(
      filterSearchableThreads(partition.searchableThreads),
      input.searchQuery,
      input.messageMatches,
      Date.parse(now),
      {
        ...(projectTitleByKey === undefined
          ? {}
          : {
              projectTitleOf: (thread) =>
                projectTitleByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null,
            }),
        ...(environmentLabelById === undefined
          ? {}
          : {
              environmentLabelOf: (thread) =>
                environmentLabelById.get(thread.environmentId) ?? null,
            }),
      },
    );
    const contentOnlyThreadKeys = new Set(
      contentMatches.map((thread) =>
        threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
      ),
    );
    const slim = new Set([...partition.snoozedThreads, ...partition.settledThreads]);
    const snoozedThreads = new Set(partition.snoozedThreads);
    const pinnedThreads = new Set(partition.pinnedThreads);
    return {
      items: results.map((thread, index) => ({
        thread,
        variant: slim.has(thread) ? "slim" : "card",
        snoozed: snoozedThreads.has(thread),
        // A pinned group brings its unpinned members into Pinned.
        pinned: pinnedThreads.has(thread) && thread.pinnedAt != null,
        wokeAt: slim.has(thread) ? null : resolveThreadListWokeAt(thread, { now }),
        isLast: index === results.length - 1,
      })),
      hiddenSettledCount: 0,
      listedSettledThreads: [],
      workingCount: 0,
      workingShelfHeaderIndex: null,
      snoozedCount: 0,
      snoozedShelfHeaderIndex: null,
      settledCount: 0,
      settledShelfHeaderIndex: null,
      nextSnoozeWakeAt: partition.nextSnoozeWakeAt,
      contentOnlyThreadKeys,
    };
  }

  // A pending reorder can split a group, so its members are put back together.
  const orderedPinned = adjacentGroupMembers(
    applyPendingThreadOrder(partition.pinnedThreads, "pinned", pending),
  );
  const orderedActive =
    projectFolders !== null || workingShelfEnabled
      ? partition.activeThreads
      : adjacentGroupMembers(
          applyPendingThreadOrder(partition.activeThreads, "active", pending),
          true,
        );
  const selectedThreadKey = input.selectedThreadKey ?? null;
  const buckets =
    projectFolders === null ? null : bucketProjectFolders(projectFolders.groups, orderedActive);
  const groupHeadingsOf = (
    section: "pinned" | "active" | "working",
    threads: ReadonlyArray<EnvironmentThreadShell>,
  ) =>
    [...threadGroups(threads)].map(([groupId, members]) => ({
      key: `group:${section}:${groupId}`,
      groupId,
      collapsed: threadGroupCollapsed(section, groupId, input.toggledGroupKeys),
      projects: new Set(members.map((t) => `${t.environmentId}:${t.projectId}`)),
    }));
  // Folder mode has no Working shelf of its own, but its folders and groups follow the setting.
  const checkWorking = input.isWorking ?? isThreadWorking;
  // Claim order: a thread two headings could list goes to the first.
  const {
    content: contents,
    snoozed: shelfSnoozedThreads,
    settled: shelfSettledThreads,
  } = resolveThreadHeadingShelves({
    headings: [
      ...groupHeadingsOf("pinned", orderedPinned),
      ...(buckets ?? []).map(({ group }) => ({
        key: threadFolderHeadingKey(group.key),
        collapsed: projectFolders!.collapsedKeys.has(group.key),
        projects: new Set(
          group.memberProjectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`),
        ),
      })),
      ...groupHeadingsOf("active", buckets === null ? orderedActive : []),
      ...groupHeadingsOf(
        "working",
        input.workingShelfExpanded === true ? partition.workingThreads : [],
      ),
    ],
    active: [...orderedPinned, ...orderedActive],
    isWorking: input.workingShelfEnabled === true ? checkWorking : null,
    snoozed: partition.snoozedThreads,
    settled: partition.settledThreads,
    openShelfKeys: input.openShelfKeys ?? new Set(),
    unloadedByProject: input.unloadedSettledByProject ?? new Map(),
    unloadedByGroup: input.unloadedSettledByGroup ?? new Map(),
    selectedThreadKey,
  });
  const shelves = deriveThreadListShelves({
    workingThreads: partition.workingThreads,
    snoozedThreads: shelfSnoozedThreads,
    settledThreads: shelfSettledThreads,
    workingShelfExpanded: input.workingShelfExpanded === true,
    snoozedShelfExpanded: input.snoozedShelfExpanded === true,
    settledShelfExpanded: input.settledShelfExpanded !== false,
    workingRouteThreadKey: selectedThreadKey,
    parkedRouteThreadKey: selectedThreadKey,
    settledLimit: input.settledLimit ?? Number.POSITIVE_INFINITY,
    isListedSettled: input.isListedSettled,
    unloadedSettledCount: input.unloadedSettledCount,
  });

  const items: ThreadListItem[] = [];
  const groupHeadings: ThreadListPlacement[] = [];
  const groupIcons = threadGroupIcons(input.threads);
  const push = (
    section: ThreadListSection,
    listed: ReadonlyArray<EnvironmentThreadShell>,
    shape: Pick<ThreadListItem, "variant" | "snoozed" | "pinned">,
    loaded: ReadonlyArray<EnvironmentThreadShell> | null = listed,
  ) => {
    // A closed shelf keeps only the open thread. Its group cannot expand until the shelf opens.
    const grouped =
      loaded === null || shape.variant === "folder"
        ? {
            threads: listed,
            outlines: null,
            placements: [],
            ends: null,
            activeIds: null,
            shelved: null,
          }
        : layoutThreadGroupSection({
            threads: listed,
            groupIcons,
            loaded,
            section,
            startIndex: items.length,
            toggledGroupKeys: input.toggledGroupKeys,
            selectedThreadKey,
            contents,
          });
    groupHeadings.push(...grouped.placements);
    for (const thread of grouped.threads) {
      const onShelf = grouped.shelved?.get(thread);
      items.push({
        thread,
        outline: grouped.outlines?.get(thread),
        ...(grouped.ends?.has(thread) ? { groupEnd: true } : {}),
        ...(thread.group && grouped.activeIds?.has(thread.group.id) ? { groupActive: true } : {}),
        ...shape,
        // A pinned group brings its unpinned members into Pinned.
        pinned: shape.pinned && thread.pinnedAt != null,
        wokeAt: shape.variant !== "slim" ? resolveThreadListWokeAt(thread, { now }) : null,
        isLast: false,
        // A snoozed or settled row under a heading offers what a row on those shelves does.
        ...(onShelf === "snoozed" || onShelf === "settled"
          ? {
              variant: "slim" as const,
              snoozed: onShelf === "snoozed",
              pinned: false,
              wokeAt: null,
            }
          : {}),
      });
    }
  };
  push("pinned", orderedPinned, { variant: "card", snoozed: false, pinned: true });
  let folders: ThreadListProjectFolder[] | null = null;
  if (buckets !== null) {
    const built = buildProjectFolderSections({
      buckets,
      collapsedKeys: projectFolders!.collapsedKeys,
      contents,
      startIndex: items.length,
      selectedThreadKey,
    });
    folders = built.folders;
    for (const { thread, shelf } of built.rows) {
      const setAside = shelf === "snoozed" || shelf === "settled";
      items.push({
        thread,
        variant: setAside ? "slim" : "folder",
        snoozed: shelf === "snoozed",
        pinned: false,
        wokeAt: setAside ? null : resolveThreadListWokeAt(thread, { now }),
        isLast: false,
      });
    }
  } else {
    push("active", orderedActive, { variant: "card", snoozed: false, pinned: false });
  }
  const workingShelfHeaderIndex = shelves.workingCount > 0 ? items.length : null;
  push(
    "working",
    shelves.visibleWorkingThreads,
    { variant: "card", snoozed: false, pinned: false },
    input.workingShelfExpanded ? partition.workingThreads : null,
  );
  const snoozedShelfHeaderIndex = shelves.snoozedCount > 0 ? items.length : null;
  push(
    "snoozed",
    shelves.visibleSnoozedThreads,
    { variant: "slim", snoozed: true, pinned: false },
    input.snoozedShelfExpanded ? partition.snoozedThreads : null,
  );
  const settledShelfHeaderIndex = shelves.settledCount > 0 ? items.length : null;
  push(
    "settled",
    shelves.renderedSettledThreads,
    { variant: "slim", snoozed: false, pinned: false },
    input.settledShelfExpanded !== false ? shelfSettledThreads : null,
  );
  const last = items.at(-1);
  if (last) {
    items[items.length - 1] = { ...last, isLast: true };
  }
  return {
    items,
    projectFolders: folders,
    hiddenSettledCount: shelves.hiddenSettledCount,
    // Rows a heading claims still count as loaded, or growth would page in more to replace them.
    listedSettledThreads:
      input.isListedSettled === undefined
        ? partition.settledThreads
        : partition.settledThreads.filter(input.isListedSettled),
    listedShelfSettledCount: shelves.listedSettledThreads.length,
    workingCount: shelves.workingCount,
    workingShelfHeaderIndex,
    snoozedCount: shelves.snoozedCount,
    snoozedShelfHeaderIndex,
    settledCount: shelves.settledCount,
    settledShelfHeaderIndex,
    nextSnoozeWakeAt: partition.nextSnoozeWakeAt,
    contentOnlyThreadKeys: NO_CONTENT_ONLY_KEYS,
    groupHeadings,
  };
}
