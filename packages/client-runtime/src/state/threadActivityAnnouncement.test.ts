import {
  MessageId,
  type OrchestrationV2Run,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { DateTime } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  announcedRun,
  nextThreadAnnouncement,
  offeredPromptSuggestion,
  type ThreadActivitySnapshot,
  type ThreadAnnouncementMemory,
} from "./threadActivityAnnouncement.ts";

const firstRun = RunId.make("run-1");
const secondRun = RunId.make("run-2");

const idle = (
  runId: RunId | null,
  runStatus: ThreadActivitySnapshot["runStatus"],
): ThreadActivitySnapshot => ({ status: "idle", requestId: null, runId, runStatus });
const busy = (
  status: Exclude<ThreadActivitySnapshot["status"], "idle"> = "working",
  runId: RunId | null = secondRun,
  runStatus: ThreadActivitySnapshot["runStatus"] = "running",
  requestId: string | null = status === "working" ? null : "request-1",
): ThreadActivitySnapshot => ({ status, requestId, runId, runStatus });

function speak(snapshots: ReadonlyArray<ThreadActivitySnapshot>) {
  let memory: ThreadAnnouncementMemory | null = null;
  const spoken: string[] = [];
  for (const snapshot of snapshots) {
    const result = nextThreadAnnouncement(memory, snapshot);
    memory = result.memory;
    if (result.announcement !== null) spoken.push(result.announcement);
  }
  return spoken;
}

describe("nextThreadAnnouncement", () => {
  it("follows a turn from start to finish", () => {
    expect(
      speak([idle(firstRun, "completed"), busy(), busy(), idle(secondRun, "completed")]),
    ).toEqual(["Working", "Done"]);
  });

  it("stays silent when a thread opens mid-turn or after one", () => {
    expect(speak([idle(firstRun, "completed"), idle(firstRun, "completed")])).toEqual([]);
    expect(speak([busy(), busy()])).toEqual([]);
  });

  it("keeps following T3's run when a transcript run becomes the thread's latest", () => {
    const now = DateTime.makeUnsafe("2026-06-20T00:00:00.000Z");
    const t3Run: OrchestrationV2Run = {
      id: firstRun,
      threadId: ThreadId.make("thread-1"),
      ordinal: 1,
      providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "opus" },
      providerThreadId: null,
      userMessageId: MessageId.make("message-1"),
      rootNodeId: null,
      activeAttemptId: null,
      status: "completed",
      requestedAt: now,
      startedAt: now,
      completedAt: now,
      checkpointId: null,
      contextHandoffId: null,
    };
    const transcriptRun: OrchestrationV2Run = {
      ...t3Run,
      id: secondRun,
      ordinal: 2,
      userMessageId: MessageId.make("message-2"),
      status: "failed",
      nativeOrigin: { kind: "claude_transcript", nativeSessionId: "s-1", promptUuid: "p-1" },
    };
    const announced = announcedRun({ runId: secondRun, status: "failed", startedAt: null }, [
      t3Run,
      transcriptRun,
    ]);
    expect(announced).toEqual({ runId: firstRun, status: "completed" });
    // A send that becomes unknown work, then the transcript run lands: nothing claims it.
    expect(
      speak([
        idle(firstRun, "completed"),
        busy("working", null, null),
        idle(announced?.runId ?? null, announced?.status ?? null),
      ]),
    ).toEqual(["Working"]);
  });

  it("announces each request once without repeating that work resumed", () => {
    expect(
      speak([
        busy(),
        busy("approval"),
        busy("approval"),
        busy(),
        busy("input"),
        idle(secondRun, "completed"),
      ]),
    ).toEqual(["Needs approval", "Needs your input", "Done"]);
  });
});

describe("offeredPromptSuggestion", () => {
  const ranRun = (
    id: RunId,
    ordinal: number,
    status: OrchestrationV2Run["status"],
  ): OrchestrationV2Run =>
    ({
      id,
      ordinal,
      status,
      startedAt: DateTime.makeUnsafe(ordinal * 1000),
      completedAt: DateTime.makeUnsafe(ordinal * 1000 + 500),
    }) as unknown as OrchestrationV2Run;
  const latest = (run: OrchestrationV2Run) => ({
    runId: run.id,
    status: run.status,
    startedAt: "2026-01-01T00:00:00.000Z",
  });
  const suggestion = { runId: firstRun, text: "Run the tests" };

  it("offers the earlier run's suggestion again once Edit from here rolls back the stopped run after it", () => {
    const runs = [ranRun(firstRun, 1, "completed"), ranRun(secondRun, 2, "rolled_back")];
    expect(offeredPromptSuggestion(suggestion, latest(runs[1]!), runs)).toBe(suggestion);
  });

  it("still offers it when a queued message is removed after Edit from here", () => {
    const removedRun = {
      ...ranRun(RunId.make("run-3"), 3, "cancelled"),
      startedAt: null,
    } as OrchestrationV2Run;
    const runs = [
      ranRun(firstRun, 1, "completed"),
      ranRun(secondRun, 2, "rolled_back"),
      removedRun,
    ];
    expect(
      offeredPromptSuggestion(suggestion, { ...latest(removedRun), startedAt: null }, runs),
    ).toBe(suggestion);
  });

  it("keeps hiding the suggestion when its own run was rolled back", () => {
    const runs = [ranRun(firstRun, 1, "rolled_back"), ranRun(secondRun, 2, "rolled_back")];
    expect(offeredPromptSuggestion(suggestion, latest(runs[1]!), runs)).toBeNull();
  });
});
