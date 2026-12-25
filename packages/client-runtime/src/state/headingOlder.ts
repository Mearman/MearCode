import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import {
  type OlderSettledScope,
  type OlderSettledShelfEnvironment,
  wantedOlderSettledPages,
} from "./olderSettledThreads.ts";

/** One heading's paging of its own older settled threads. */
export interface HeadingOlderRequest {
  /** Presses of the heading's load-older row, and how many have set a target. */
  readonly presses: number;
  readonly handled: number;
  /** Settled rows the heading should list; pages are read until it does or they run out. */
  readonly target: number;
  /** Kept from the row, which goes away once everything has loaded while the pages stay. */
  readonly scopes: ReadonlyArray<OlderSettledScope>;
  readonly pages: ReadonlyMap<EnvironmentId, number>;
}

export type HeadingOlderRequests = ReadonlyMap<string, HeadingOlderRequest>;

/** A load-older row on screen: what it would read, and what its heading lists now. */
export interface HeadingOlderRow {
  readonly listed: number;
  readonly scopes: ReadonlyArray<OlderSettledScope>;
}

const EMPTY_REQUEST: HeadingOlderRequest = {
  presses: 0,
  handled: 0,
  target: 0,
  scopes: [],
  pages: new Map(),
};

/** A press only counts, so a row holding an earlier handler still asks for more. */
export function pressHeadingOlder(
  requests: HeadingOlderRequests,
  headingKey: string,
): HeadingOlderRequests {
  const request = requests.get(headingKey) ?? EMPTY_REQUEST;
  return new Map(requests).set(headingKey, { ...request, presses: request.presses + 1 });
}

/** The pages to read for the headings whose Settled shelf is open, in one flat list. */
export function headingOlderEntries(
  requests: HeadingOlderRequests,
  isOpen: (headingKey: string) => boolean,
): ReadonlyArray<{
  readonly headingKey: string;
  readonly scope: OlderSettledScope;
  readonly pages: number;
}> {
  return [...requests].flatMap(([headingKey, request]) =>
    isOpen(headingKey)
      ? request.scopes.map((scope) => ({
          headingKey,
          scope,
          pages: request.pages.get(scope.environmentId) ?? 0,
        }))
      : [],
  );
}

/**
 * Turns presses into targets and asks for the next pages while a heading lists fewer rows than its
 * target, so one press brings rows in even when the first page holds only rows already loaded.
 * Returns `requests` itself when nothing changes.
 */
export function advanceHeadingOlder(input: {
  readonly requests: HeadingOlderRequests;
  readonly rows: ReadonlyMap<string, HeadingOlderRow>;
  readonly environments: (
    headingKey: string,
  ) => ReadonlyMap<EnvironmentId, OlderSettledShelfEnvironment>;
  readonly pageSize: number;
}): HeadingOlderRequests {
  let next: Map<string, HeadingOlderRequest> | null = null;
  for (const [headingKey, request] of input.requests) {
    const row = input.rows.get(headingKey);
    if (row === undefined) continue;
    const pressed = request.presses > request.handled;
    const target = pressed ? row.listed + input.pageSize : request.target;
    const rescoped = JSON.stringify(row.scopes) !== JSON.stringify(request.scopes);
    // New scopes have nothing read yet, so they are read from the next advance on.
    const pages = rescoped
      ? new Map<EnvironmentId, number>()
      : wantedOlderSettledPages({
          requested: request.pages,
          environments: input.environments(headingKey),
          listedCount: row.listed,
          visibleCount: target,
        });
    if (!pressed && !rescoped && pages === request.pages) continue;
    next ??= new Map(input.requests);
    next.set(headingKey, {
      presses: request.presses,
      handled: request.presses,
      target,
      scopes: rescoped ? row.scopes : request.scopes,
      pages,
    });
  }
  return next ?? input.requests;
}
