import { resolveSidebarRowLayout, type SidebarRowLayout } from "../threadRowLayout.ts";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import type { ProjectIconColor } from "@t3tools/contracts/project";
import { foldSearchText } from "@t3tools/shared/path";
import {
  legacyThreadPullRequestKey,
  resolveThreadCurrentPullRequestLink,
  threadPullRequestKeyOf,
  visibleThreadPullRequests,
} from "../threadPullRequests.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import type { ThreadListSection } from "./threadList.ts";

type Grouped = { readonly group?: ThreadGroup | null | undefined };

export function threadGroupIcons(threads: readonly Listed[]) {
  const icons = new Map<string, NonNullable<ThreadGroup["icon"]>>();
  for (const { group, archivedAt } of threads) {
    if (archivedAt === null && group?.icon && !icons.has(group.id)) icons.set(group.id, group.icon);
  }
  return icons;
}

export function threadGroups<T extends Grouped>(threads: readonly T[]) {
  const groups = new Map<string, T[]>();
  for (const thread of threads) {
    if (!thread.group) continue;
    const members = groups.get(thread.group.id);
    if (members) members.push(thread);
    else groups.set(thread.group.id, [thread]);
  }
  return groups;
}

// Each block takes its highest member's position in the shelf order. With `groupsFirst`, the
// blocks keep that order but list before every ungrouped thread. Pinned keeps the order of its
// pins, and Settled the order it pages in, so neither asks for it.
export function adjacentGroupMembers<T extends Grouped>(
  threads: readonly T[],
  groupsFirst = false,
): readonly T[] {
  const groups = threadGroups(threads);
  if (groups.size === 0) return threads;
  if (groupsFirst)
    return [...groups.values()].flat().concat(threads.filter((thread) => !thread.group));
  const result: T[] = [];
  for (const thread of threads) {
    if (!thread.group) result.push(thread);
    else {
      const members = groups.get(thread.group.id);
      if (members) result.push(...members);
      groups.delete(thread.group.id);
    }
  }
  return result;
}

// A pinned member keeps the whole group in Pinned. Snoozed and settled members are not passed in:
// those decisions stay per thread.
export function placePinnedGroups<T extends Grouped>(pinned: T[], active: T[]) {
  const pinnedGroups = new Set<string>();
  for (const thread of pinned) if (thread.group) pinnedGroups.add(thread.group.id);
  if (pinnedGroups.size === 0) return;
  const stay: T[] = [];
  for (const thread of active.splice(0)) {
    (thread.group && pinnedGroups.has(thread.group.id) ? pinned : stay).push(thread);
  }
  active.push(...stay);
}

type Pinnable = Grouped & {
  readonly archivedAt: string | null;
  readonly pinnedAt?: string | null | undefined;
};

const NO_PIN_TARGETS: readonly never[] = [];

/** Pinning promotes snoozed and settled threads, so those group headings do not offer it. */
export function threadGroupPinnable(section: ThreadListSection) {
  return section !== "snoozed" && section !== "settled";
}

/** Every unarchived pinned thread, by group. */
export function pinnedThreadsByGroup<T extends Pinnable>(threads: readonly T[]) {
  return threadGroups(
    threads.filter((thread) => thread.archivedAt === null && thread.pinnedAt != null),
  );
}

/**
 * What a group heading's Pin group acts on: the threads under it. Under Pinned it unpins, and also
 * reaches pinned members the list hides (other projects, snoozed, settled), since any of them would
 * bring the group back to Pinned.
 */
export function threadGroupPinTargets<T extends Pinnable>(
  heading: { readonly section: ThreadListSection; readonly groupId: string },
  members: readonly T[],
  pinnedByGroup: ReadonlyMap<string, readonly T[]>,
): readonly T[] {
  return heading.section === "pinned"
    ? (pinnedByGroup.get(heading.groupId) ?? NO_PIN_TARGETS)
    : members;
}

type GroupMember = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "projectId"
  | "modelSelection"
  | "pullRequests"
  | "linkedPullRequest"
  | "branchPullRequest"
>;

function pullRequestIdentity(thread: GroupMember) {
  // Every shown link counts: a row with a second pull request shows a badge its sibling does not.
  if (thread.pullRequests && resolveThreadCurrentPullRequestLink(thread.pullRequests)) {
    return visibleThreadPullRequests(thread.pullRequests)
      .map(threadPullRequestKeyOf)
      .sort()
      .join("\n");
  }
  const legacy = thread.linkedPullRequest ?? thread.branchPullRequest;
  return legacy ? threadPullRequestKeyOf(legacyThreadPullRequestKey(legacy)) : null;
}

/** The traits that differ between the members of a group. Mobile rows show only these. */
export interface GroupDifferences {
  readonly environment: boolean;
  readonly model: boolean;
  readonly pullRequest: boolean;
  readonly project: boolean;
  /** Two or more traits differ, so they take a line under the title. */
  readonly multiline: boolean;
  readonly layout: SidebarRowLayout;
}

const DIFFERENCES_WITH_SUBAGENTS = new WeakMap<GroupDifferences, SidebarRowLayout>();

// One shared object for each combination, so a row re-renders only when its traits change.
const DIFFERENCES: readonly GroupDifferences[] = Array.from({ length: 16 }, (_, mask) => {
  const [environment, model, pullRequest, project] = [1, 2, 4, 8].map((bit) => (mask & bit) !== 0);
  const multiline = Number(environment) + Number(model) + Number(pullRequest) > 1;
  const top = [
    ...(project ? ["projectIcon"] : []),
    "title",
    ...(pullRequest ? ["pullRequest"] : []),
  ];
  const layoutFor = (subagents: boolean) => {
    const detail = [
      ...(environment ? ["environment:wide"] : []),
      ...(subagents ? ["subagents"] : []),
      ...(model ? ["agents"] : []),
    ];
    // An item takes its first place, so a trait placed above is not hidden.
    return resolveSidebarRowLayout({
      top: multiline ? top : [...top, ...detail],
      bottom: multiline ? detail : [],
      keep: multiline ? ["bottom"] : [],
      hidden: [
        "projectIcon",
        "projectName",
        "environment",
        "branch",
        "terminals",
        "subagents",
        "pullRequest",
        "issues",
        "agents",
        "time",
      ],
    });
  };
  const differences: GroupDifferences = {
    environment: environment!,
    model: model!,
    pullRequest: pullRequest!,
    project: project!,
    multiline,
    layout: layoutFor(false),
  };
  DIFFERENCES_WITH_SUBAGENTS.set(differences, layoutFor(true));
  return differences;
});

export function threadGroupRowLayout(
  differences: GroupDifferences,
  rowLayout: SidebarRowLayout,
): SidebarRowLayout {
  return rowLayout.hidden.some((token) => token.id === "subagents")
    ? differences.layout
    : (DIFFERENCES_WITH_SUBAGENTS.get(differences) ?? differences.layout);
}

function groupDifferences<T extends GroupMember>(
  members: readonly T[],
  projectKey: (thread: T) => string,
): GroupDifferences {
  const first = members[0]!;
  const pullRequest = pullRequestIdentity(first);
  const differs = (same: (thread: T) => boolean) => members.some((thread) => !same(thread));
  return DIFFERENCES[
    (differs((t) => t.environmentId === first.environmentId) ? 1 : 0) |
      (differs(
        (t) =>
          t.modelSelection.model === first.modelSelection.model &&
          t.modelSelection.instanceId === first.modelSelection.instanceId,
      )
        ? 2
        : 0) |
      (differs((t) => pullRequestIdentity(t) === pullRequest) ? 4 : 0) |
      (differs((t) => projectKey(t) === projectKey(first)) ? 8 : 0)
  ]!;
}

export interface ThreadGroupRow {
  /** The group name and member count, on the first row of the group only. */
  readonly heading: string | null;
  readonly differences: GroupDifferences;
  readonly color: ProjectIconColor | undefined;
}

export function groupRowsEqual(a: ThreadGroupRow | undefined, b: ThreadGroupRow | undefined) {
  return (
    a === b ||
    (a?.heading === b?.heading && a?.differences === b?.differences && a?.color === b?.color)
  );
}

// Native virtual lists render a heading with the first row so that shelf offsets
// and swipe targets still refer to individual threads. `loaded` is every loaded thread of the
// shelf when `threads` is one page of it: a group with members below the page counts as "3+".
export function threadGroupRows(
  threads: readonly EnvironmentThreadShell[],
  icons: ReturnType<typeof threadGroupIcons>,
  loaded: readonly EnvironmentThreadShell[] = threads,
) {
  const rows = new Map<EnvironmentThreadShell, ThreadGroupRow>();
  const loadedGroups = loaded === threads ? null : threadGroups(loaded);
  for (const [id, members] of threadGroups(threads)) {
    const icon = icons.get(id);
    const differences = groupDifferences(members, (t) => `${t.environmentId}:${t.projectId}`);
    const more = (loadedGroups?.get(id)?.length ?? 0) > members.length ? "+" : "";
    for (const thread of members) {
      rows.set(thread, {
        heading:
          thread === members[0] ? `${thread.group!.name}  ·  ${members.length}${more}` : null,
        differences,
        color: icon && icon.kind !== "emoji" ? icon.color : undefined,
      });
    }
  }
  return rows;
}

export function threadGroupPullRequestCount(members: readonly GroupMember[]) {
  // A fork keeps its source's pull requests, so count each one once.
  const keys = new Set<string>();
  for (const thread of members) {
    const visible = visibleThreadPullRequests(thread.pullRequests);
    for (const link of visible) keys.add(threadPullRequestKeyOf(link));
    const legacy = thread.linkedPullRequest ?? thread.branchPullRequest;
    if (visible.length === 0 && legacy) {
      keys.add(threadPullRequestKeyOf(legacyThreadPullRequestKey(legacy)));
    }
  }
  return keys.size;
}

// Snoozed and Settled hold threads set aside, so their groups start collapsed.
const threadGroupStartsCollapsed = (section: ThreadListSection) =>
  section === "snoozed" || section === "settled";

// A saved key is a group toggled away from how its section starts. Pinned and Active cannot
// list the same group together, so sharing the bare group id preserves the state across
// pin/unpin. Parked shelves keep section-scoped keys so toggling there never collapses or
// expands the same group above.
function threadGroupCollapseKey(section: ThreadListSection, groupId: string) {
  return threadGroupStartsCollapsed(section) ? `${section}:${groupId}` : groupId;
}

export function threadGroupCollapsed(
  section: ThreadListSection,
  groupId: string,
  toggled: ReadonlySet<string> | undefined,
) {
  return (
    (toggled?.has(threadGroupCollapseKey(section, groupId)) ?? false) !==
    threadGroupStartsCollapsed(section)
  );
}

const MAX_TOGGLED_THREAD_GROUPS = 200;

/** Flips a group's saved toggle. Ids the list does not show stay saved; the cap bounds storage. */
export function toggleThreadGroupCollapse(
  toggled: readonly string[],
  section: ThreadListSection,
  groupId: string,
): string[] {
  const key = threadGroupCollapseKey(section, groupId);
  return toggled.includes(key)
    ? toggled.filter((id) => id !== key)
    : [...toggled, key].slice(-MAX_TOGGLED_THREAD_GROUPS);
}

/** What a group or folder heading keeps on its own shelves, in the order they list. */
export const HEADING_SHELVES = ["working", "snoozed", "settled"] as const;
export type HeadingShelf = (typeof HEADING_SHELVES)[number];

export function headingShelfKey(headingKey: string, shelf: HeadingShelf) {
  return `${shelf}:${headingKey}`;
}

/** Collapsed, open, open with the Working shelf but not every shelf, or all shelves open. */
export type ThreadHeadingState = "collapsed" | "unsettled" | "working" | "expanded";

function threadHeadingState(
  collapsed: boolean,
  open: ReadonlySet<HeadingShelf>,
  present: readonly HeadingShelf[],
): ThreadHeadingState {
  if (collapsed) return "collapsed";
  if (present.length > 0 && present.every((shelf) => open.has(shelf))) return "expanded";
  return present.includes("working") && open.has("working") ? "working" : "unsettled";
}

export interface ThreadHeadingView {
  readonly collapsed: boolean;
  readonly open: ReadonlySet<HeadingShelf>;
}

/** The open shelves a heading steps through after collapsed. */
const HEADING_STEPS: ReadonlyArray<readonly HeadingShelf[]> = [[], ["working"], HEADING_SHELVES];

/**
 * The view after a press, which cycles, or after a step up or down, which stops at either end.
 * Up goes to the first step that shows everything now shown and more, so steps that would look
 * the same, and shelves opened by hand into another mix, need no special case.
 */
export function stepThreadHeading(
  view: ThreadHeadingView,
  present: readonly HeadingShelf[],
  direction?: "up" | "down",
): ThreadHeadingView {
  const closed: ThreadHeadingView = { collapsed: true, open: view.open };
  if (view.collapsed) return direction === "down" ? view : { collapsed: false, open: new Set() };
  const shown = present.filter((shelf) => view.open.has(shelf));
  const lists = (step: readonly HeadingShelf[]) => present.filter((shelf) => step.includes(shelf));
  const next =
    direction === "down"
      ? HEADING_STEPS.findLast((step) => {
          const listed = lists(step);
          return listed.length < shown.length && listed.every((shelf) => shown.includes(shelf));
        })
      : HEADING_STEPS.find((step) => {
          const listed = lists(step);
          return listed.length > shown.length && shown.every((shelf) => listed.includes(shelf));
        });
  if (next !== undefined) return { collapsed: false, open: new Set(next) };
  return direction === "up" ? view : closed;
}

/**
 * Splits threads between the headings that list them. `claims` are tried in order, so a thread
 * two headings could list goes to the first and is listed once.
 */
function claimHeadingThreads<T>(
  threads: readonly T[],
  claims: ReadonlyArray<(thread: T) => string | undefined>,
) {
  const claimed = new Map<string, T[]>();
  const rest: T[] = [];
  for (const thread of threads) {
    let heading: string | undefined;
    for (const claim of claims) if ((heading = claim(thread)) !== undefined) break;
    if (heading === undefined) rest.push(thread);
    else {
      const list = claimed.get(heading);
      if (list) list.push(thread);
      else claimed.set(heading, [thread]);
    }
  }
  return { claimed, rest };
}

/** The row id of a project folder heading, and the key its shelves are claimed under. */
export function threadFolderHeadingKey(folderKey: string) {
  return `folder:${folderKey}`;
}

type ShelvedThread = {
  readonly environmentId: string;
  readonly id: string;
  readonly projectId: string;
  readonly group?: { readonly id: string } | null | undefined;
};

/** A heading with its own shelves. */
export interface ShelvedThreadHeading {
  /** The heading's row id, or its folder heading key. */
  readonly key: string;
  readonly collapsed: boolean;
  /** Set for a thread group, which lists its own threads. */
  readonly groupId?: string;
  /** `<environment id>:<project id>` of the projects a folder lists, or a group's members are in. */
  readonly projects: ReadonlySet<string>;
}

export interface ThreadHeadingShelfContent<T> {
  readonly shelf: HeadingShelf;
  readonly open: boolean;
  /** Loaded threads on the shelf. */
  readonly count: number;
  /** The rows to list under the label: none while closed. */
  readonly rows: readonly T[];
}

export interface ThreadHeadingContent<T> {
  readonly state: ThreadHeadingState;
  /** The shelves with something on them. */
  readonly present: readonly HeadingShelf[];
  /** Empty while collapsed. */
  readonly shelves: ReadonlyArray<ThreadHeadingShelfContent<T>>;
  /** Threads any shelf holds, so the heading's main rows leave them out. */
  readonly shelved: ReadonlySet<T>;
  /** The open thread while its shelf is closed. It lists with the main rows. */
  readonly lifted: ReadonlyArray<{ readonly thread: T; readonly shelf: HeadingShelf }>;
  /** Settled threads not loaded yet, while the Settled shelf is open. */
  readonly olderCount: number;
  /** What the load-older row would read. */
  readonly groupId: string | undefined;
  readonly projects: ReadonlySet<string>;
}

/**
 * Fills each heading's shelves, in heading order. A collapsed heading claims nothing, so its
 * snoozed and settled threads stay on the sidebar's own shelves, returned in `snoozed` and
 * `settled`.
 */
export function resolveThreadHeadingShelves<T extends ShelvedThread>(input: {
  readonly headings: readonly ShelvedThreadHeading[];
  /** The listed unsettled threads, from which each Working shelf is filled. */
  readonly active: readonly T[];
  /** Null when the Working shelf setting is off: working threads stay in the main rows. */
  readonly isWorking: ((thread: T) => boolean) | null;
  readonly snoozed: readonly T[];
  readonly settled: readonly T[];
  /** `headingShelfKey` of every open shelf. */
  readonly openShelfKeys: ReadonlySet<string>;
  /** Settled threads not loaded yet, by `<environment id>:<project id>`. */
  readonly unloadedByProject: ReadonlyMap<string, number>;
  /** The grouped ones of those, by group id and then `<environment id>:<project id>`. */
  readonly unloadedByGroup: ReadonlyMap<string, ReadonlyMap<string, number>>;
  readonly selectedThreadKey: string | null;
}) {
  const project = (thread: T) => `${thread.environmentId}:${thread.projectId}`;
  const lists = (heading: ShelvedThreadHeading, thread: T) =>
    heading.groupId === undefined
      ? heading.projects.has(project(thread))
      : thread.group?.id === heading.groupId;
  const claims = input.headings
    .filter((heading) => !heading.collapsed)
    .map((heading) => (thread: T) => (lists(heading, thread) ? heading.key : undefined));
  const working = input.isWorking === null ? [] : input.active.filter(input.isWorking);
  const pools = {
    working: { threads: working, ...claimHeadingThreads(working, claims) },
    snoozed: { threads: input.snoozed, ...claimHeadingThreads(input.snoozed, claims) },
    settled: { threads: input.settled, ...claimHeadingThreads(input.settled, claims) },
  };
  // A group's older threads go to its first open heading, so no folder counts them too.
  const groupOwners = new Map<string, string>();
  for (const heading of input.headings) {
    if (heading.collapsed || heading.groupId === undefined) continue;
    if (!groupOwners.has(heading.groupId)) groupOwners.set(heading.groupId, heading.key);
  }
  const unloadedFor = (heading: ShelvedThreadHeading) => {
    let unloaded = 0;
    if (heading.groupId !== undefined) {
      const owner = groupOwners.get(heading.groupId);
      if (owner !== undefined && owner !== heading.key) return 0;
      for (const count of input.unloadedByGroup.get(heading.groupId)?.values() ?? []) {
        unloaded += count;
      }
      return unloaded;
    }
    for (const key of heading.projects) {
      unloaded += input.unloadedByProject.get(key) ?? 0;
      for (const groupId of groupOwners.keys()) {
        unloaded -= input.unloadedByGroup.get(groupId)?.get(key) ?? 0;
      }
    }
    return Math.max(0, unloaded);
  };
  const content = new Map<string, ThreadHeadingContent<T>>(
    input.headings.map((heading) => {
      const unloaded = unloadedFor(heading);
      const members = (shelf: HeadingShelf) =>
        heading.collapsed
          ? pools[shelf].threads.filter((thread) => lists(heading, thread))
          : (pools[shelf].claimed.get(heading.key) ?? []);
      const present = HEADING_SHELVES.filter(
        (shelf) => members(shelf).length > 0 || (shelf === "settled" && unloaded > 0),
      );
      const open = new Set(
        HEADING_SHELVES.filter((shelf) =>
          input.openShelfKeys.has(headingShelfKey(heading.key, shelf)),
        ),
      );
      const shelves = heading.collapsed
        ? []
        : present.map((shelf) => {
            const threads = members(shelf);
            return {
              shelf,
              open: open.has(shelf),
              count: threads.length,
              rows: open.has(shelf) ? threads : [],
            };
          });
      const lifted = heading.collapsed
        ? []
        : present.flatMap((shelf) =>
            open.has(shelf)
              ? []
              : members(shelf)
                  .filter(
                    (thread) => `${thread.environmentId}:${thread.id}` === input.selectedThreadKey,
                  )
                  .map((thread) => ({ thread, shelf })),
          );
      const shelved = new Set(heading.collapsed ? [] : HEADING_SHELVES.flatMap(members));
      for (const { thread } of lifted) shelved.delete(thread);
      return [
        heading.key,
        {
          state: threadHeadingState(heading.collapsed, open, present),
          present,
          shelves,
          shelved,
          lifted,
          olderCount: !heading.collapsed && open.has("settled") ? unloaded : 0,
          groupId: heading.groupId,
          projects: heading.projects,
        },
      ];
    }),
  );
  return { content, snoozed: pools.snoozed.rest, settled: pools.settled.rest };
}

/** The load-older rows these headings show, for paging them. */
export function headingOlderRows<T>(
  contents: ReadonlyMap<string, ThreadHeadingContent<T>>,
): ReadonlyArray<Extract<ThreadListHeadingRow, { kind: "older" }>> {
  return [...contents].flatMap(([headingKey, { olderCount, shelves, groupId, projects }]) => {
    const settled = shelves.find((shelf) => shelf.shelf === "settled");
    return olderCount > 0 && settled !== undefined
      ? [{ kind: "older" as const, headingKey, listed: settled.count, groupId, projects }]
      : [];
  });
}

/** A row under a heading that is not a thread: a shelf's label, or its load-older row. */
export type ThreadListHeadingRow =
  | {
      readonly kind: "shelf";
      readonly headingKey: string;
      readonly shelf: HeadingShelf;
      readonly count: number;
      readonly open: boolean;
    }
  | {
      readonly kind: "older";
      readonly headingKey: string;
      /** Settled rows the heading lists now. */
      readonly listed: number;
      readonly groupId: string | undefined;
      readonly projects: ReadonlySet<string>;
    };

export interface ThreadListHeadingRowPlacement {
  /** Lists before `items[index]`. */
  readonly index: number;
  readonly row: ThreadListHeadingRow;
}

export interface HeadingBlockRow<T> {
  readonly thread: T;
  /** Set for a row listed from a shelf. */
  readonly shelf: HeadingShelf | null;
}

/**
 * A heading's thread rows, `main` first and then each shelf, with the shelf rows placed among
 * them. `startIndex` is the list index of the first thread row.
 */
export function headingBlock<T>(
  headingKey: string,
  main: ReadonlyArray<T>,
  content: ThreadHeadingContent<T> | undefined,
  startIndex: number,
) {
  const rows: HeadingBlockRow<T>[] = main.map((thread) => ({ thread, shelf: null }));
  const extraRows: ThreadListHeadingRowPlacement[] = [];
  const place = (row: ThreadListHeadingRow) =>
    extraRows.push({ index: startIndex + rows.length, row });
  // A working thread is still among the main rows; a snoozed or settled one joins them.
  for (const { thread, shelf } of content?.lifted ?? []) {
    if (!main.includes(thread)) rows.push({ thread, shelf });
  }
  for (const { shelf, open, count, rows: listed } of content?.shelves ?? []) {
    place({ kind: "shelf", headingKey, shelf, count, open });
    rows.push(...listed.map((thread) => ({ thread, shelf })));
    if (shelf === "settled" && content!.olderCount > 0) {
      const { groupId, projects } = content!;
      place({ kind: "older", headingKey, listed: count, groupId, projects });
    }
  }
  return { rows, extraRows };
}

type Listed = Grouped & {
  readonly archivedAt: string | null;
  readonly settledOverride: "settled" | "active" | null;
};

/**
 * The groups a thread can join: one per id among the unarchived `threads`, by name. A group
 * whose members have all settled is left out; reopen it to add threads again.
 */
function listedThreadGroups(threads: readonly Listed[]): ThreadGroup[] {
  // A member that joined from an older client may lack the icon.
  return [...threadGroups(threads.filter((thread) => thread.archivedAt === null)).values()]
    .filter((members) => members.some((thread) => thread.settledOverride !== "settled"))
    .map((members) => (members.find((thread) => thread.group?.icon) ?? members[0]!).group!)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * `listedThreadGroups` that returns the previous array while the groups and their names stay
 * the same, so list rows that take it re-render only when a group changes.
 */
export function createListedThreadGroupsCache() {
  let previous: ThreadGroup[] = [];
  let previousKey = "";
  return (threads: readonly Listed[]) => {
    const groups = listedThreadGroups(threads);
    const key = groups
      .map((group) => `${group.id}\u0000${group.name}\u0000${JSON.stringify(group.icon ?? null)}`)
      .join("\n");
    if (key !== previousKey) {
      previous = groups;
      previousKey = key;
    }
    return previous;
  };
}

/** A rename or ungroup covers every member, including threads a filter hides. */
export function threadGroupEditTargets<T extends Listed>(
  threads: readonly T[],
  groupId: string,
): T[] {
  return threads.filter((thread) => thread.group?.id === groupId && thread.archivedAt === null);
}

/** A typed group name the contract accepts, or null when nothing is left. */
export function threadGroupName(raw: string) {
  const name = raw
    .replace(/\p{Cc}/gu, " ")
    .trim()
    .slice(0, 80)
    .replace(/\p{Surrogate}$/u, "")
    .trim();
  return name.length > 0 ? name : null;
}

/** Groups with their names prepared for `threadGroupSearch`, so typing does not fold them again. */
export function searchableThreadGroups(groups: readonly ThreadGroup[]) {
  return groups.map((group) => {
    const lowercaseName = group.name.toLowerCase();
    const foldedName = foldSearchText(group.name);
    // Null when folding changes nothing, so most names need only one search.
    return { group, lowercaseName, foldedName: foldedName === lowercaseName ? null : foldedName };
  });
}

/** Whether a group's name contains `query`, as typed or without Latin accents, ignoring case. */
export function threadGroupSearch(query: string) {
  const lowercaseQuery = query.toLowerCase();
  const foldedQuery = foldSearchText(query);
  return ({
    lowercaseName,
    foldedName,
  }: ReturnType<typeof searchableThreadGroups>[number]): boolean =>
    foldedName === null
      ? lowercaseName.includes(foldedQuery)
      : // Folding composes か + U+3099 into が, which alone would hide it from か.
        lowercaseName.includes(lowercaseQuery) || foldedName.includes(foldedQuery);
}

export interface ThreadGroupDestination {
  readonly projectRef: ScopedProjectRef;
  readonly projectLabel: string;
  /** The machine's name, when the destinations are on more than one machine. */
  readonly environmentLabel: string | null;
}

/**
 * Where "New thread in group" can start a thread: each project and machine that holds a member
 * of the group, in member order. `projectLabel` returns null where a thread cannot start: the
 * project is gone or archived, or its machine is offline, has Thread groups off, or does not
 * let this client start threads.
 */
export function threadGroupDestinations(input: {
  readonly members: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  }>;
  readonly projectLabel: (projectRef: ScopedProjectRef) => string | null;
  readonly environmentLabel: (environmentId: EnvironmentId) => string | null;
}): ThreadGroupDestination[] {
  const seen = new Set<string>();
  const destinations: Array<Omit<ThreadGroupDestination, "environmentLabel">> = [];
  for (const { environmentId, projectId } of input.members) {
    const key = `${environmentId}:${projectId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const projectRef = { environmentId, projectId };
    const projectLabel = input.projectLabel(projectRef);
    if (projectLabel !== null) destinations.push({ projectRef, projectLabel });
  }
  const machines = new Set(destinations.map(({ projectRef }) => projectRef.environmentId));
  return destinations.map((destination) => ({
    ...destination,
    environmentLabel:
      machines.size > 1 ? input.environmentLabel(destination.projectRef.environmentId) : null,
  }));
}

/**
 * The group a new thread joins under the group's current name and icon: a member's copy with an
 * icon, else any member's copy, else `group` as the draft stored it.
 */
export function currentThreadGroup(group: ThreadGroup, threads: readonly Grouped[]): ThreadGroup {
  let copy: ThreadGroup | undefined;
  for (const thread of threads) {
    if (thread.group?.id !== group.id) continue;
    if (thread.group.icon) return thread.group;
    copy ??= thread.group;
  }
  return copy ?? group;
}

const NO_DESTINATIONS: readonly ThreadGroupDestination[] = [];

/**
 * `threadGroupDestinations` for every group, by group id. A group whose destinations stay the
 * same keeps its previous array, so a heading that takes it re-renders only when they change.
 */
export function createThreadGroupDestinationsCache() {
  let previous = new Map<string, { key: string; destinations: ThreadGroupDestination[] }>();
  return (input: {
    readonly threads: ReadonlyArray<{
      readonly group?: ThreadGroup | null | undefined;
      readonly archivedAt: string | null;
      readonly environmentId: EnvironmentId;
      readonly projectId: ProjectId;
    }>;
    readonly projectLabel: (projectRef: ScopedProjectRef) => string | null;
    readonly environmentLabel: (environmentId: EnvironmentId) => string | null;
  }) => {
    const next = new Map<string, { key: string; destinations: ThreadGroupDestination[] }>();
    const live = input.threads.filter((thread) => thread.archivedAt === null);
    for (const [groupId, members] of threadGroups(live)) {
      const destinations = threadGroupDestinations({ ...input, members });
      const key = destinations
        .map(({ projectRef, projectLabel, environmentLabel }) =>
          [projectRef.environmentId, projectRef.projectId, projectLabel, environmentLabel].join(
            "\u0000",
          ),
        )
        .join("\n");
      const prior = previous.get(groupId);
      next.set(groupId, prior?.key === key ? prior : { key, destinations });
    }
    previous = next;
    return (groupId: string) => next.get(groupId)?.destinations ?? NO_DESTINATIONS;
  };
}
