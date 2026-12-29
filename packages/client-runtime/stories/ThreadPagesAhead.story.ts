import { RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { presentThreadShell, type EnvironmentThreadShell } from "../src/state/models.ts";
import { v2ThreadShell } from "../src/state/orchestrationV2TestFixtures.ts";
import type { HostRef } from "../testkit/story/Runner.ts";
import * as Story from "../testkit/story/Story.ts";

const { Connection, Host, Thread, ThreadPages } = Story;

const pagedServer = {
  serverConfig: { threadResumeCompletionMarker: true, threadSnapshotPagination: true },
} as const;

type Kind = "waiting" | "running" | "finished";

const at = (minute: number) =>
  DateTime.makeUnsafe(`2026-06-20T01:${String(minute).padStart(2, "0")}:00.000Z`);

/** A listed row whose newest message is from `minute`. */
const row = (
  box: HostRef,
  id: string,
  kind: Kind,
  minute: number,
  change: Partial<OrchestrationV2ThreadShell> = {},
): EnvironmentThreadShell => {
  const runId = RunId.make(`run-${id}`);
  const finished = kind === "finished";
  return presentThreadShell(box.environmentId, {
    ...v2ThreadShell,
    id: ThreadId.make(id),
    lineage: { ...v2ThreadShell.lineage, rootThreadId: ThreadId.make(id) },
    status: finished ? "completed" : "running",
    latestRunId: runId,
    activeRunId: finished ? null : runId,
    activityRunStatus: finished ? null : "running",
    latestRunCompletedAt: finished ? at(minute) : null,
    latestUserMessageAt: at(minute),
    itemCount: 1,
    visibleItemCount: 1,
    // Read since it finished, so only the message's time orders it.
    lastVisitedAt: at(59),
    pendingRuntimeRequest:
      kind === "waiting"
        ? {
            id: RuntimeRequestId.make(`request-${id}`),
            kind: "command" as const,
            createdAt: at(minute),
          }
        : null,
    ...change,
  });
};

const page = (threadId: ThreadId): OrchestrationV2ThreadProjection => {
  const projection = Thread.projection({ threadId, activeRunId: `run-${threadId}` });
  return threadId.startsWith("running") || threadId.startsWith("waiting")
    ? projection
    : {
        ...projection,
        runs: projection.runs.map((run) => ({
          ...run,
          status: "completed" as const,
          completedAt: at(0),
        })),
      };
};

const open = (box: HostRef) =>
  Thread.open(box, {
    bounded: (url) => {
      const threadId = ThreadId.make(decodeURIComponent(url.pathname.split("/").at(-2) ?? ""));
      return Thread.boundedSnapshot(7, page(threadId), 1);
    },
  });

const expectSaved = (box: HostRef, ...expected: ReadonlyArray<string>) =>
  Story.do(`${box.environmentId} has copies of ${expected.join(", ")}`, (state) => {
    const saved = [...state.storage.threadCache.keys()]
      .filter((key) => key.startsWith(`${box.environmentId}::`))
      .map((key) => key.slice(`${box.environmentId}::`.length));
    expect(saved.toSorted()).toEqual(expected.toSorted());
  });

describe("Spec: threads saved ahead of opening", () => {
  it.effect("a cold start saves the waiting, idle and running threads without subscribing", () => {
    const box = Thread.box("env-cold-start", pagedServer);
    return Story.make({ name: "cold-start", hosts: [box] })(
      open(box),
      ThreadPages.start([
        row(box, "idle-old", "finished", 1),
        row(box, "running", "running", 3),
        row(box, "idle-new", "finished", 4),
        row(box, "waiting", "waiting", 2),
      ]),
      ThreadPages.awaitSaved([box, "waiting", "idle-new", "running", "idle-old"]),
      expectSaved(box, "waiting", "idle-new", "running", "idle-old"),
      Thread.expectHost(box, { boundedRequests: 4, subs: { opened: 0, active: 0 } }),

      // The copy of a thread at work is a point in time, and opening it goes on from there.
      Thread.mount(box, ThreadId.make("running")),
      Thread.acceptSub(box, { match: { afterSequence: 7 } }),
      Thread.expectHost(box, { boundedRequests: 4 }),
    );
  });

  it.effect("a page may take longer over a slow link than someone would wait for it", () => {
    const box = Thread.box("env-slow-link", pagedServer);
    return Story.make({ name: "slow-link", hosts: [box] })(
      open(box),
      Connection.setEndpoint(box, { httpDelay: "60 seconds" }),
      ThreadPages.start([row(box, "slow", "finished", 1)]),
      Story.settle(),
      Story.advance("60 seconds"),
      ThreadPages.awaitSaved([box, "slow"]),
      Thread.expectHost(box, { boundedRequests: 1 }),
    );
  });

  it.effect("stops waiting for the open thread when the connection it waits on is lost", () => {
    const box = Thread.box("env-lost-turn", pagedServer);
    return Story.make({ name: "lost-turn", hosts: [box] })(
      Thread.open(box, {
        bounded: () => Thread.boundedSnapshot(7, page(ThreadId.make("later")), 1),
        gateStorageLoad: { threadId: Thread.THREAD_ID, gate: "saved-copy" },
      }),
      // Its saved copy is still loading, so it holds back everything that comes after it.
      Thread.mount(box, Thread.THREAD_ID),
      Thread.awaitGate(box, "saved-copy"),
      ThreadPages.start([row(box, "later", "finished", 1)]),
      Story.settle(),
      Thread.expectHost(box, { boundedRequests: 0 }),
      Host.dropSockets(box),
      ThreadPages.awaitUnavailable(box, "later"),
      Thread.expectHost(box, { boundedRequests: 0 }),
      Thread.releaseGate(box, "saved-copy"),
    );
  });

  it.effect("each machine is asked for no more than its link's budget allows", () => {
    const boxes = [
      Thread.box("env-budget-a", pagedServer),
      Thread.box("env-budget-b", pagedServer),
    ] as const;
    const [a, b] = boxes;
    return Story.make({ name: "link-budget", hosts: boxes })(
      ...boxes.map(open),
      ThreadPages.start(
        [row(a, "a1", "finished", 1), row(a, "a2", "finished", 2), row(b, "b1", "finished", 3)],
        // Any page is more than one byte, so the first one uses the window up.
        {
          limits: {
            linkBytes: 1,
            linkWindowMs: 60 * 60_000,
            pageBytes: 0,
            failedBytes: 0,
            storedBytes: 1e9,
          },
        },
      ),
      ThreadPages.awaitSaved([a, "a2"], [b, "b1"]),
      Story.settle(),
      Story.advance("59 minutes"),
      Thread.expectHost(a, { boundedRequests: 1 }),
      Story.advance("1 minute"),
      ThreadPages.awaitSaved([a, "a1"]),
      Thread.expectHost(a, { boundedRequests: 2 }),
    );
  });
});
