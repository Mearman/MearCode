import {
  CheckpointId,
  CheckpointScopeId,
  MessageId,
  NodeId,
  RunId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProviderFailure,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  contextFailureChoices,
  presentContextFailure,
  selectContextFailure,
} from "./contextFailure.ts";
import { v2Projection } from "./orchestrationV2TestFixtures.ts";

const now = DateTime.makeUnsafe("2026-07-28T10:00:00.000Z");
type Item = OrchestrationV2ThreadProjection["turnItems"][number];
const base = (ordinal: number) => ({
  id: TurnItemId.make(`item-${ordinal}`),
  threadId: v2Projection.thread.id,
  runId: RunId.make("run"),
  nodeId: NodeId.make("root"),
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal,
  title: null,
  startedAt: now,
  completedAt: now,
  updatedAt: now,
});
const error = (kind?: string): Item => ({
  ...base(9),
  type: "error",
  status: "failed",
  failure: {
    class: "provider_error",
    message: "Prompt is too long",
    code: null,
    retryable: null,
    ...(kind === undefined ? {} : { kind }),
  } satisfies OrchestrationV2ProviderFailure,
});
const compaction = (status: "completed" | "failed"): Item => ({
  ...base(2),
  type: "compaction",
  driver: ProviderDriverKind.make("codex"),
  status,
});
const checkpoint: Item = {
  ...base(99),
  type: "checkpoint",
  status: "completed",
  checkpointId: CheckpointId.make("checkpoint"),
  scopeId: CheckpointScopeId.make("scope"),
  files: [],
};
const later: Item = {
  ...base(3),
  type: "reasoning",
  status: "completed",
  text: "Going on.",
  streaming: false,
};
const select = (status: "completed" | "failed" | "running", turnItems: ReadonlyArray<Item>) =>
  selectContextFailure({
    ...v2Projection,
    turnItems,
    runs: [
      {
        id: RunId.make("run"),
        threadId: v2Projection.thread.id,
        ordinal: 1,
        providerInstanceId: v2Projection.thread.providerInstanceId,
        modelSelection: v2Projection.thread.modelSelection,
        providerThreadId: null,
        userMessageId: MessageId.make("message"),
        rootNodeId: NodeId.make("root"),
        activeAttemptId: null,
        status,
        requestedAt: now,
        startedAt: now,
        completedAt: status === "running" ? null : now,
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
  });

describe("context failure", () => {
  it("gives a context that is too large and a failed compaction their own notice", () => {
    const large = select("failed", [error("context_too_large")]);
    expect(large && presentContextFailure(large, { canCompact: true }).title).toBe(
      "The conversation is too large for the model",
    );
    const failed = select("failed", [error("compaction_failed")]);
    expect(failed && presentContextFailure(failed, { canCompact: true }).title).toBe(
      "The conversation could not be compacted",
    );
  });

  it("reads a failed compaction that no error names, unless the turn went on after it", () => {
    expect(select("completed", [compaction("failed")])?.kind).toBe("compaction_failed");
    expect(select("completed", [compaction("failed"), checkpoint])?.kind).toBe("compaction_failed");
    expect(select("completed", [compaction("failed"), later, checkpoint])).toBeNull();
    expect(select("completed", [compaction("completed")])).toBeNull();
    expect(select("running", [compaction("failed")])).toBeNull();
  });

  it("shows an unnamed failure, or one named by a newer server, as before", () => {
    expect(select("failed", [error()])).toBeNull();
    expect(select("failed", [error("something_new")])).toBeNull();
  });

  it("offers only the actions that can work", () => {
    const failure = select("failed", [error("context_too_large")]);
    const input = {
      failure,
      slashCommands: [{ name: "compact" }],
      freshContext: true,
      canOperate: true,
    };
    expect(contextFailureChoices(input)).toEqual({
      canCompact: true,
      canStartFresh: true,
      canStartThread: true,
    });
    expect(contextFailureChoices({ ...input, slashCommands: [], freshContext: false })).toEqual({
      canCompact: false,
      canStartFresh: false,
      canStartThread: true,
    });
    expect(failure && presentContextFailure(failure, { canCompact: false }).description).toBe(
      "Go on without the earlier messages. Sending again fails the same way.",
    );
    expect(contextFailureChoices({ ...input, canOperate: false })).toEqual({
      canCompact: false,
      canStartFresh: false,
      canStartThread: false,
    });
  });
});
