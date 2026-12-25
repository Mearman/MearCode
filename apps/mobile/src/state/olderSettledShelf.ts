import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  advanceHeadingOlder,
  headingOlderEntries,
  headingOlderScopes,
  isListedSettledThread,
  pressHeadingOlder,
  type HeadingOlderRequests,
  type OlderSettledShelfEnvironment,
  unloadedOlderSettledByGroup,
  unloadedOlderSettledByProject,
  settledShelfFrontier,
  sortOlderSettledScopes,
  unloadedOlderSettledCount,
  wantedOlderSettledPages,
  type OlderSettledScope,
} from "@t3tools/client-runtime/state/threads";
import { THREAD_LIST_SETTLED_PAGE_COUNT } from "@t3tools/client-runtime/state/thread-list";
import {
  headingShelfKey,
  type ThreadListHeadingRow,
} from "@t3tools/client-runtime/state/thread-groups";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useCallback, useEffect, useMemo, useState } from "react";

import { appAtomRegistry } from "./atom-registry";
import { olderSettledThreads, threadFamilies } from "./threads";

const NO_REQUESTS: HeadingOlderRequests = new Map();
const NO_PAGES: ReadonlyMap<EnvironmentId, number> = new Map();

/**
 * The Settled shelf for one scope when shells leave older settled threads out: which rows it may
 * list, how many threads it holds in all, and the pages read below each environment's cut, whose
 * rows merge into the thread list. `useOlderSettledShelfGrowth` reads the next pages.
 */
export function useOlderSettledShelf(input: {
  readonly scopes: ReadonlyArray<OlderSettledScope>;
  /** A collapsed shelf mounts no pages, so a reconnect reads none; expanding restores them. */
  readonly expanded: boolean;
  /** Rows the shelf shows; pages are read until it lists that many. */
  readonly visibleCount: number;
}) {
  const scopes = useMemo(() => sortOlderSettledScopes(input.scopes), [input.scopes]);
  const scopeKey = JSON.stringify(scopes);
  const [requested, setRequested] = useState({ scopeKey, pages: NO_PAGES });
  const pages = requested.scopeKey === scopeKey && input.expanded ? requested.pages : NO_PAGES;
  const shelfScopes = scopes.map((scope) => ({
    scope,
    pages: pages.get(scope.environmentId) ?? 0,
  }));
  const shelfKey = JSON.stringify(shelfScopes);
  const shelf = useAtomValue(olderSettledThreads.shelfAtom(shelfScopes));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts older settled thread pages into the shared thread registry while the shelf shows them
  useEffect(() => {
    const releases = (JSON.parse(shelfKey) as typeof shelfScopes).flatMap(({ scope, pages }) =>
      pages === 0
        ? []
        : [
            threadFamilies.mountRows(
              appAtomRegistry,
              scope.environmentId,
              olderSettledThreads.rowsKey(scope, pages),
              olderSettledThreads.pageRowsAtom(scope, pages),
            ),
          ],
    );
    return () => {
      for (const release of releases) release();
    };
  }, [shelfKey]);

  const olderOf = (environmentId: EnvironmentId) => shelf.get(environmentId)?.older ?? null;
  const pagesOf = (environmentId: EnvironmentId) => shelf.get(environmentId)?.pages;
  const frontier = settledShelfFrontier([...shelf.values()]);
  const loaded = shelfScopes.filter(({ pages }) => pages > 0);
  return {
    environments: shelf,
    visibleCount: input.expanded ? input.visibleCount : 0,
    pages,
    grow: (next: ReadonlyMap<EnvironmentId, number>) => setRequested({ scopeKey, pages: next }),
    isListed: (thread: EnvironmentThreadShell) => isListedSettledThread(thread.source, frontier),
    /** Older settled threads in scope that are not local; add it to the local Settled rows. */
    unloadedCount: (threads: ReadonlyArray<EnvironmentThreadShell>) =>
      unloadedOlderSettledCount({ olderSettled: olderOf, scopes, threads }),
    /** The same, split by `<environment id>:<project id>`. */
    unloadedByProject: (threads: ReadonlyArray<EnvironmentThreadShell>) =>
      unloadedOlderSettledByProject({ olderSettled: olderOf, scopes, threads }),
    /** The grouped ones of those, by group and then project. */
    unloadedByGroup: (threads: ReadonlyArray<EnvironmentThreadShell>) =>
      unloadedOlderSettledByGroup({ olderSettled: olderOf, scopes, threads }),
    loading: loaded.some(({ scope }) => pagesOf(scope.environmentId)?.status === "pending"),
    failed: loaded.some(({ scope }) => pagesOf(scope.environmentId)?.status === "failed"),
    retry: () => {
      for (const { scope, pages } of loaded) {
        olderSettledThreads.retryPages(appAtomRegistry, scope, pages);
      }
    },
  };
}

/**
 * `failed` is `useOlderSettledShelfGrowth`'s result: a failed page that leaves the shelf short was
 * already counted when it was first asked for, so retrying it shows no more.
 */
export function showMoreOlderSettled(
  shelf: { readonly retry: () => void },
  failed: boolean,
  showMore: () => void,
) {
  shelf.retry();
  if (!failed) showMore();
}

/**
 * Each heading pages its own older settled threads, so a press always brings some of them in. Pages
 * stay mounted while the heading's Settled shelf is open.
 */
export function useHeadingOlderSettled(input: {
  readonly scopes: ReadonlyArray<OlderSettledScope>;
  readonly openShelfKeys: ReadonlySet<string>;
}) {
  const scopeKey = JSON.stringify(sortOlderSettledScopes(input.scopes));
  const [state, setState] = useState<{
    readonly scopeKey: string;
    readonly requests: HeadingOlderRequests;
  }>({ scopeKey, requests: NO_REQUESTS });
  const requests = state.scopeKey === scopeKey ? state.requests : NO_REQUESTS;
  const entriesKey = JSON.stringify(
    headingOlderEntries(requests, (headingKey) =>
      input.openShelfKeys.has(headingShelfKey(headingKey, "settled")),
    ),
  );
  // Rows rebuild when these change identity, so they follow the entries and their pages alone.
  const entries = useMemo(
    () => JSON.parse(entriesKey) as ReturnType<typeof headingOlderEntries>,
    [entriesKey],
  );
  const shelvesAtom = useMemo(() => olderSettledThreads.scopedShelvesAtom(entries), [entries]);
  const shelves = useAtomValue(shelvesAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts each heading's older settled pages into the thread family registry while shown
  useEffect(() => {
    const releases = entries.flatMap(({ scope, pages }) =>
      pages === 0
        ? []
        : [
            threadFamilies.mountRows(
              appAtomRegistry,
              scope.environmentId,
              olderSettledThreads.rowsKey(scope, pages),
              olderSettledThreads.pageRowsAtom(scope, pages),
            ),
          ],
    );
    return () => {
      for (const release of releases) release();
    };
  }, [entries]);

  const { states, environments } = useMemo(() => {
    const states = new Map<string, "loading" | "failed">();
    const environments = new Map<string, Map<EnvironmentId, OlderSettledShelfEnvironment>>();
    entries.forEach(({ headingKey, scope, pages }, index) => {
      const shelf = shelves[index]!;
      let own = environments.get(headingKey);
      if (!own) environments.set(headingKey, (own = new Map()));
      own.set(scope.environmentId, shelf);
      if (pages === 0) return;
      if (shelf.pages.status === "pending") states.set(headingKey, "loading");
      else if (shelf.pages.status === "failed" && !states.has(headingKey)) {
        states.set(headingKey, "failed");
      }
    });
    return { states, environments };
  }, [entries, shelves]);
  const update = useCallback(
    (next: HeadingOlderRequests) => setState({ scopeKey, requests: next }),
    [scopeKey],
  );
  const press = useCallback(
    (headingKey: string) => {
      for (const { headingKey: key, scope, pages } of entries) {
        if (key === headingKey && pages > 0) {
          olderSettledThreads.retryPages(appAtomRegistry, scope, pages);
        }
      }
      setState((current) => ({
        scopeKey,
        requests: pressHeadingOlder(
          current.scopeKey === scopeKey ? current.requests : NO_REQUESTS,
          headingKey,
        ),
      }));
    },
    [entries, scopeKey],
  );
  return useMemo(
    () => ({ states, requests, environments, update, press }),
    [states, requests, environments, update, press],
  );
}

/** Reads each pressed heading's pages until it lists what it asked for or runs out. */
export function useHeadingOlderSettledGrowth(
  headings: ReturnType<typeof useHeadingOlderSettled>,
  rows: ReadonlyArray<Extract<ThreadListHeadingRow, { kind: "older" }>>,
  unloadedByGroup: ReadonlyMap<string, ReadonlyMap<string, number>>,
  scopes: ReadonlyArray<OlderSettledScope>,
) {
  const next = advanceHeadingOlder({
    requests: headings.requests,
    rows: new Map(
      rows.map((row) => [
        row.headingKey,
        {
          listed: row.listed,
          scopes: headingOlderScopes({ heading: row, scopes, unloadedByGroup }),
        },
      ]),
    ),
    environments: (headingKey) => headings.environments.get(headingKey) ?? new Map(),
    pageSize: THREAD_LIST_SETTLED_PAGE_COUNT,
  });
  const { requests, update } = headings;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- requests more older settled pages when a pressed heading lists fewer rows than it asked for
  useEffect(() => {
    if (next !== requests) update(next);
  }, [next, requests, update]);
}

/**
 * Reads the next pages while the shelf lists fewer rows than it shows. Returns whether a failed page
 * leaves it short, so only Retry can show more; other environments' loaded rows still reveal.
 */
export function useOlderSettledShelfGrowth(
  shelf: ReturnType<typeof useOlderSettledShelf>,
  listedSettledThreads: ReadonlyArray<EnvironmentThreadShell>,
): boolean {
  const wanted = wantedOlderSettledPages({
    requested: shelf.pages,
    environments: shelf.environments,
    listedCount: listedSettledThreads.length,
    visibleCount: shelf.visibleCount,
  });
  const { grow, pages } = shelf;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- requests more shelf pages when the loaded rows list fewer threads than the shelf shows
  useEffect(() => {
    if (wanted !== pages) grow(wanted);
  }, [wanted, pages, grow]);
  return shelf.failed && listedSettledThreads.length < shelf.visibleCount;
}

/**
 * Threads of these projects that this client does not hold (older settled threads), for counts
 * shown outside the shelf, such as a removal confirm.
 */
export function readUnloadedThreadCount(
  members: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly id: ProjectId }>,
  threads: ReadonlyArray<EnvironmentThreadShell>,
): number {
  return unloadedOlderSettledCount({
    olderSettled: (environmentId) =>
      appAtomRegistry.get(olderSettledThreads.olderSettledAtom(environmentId)),
    scopes: [...new Set(members.map((member) => member.environmentId))].map((environmentId) => ({
      environmentId,
      projectIds: members.flatMap((member) =>
        member.environmentId === environmentId ? [member.id] : [],
      ),
    })),
    threads: threads.filter((thread) =>
      members.some(
        (member) => member.environmentId === thread.environmentId && member.id === thread.projectId,
      ),
    ),
  });
}
