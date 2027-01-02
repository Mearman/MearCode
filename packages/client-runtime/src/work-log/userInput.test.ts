import { describe, expect, it } from "vite-plus/test";

import { getQuestionAnswerText } from "@t3tools/shared/questionAnswers";

import {
  EnvironmentId,
  NodeId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import { getQuestionAnswerHistory, questionAnswerer, questionAnswererLabel } from "./userInput.js";

// agy's ask_question submits 1-based option values that differ from the labels shown.
const numberedQuestion = {
  id: "q1",
  header: "Question 1",
  question: "What should happen next?",
  options: [
    { label: "Add focused tests", description: "Add focused tests", value: "1" },
    { label: "Refactor the module", description: "Refactor the module", value: "2" },
  ],
};

describe("answers to questions whose option values differ from their labels", () => {
  it("shows the picked option labels, not the submitted values", () => {
    expect(getQuestionAnswerText("1", numberedQuestion)).toBe("Add focused tests");
    expect(getQuestionAnswerText(["1", "2"], numberedQuestion)).toBe(
      "Add focused tests, Refactor the module",
    );
    expect(
      getQuestionAnswerHistory(
        {
          requestId: "request-1",
          answers: { q1: "1" },
          attachmentsByQuestionId: {},
          questionTextById: { q1: "What should happen next?" },
        },
        [numberedQuestion],
      ).preview,
    ).toBe("Add focused tests");
  });
});

describe("answers with attached files", () => {
  const img = {
    type: "image" as const,
    id: "a",
    name: "screen.png",
    mimeType: "image/png",
    sizeBytes: 1,
  };
  const doc = {
    type: "file" as const,
    id: "b",
    name: 'spec "1".pdf',
    mimeType: "application/pdf",
    sizeBytes: 1,
  };
  const imgLine = 'Attached image "screen.png": "/srv/a.png"';
  const docLine =
    'Attached file "spec \\"1\\".pdf": "/srv/b.pdf" (text extracted to: "/srv/b.pdf.txt")';
  const text = (answer: unknown, attachments: ReadonlyArray<typeof img | typeof doc>) =>
    getQuestionAnswerHistory(
      { requestId: "r", answers: { q1: answer }, attachmentsByQuestionId: { q1: attachments } },
      [numberedQuestion],
    ).entries[0]?.text;

  it("hides the file paths the server appended for the provider", () => {
    expect(text(`My note\n\n${imgLine}\n${docLine}`, [img, doc])).toBe("My note");
    expect(text(["1", `${imgLine}\n${docLine}`], [img, doc])).toBe("Add focused tests");
    expect(text(imgLine, [img])).toBe("");
  });

  it("keeps text the user typed that only looks like a path line", () => {
    expect(text(imgLine, [])).toBe(imgLine);
    // Answers by message carry no appended paths, so a typed line naming the attachment stays.
    const typed = 'Attached image "screen.png": "/tmp/original.png"';
    expect(text(typed, [img])).toBe(typed);
    expect(text(`My note\n${imgLine}`, [img])).toBe(`My note\n${imgLine}`);
  });
});

describe("who answered", () => {
  const now = DateTime.makeUnsafe(0);
  const requestId = RuntimeRequestId.make("request-1");
  const question: Extract<OrchestrationV2TurnItem, { readonly type: "user_input_request" }> = {
    id: TurnItemId.make("item-1"),
    threadId: ThreadId.make("thread-1"),
    runId: null,
    nodeId: NodeId.make("node-1"),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    type: "user_input_request",
    requestId,
    questions: [numberedQuestion],
  };
  const answered = {
    ...question,
    questionAnswer: { requestId, answers: { q1: "1" }, attachmentsByQuestionId: {} },
  };
  const threadId = ThreadId.make("answerer");
  const environmentId = EnvironmentId.make("env-2");
  const label = (item: OrchestrationV2TurnItem, title?: string) =>
    questionAnswererLabel(questionAnswerer(item), title);

  it("says nothing of the person's own answer or an open question", () => {
    expect(label({ ...answered, answerAuthor: { type: "user" } })).toBeNull();
    expect(label(question)).toBeNull();
  });

  it("never passes an answer without an author off as the person's", () => {
    expect(label(answered)).toBe("It is not known who answered");
  });

  it("names the agent by its thread or its client", () => {
    const byThread = {
      ...answered,
      answeredBy: { threadId, environmentId, title: "Then" },
      answerAuthor: { type: "agent" as const, threadId, environmentId },
    };
    expect(label(byThread, "Now")).toBe("Answered by Now");
    expect(label(byThread)).toBe("Answered by Then");
    expect(label({ ...answered, answerAuthor: { type: "agent", client: "Codex" } })).toBe(
      "Answered by Codex",
    );
  });
});
