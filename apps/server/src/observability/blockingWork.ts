// oxlint-disable effecttsgo/node-builtin-import -- Node alone reports its own process starts and collections.
import * as NodeDiagnostics from "node:diagnostics_channel";
import * as NodePerfHooks from "node:perf_hooks";

import * as Effect from "effect/Effect";

export interface BlockingSpan {
  readonly kind: "processStart" | "garbageCollection";
  /** `performance.now()` milliseconds. */
  readonly start: number;
  readonly end: number;
}

/**
 * What held the loop in one gap. `cause` is a measured kind when it covers at least half of the
 * lag. Otherwise it is `notScheduled` when this process used under half of the lag in CPU time,
 * and `unmeasured` for any other work.
 */
export interface Attribution {
  readonly cause: BlockingSpan["kind"] | "notScheduled" | "unmeasured";
  readonly processStarts: number;
  readonly processStartMs: number;
  readonly collections: number;
  readonly collectionMs: number;
}

export const attribute = (
  spans: ReadonlyArray<BlockingSpan>,
  gap: { readonly lagMs: number; readonly from: number; readonly to: number },
  cpuMs: number,
): Attribution => {
  const totals = (kind: BlockingSpan["kind"]) => {
    const overlaps = spans
      .filter((span) => span.kind === kind)
      .map((span) => Math.min(span.end, gap.to) - Math.max(span.start, gap.from))
      .filter((overlap) => overlap > 0);
    return { count: overlaps.length, ms: overlaps.reduce((sum, overlap) => sum + overlap, 0) };
  };
  const starts = totals("processStart");
  const collections = totals("garbageCollection");
  const half = gap.lagMs / 2;
  const cause =
    Math.max(starts.ms, collections.ms) >= half
      ? starts.ms >= collections.ms
        ? "processStart"
        : "garbageCollection"
      : cpuMs < half
        ? "notScheduled"
        : "unmeasured";
  return {
    cause,
    processStarts: starts.count,
    processStartMs: Math.round(starts.ms),
    collections: collections.count,
    collectionMs: Math.round(collections.ms),
  };
};

/**
 * Records the synchronous part of every `child_process` start on this thread, and every garbage
 * collection, until the scope closes. `take` returns what was recorded since the last take.
 */
export const makeRecorder = Effect.gen(function* () {
  let spans: BlockingSpan[] = [];
  let startingAt: number | undefined;
  const started = () => {
    startingAt = NodePerfHooks.performance.now();
  };
  const finished = () => {
    if (startingAt === undefined) return;
    spans.push({ kind: "processStart", start: startingAt, end: NodePerfHooks.performance.now() });
    startingAt = undefined;
  };
  const collected = (entries: ReadonlyArray<NodePerfHooks.PerformanceEntry>) => {
    for (const { startTime, duration } of entries) {
      spans.push({ kind: "garbageCollection", start: startTime, end: startTime + duration });
    }
  };
  const channels = [
    ["tracing:child_process.spawn:start", started],
    ["tracing:child_process.spawn:end", finished],
    ["tracing:child_process.spawn:error", finished],
  ] as const;
  const observer = yield* Effect.acquireRelease(
    Effect.sync(() => {
      for (const [name, listener] of channels) NodeDiagnostics.subscribe(name, listener);
      const next = new NodePerfHooks.PerformanceObserver((list) => collected(list.getEntries()));
      next.observe({ entryTypes: ["gc"] });
      return next;
    }),
    (next) =>
      Effect.sync(() => {
        for (const [name, listener] of channels) NodeDiagnostics.unsubscribe(name, listener);
        next.disconnect();
      }),
  );
  return {
    take: (): ReadonlyArray<BlockingSpan> => {
      collected(observer.takeRecords());
      const taken = spans;
      spans = [];
      return taken;
    },
  };
});
