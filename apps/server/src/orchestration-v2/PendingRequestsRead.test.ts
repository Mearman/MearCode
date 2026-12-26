import { NodeId, RuntimeRequestId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { PENDING_REQUEST_TEXT_LIMIT, readPendingRequests } from "./PendingRequestsRead.ts";

const threadId = ThreadId.make("thread-waiting");
const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
const nativeRef = { driver: "codex", nativeId: "native-1", strength: "strong" } as never;
const long = "x".repeat(PENDING_REQUEST_TEXT_LIMIT + 1);

const request = (id: string): OrchestrationV2RuntimeRequest => ({
  id: RuntimeRequestId.make(id),
  nodeId: NodeId.make(`node-${id}`),
  providerTurnId: null,
  nativeRequestRef: nativeRef,
  kind: "command",
  status: "pending",
  responseCapability: { type: "message" },
  createdAt: now,
  resolvedAt: null,
});

const base = (id: string) => ({
  id: TurnItemId.make(`item-${id}`),
  threadId,
  runId: null,
  nodeId: NodeId.make(`node-${id}`),
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: nativeRef,
  parentItemId: null,
  ordinal: 1,
  status: "waiting" as const,
  title: null,
  startedAt: now,
  completedAt: null,
  updatedAt: now,
});

const approval = (id: string, prompt: string): OrchestrationV2TurnItem => ({
  ...base(id),
  type: "approval_request",
  requestId: RuntimeRequestId.make(id),
  requestKind: "command",
  prompt,
});

const secret: OrchestrationV2TurnItem = {
  ...base("secret"),
  type: "secret_request",
  label: "Token",
  reason: "To publish",
  secretStatus: "pending",
};

const threads = {
  getPendingRequestRecords: () =>
    Effect.succeed({
      snapshotSequence: 7,
      runtimeRequests: [request("short"), request("long")],
      turnItems: [approval("short", "ls"), approval("long", long), secret],
    }),
};

describe("readPendingRequests", () => {
  it.effect("returns every request by id, cutting long text and saying so", () =>
    Effect.gen(function* () {
      const read = yield* readPendingRequests(threads, { threadId });

      expect(read.snapshotSequence).toBe(7);
      expect(read.runtimeRequests.map((entry) => entry.id)).toEqual(["short", "long"]);
      expect(read.cut).toEqual(["long"]);
      expect(
        read.turnItems.map((item) => (item.type === "approval_request" ? item.prompt : item.type)),
      ).toEqual(["ls", long.slice(0, PENDING_REQUEST_TEXT_LIMIT), "secret_request"]);
      expect(read.turnItems.every((item) => item.nativeItemRef === null)).toBe(true);
      expect(read.runtimeRequests.every((entry) => entry.nativeRequestRef === null)).toBe(true);
    }),
  );

  it.effect("names an approval or question whose card is not stored yet as cut", () =>
    Effect.gen(function* () {
      const early = {
        getPendingRequestRecords: () =>
          Effect.succeed({
            snapshotSequence: 3,
            runtimeRequests: [
              request("short"),
              request("early"),
              { ...request("ask"), kind: "user_input" as const },
              { ...request("tool"), kind: "dynamic_tool_call" as const },
            ],
            turnItems: [approval("short", "ls")],
          }),
      };

      expect((yield* readPendingRequests(early, { threadId })).cut).toEqual(["early", "ask"]);
      const named = yield* readPendingRequests(early, {
        threadId,
        requestId: RuntimeRequestId.make("early"),
      });
      expect(named.turnItems).toEqual([]);
      expect(named.cut).toEqual(["early"]);
    }),
  );

  it.effect("returns one request whole when it is named", () =>
    Effect.gen(function* () {
      const read = yield* readPendingRequests(threads, {
        threadId,
        requestId: RuntimeRequestId.make("long"),
      });

      expect(read.cut).toEqual([]);
      expect(read.runtimeRequests.map((entry) => entry.id)).toEqual(["long"]);
      expect(read.turnItems).toMatchObject([{ prompt: long }]);
    }),
  );

  it.effect("names a secret card by its item, which is what the shell reports", () =>
    Effect.gen(function* () {
      const read = yield* readPendingRequests(threads, {
        threadId,
        requestId: RuntimeRequestId.make("item-secret"),
      });

      expect(read.runtimeRequests).toEqual([]);
      expect(read.turnItems).toMatchObject([{ type: "secret_request", label: "Token" }]);
    }),
  );

  it.effect("bounds the whole listing and names every request it could not fit", () =>
    Effect.gen(function* () {
      const ids = Array.from({ length: 40 }, (_, index) => `ask-${index}`);
      const many = {
        getPendingRequestRecords: () =>
          Effect.succeed({
            snapshotSequence: 1,
            runtimeRequests: ids.map((id) => ({ ...request(id), kind: "user_input" as const })),
            turnItems: ids.map((id): OrchestrationV2TurnItem => ({
              ...base(id),
              type: "user_input_request",
              requestId: RuntimeRequestId.make(id),
              questions: [
                {
                  id: "choice",
                  header: "Choice",
                  question: "Which one?",
                  options: Array.from({ length: 10 }, (_, option) => ({
                    label: `${option}${"y".repeat(1_000)}`,
                    description: "One of them",
                  })),
                },
              ],
            })),
          }),
      };
      const read = yield* readPendingRequests(many, { threadId });

      expect(JSON.stringify(read).length).toBeLessThan(150_000);
      expect(read.runtimeRequests.map((entry) => entry.id)).toEqual(ids);
      const whole = read.turnItems.filter(
        (item) => item.type === "user_input_request" && item.questions.length > 0,
      );
      expect(read.cut).toHaveLength(ids.length - whole.length);
      const named = yield* readPendingRequests(many, {
        threadId,
        requestId: RuntimeRequestId.make("ask-39"),
      });
      expect(named.turnItems).toMatchObject([{ questions: [{ id: "choice" }] }]);
    }),
  );

  it.effect("never cuts an initial answer, which fills the answer box", () =>
    Effect.gen(function* () {
      const draft: OrchestrationV2TurnItem = {
        ...base("draft"),
        type: "user_input_request",
        requestId: RuntimeRequestId.make("draft"),
        questions: [
          { id: "body", header: "Body", question: "Edit it", options: [], initialAnswer: long },
        ],
      };
      const read = yield* readPendingRequests(
        {
          getPendingRequestRecords: () =>
            Effect.succeed({
              snapshotSequence: 1,
              runtimeRequests: [{ ...request("draft"), kind: "user_input" as const }],
              turnItems: [draft],
            }),
        },
        { threadId },
      );

      expect(read.cut).toEqual([]);
      expect(read.turnItems).toMatchObject([{ questions: [{ initialAnswer: long }] }]);
    }),
  );
});
