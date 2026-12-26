import * as NodeDiagnosticsChannel from "node:diagnostics_channel";
import * as NodePerfHooks from "node:perf_hooks";

import { PROCESS_START_TRACE } from "@t3tools/shared/processStartTrace";
import * as Effect from "effect/Effect";

export interface BlockingSpan {
  readonly kind: "processStart" | "garbageCollection";
  /** `performance.now()` milliseconds. */
  readonly start: number;
  readonly end: number;
}

/**
 * What held the loop in one gap: a measured kind covering at least half the lag, else
 * `waitingOrNotScheduled` (CPU time under half: a blocking call, or no processor), else
 * `otherCpuWork`.
 */
export interface Attribution {
  readonly cause: BlockingSpan["kind"] | "waitingOrNotScheduled" | "otherCpuWork";
  /** Absent, with the time, on a Node version that does not report where a start ends. */
  readonly processStarts?: number;
  readonly processStartMs?: number;
  readonly collections: number;
  readonly collectionMs: number;
}

export const attribute = (
  spans: ReadonlyArray<BlockingSpan>,
  gap: { readonly lagMs: number; readonly from: number; readonly to: number },
  cpuMs: number,
  measuresStarts = true,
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
        ? "waitingOrNotScheduled"
        : "otherCpuWork";
  return {
    cause,
    ...(measuresStarts
      ? { processStarts: starts.count, processStartMs: Math.round(starts.ms) }
      : {}),
    collections: collections.count,
    collectionMs: Math.round(collections.ms),
  };
};

/** Whether this Node publishes `child_process.spawn` tracing: 24.15, 25.8 and later. */
export const reportsProcessStarts = (nodeVersion: string) => {
  const [major = 0, minor = 0] = nodeVersion.split(".").map(Number);
  return major >= 26 || (major === 25 && minor >= 8) || (major === 24 && minor >= 15);
};

/**
 * Records, on this thread until the scope closes, each `child_process.spawn` (which `exec`,
 * `execFile` and `fork` use), each start run through `traceProcessStart`, and each collection.
 * Other `spawnSync` and `execFileSync` calls are not seen. `take` returns those since the last.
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
  // A synchronous start publishes "error" before "end"; the second one finds nothing open.
  const channels = ["child_process.spawn", PROCESS_START_TRACE].flatMap((trace) => [
    [`tracing:${trace}:start`, started] as const,
    [`tracing:${trace}:end`, finished] as const,
    [`tracing:${trace}:error`, finished] as const,
  ]);
  const observer = yield* Effect.acquireRelease(
    Effect.sync(() => {
      for (const [name, listener] of channels) NodeDiagnosticsChannel.subscribe(name, listener);
      const next = new NodePerfHooks.PerformanceObserver((list) => collected(list.getEntries()));
      next.observe({ entryTypes: ["gc"] });
      return next;
    }),
    (next) =>
      Effect.sync(() => {
        for (const [name, listener] of channels) NodeDiagnosticsChannel.unsubscribe(name, listener);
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
