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

const { Thread, ThreadPages } = Story;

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

/** The threads each machine was asked for, in order. */
const expectAsked = (box: HostRef, ...expected: ReadonlyArray<string>) =>
  Story.do(`${box.environmentId} was asked for ${expected.join(", ")}`, (state) => {
    const asked = state
      .host(box)
      .httpRequests.filter(({ pathname }) => pathname.endsWith("/bounded"))
      .map(({ pathname }) => decodeURIComponent(pathname.split("/").at(-2) ?? ""));
    expect(asked).toEqual(expected);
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
      expectAsked(box, "waiting", "idle-new", "running", "idle-old"),
      expectSaved(box, "waiting", "idle-new", "running", "idle-old"),
      Thread.expectHost(box, { subs: { opened: 0, active: 0 } }),
    );
  });
});
