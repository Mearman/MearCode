import { describe, expect, it } from "vite-plus/test";

import {
  EnvironmentId,
  GuestMessageId,
  MessageId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ComposerContextId } from "@t3tools/contracts/composerContext";

import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import {
  citableUserMessageText,
  citedMessageAuthor,
  resolveUserMessageFileCards,
  resolveUserMessagePresentation,
} from "./userMessage.ts";

describe("resolveUserMessageFileCards", () => {
  const file = {
    type: "file" as const,
    id: "report",
    name: "report.pdf",
    mimeType: "application/pdf",
    sizeBytes: 1024,
  };
  const record = {
    ...file,
    version: 1 as const,
    kind: "file" as const,
    contextId: ComposerContextId.make("report"),
    label: file.name,
    attachmentId: file.id,
  };
  const context = { version: 1 as const, records: [record] };
  const reference = "[report.pdf](t3-context://v1/file/report)";

  it("shows file cards for bare attachments and bound file references", () => {
    for (const text of ["", " \n", reference]) {
      expect(resolveUserMessageFileCards({ text, attachments: [file], context })).toEqual([file]);
    }
    expect(
      resolveUserMessageFileCards({
        text: `${reference}\n${reference}`,
        attachments: [file],
        context,
      }),
    ).toEqual([file]);
  });

  it("keeps words and unavailable or non-file references in the bubble", () => {
    for (const text of [
      `read ${reference}`,
      "[missing.pdf](t3-context://v1/file/missing)",
      "[report.pdf](t3-context://v1/mention/report)",
    ]) {
      expect(resolveUserMessageFileCards({ text, attachments: [file], context })).toBeNull();
    }
    expect(resolveUserMessageFileCards({ text: reference, attachments: [file] })).toBeNull();
    expect(
      resolveUserMessageFileCards({
        text: reference,
        attachments: [file],
        context: {
          version: 1,
          records: [
            {
              version: 1,
              kind: "file",
              contextId: record.contextId,
              label: file.name,
              payload: {},
            },
          ],
        },
      }),
    ).toBeNull();
    expect(
      resolveUserMessageFileCards({
        text: reference,
        attachments: [{ ...file, id: "other" }],
        context,
      }),
    ).toBeNull();
  });
});

describe("resolveUserMessagePresentation", () => {
  it("shows a guest's own words and name, not the attributed text the agent reads", () => {
    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "user",
        text: "Message from guest Sam, sent by the owner:\n\nWhy?",
        context: {
          guest: {
            guestMessageId: GuestMessageId.make("guest-message:one"),
            name: "Sam",
            text: "Why?",
          },
        },
      }),
    ).toEqual({ text: "Why?", attribution: "guest", scheduledTaskId: undefined, guestName: "Sam" });
  });
});

describe("citedMessageAuthor", () => {
  const sent = { role: "user", text: "Rebase it" };
  const senderThreadId = ThreadId.make("sender");
  const environmentId = EnvironmentId.make("env-2");

  it.each([
    [{ role: "assistant" }, undefined],
    [{ createdBy: "user" }, { type: "user" }],
    [
      { createdBy: "agent", senderThreadId },
      { type: "agent", threadId: "sender" },
    ],
    [
      {
        createdBy: "agent",
        linkedSender: { environmentId, threadId: senderThreadId, title: "Sender" },
      },
      { type: "agent", threadId: "sender", environmentId: "env-2" },
    ],
    [{ createdBy: "agent", creationSource: "mcp" }, { type: "agent" }],
    [{ createdBy: "agent", creationSource: "server" }, { type: "app" }],
    // Servers once stored any answer but a person's own this way, so nobody can say whose it was.
    [{ id: "async-answer:request", createdBy: "user", creationSource: "server" }, undefined],
    [{ id: "async-answer:request", createdBy: "user", creationSource: "web" }, { type: "user" }],
    [
      { createdBy: "user", scheduledTaskId: ScheduledTaskId.make("task-1") },
      { type: "automation", scheduledTaskId: "task-1" },
    ],
    [
      {
        createdBy: "user",
        context: {
          guest: {
            guestMessageId: GuestMessageId.make("guest-message:1"),
            name: "Sam",
            text: "Hi",
          },
        },
      },
      { type: "guest", name: "Sam" },
    ],
  ] as const)("names who sent %j", (message, author) => {
    expect(citedMessageAuthor({ ...sent, ...message })).toEqual(author);
  });
});

it("cites a sender's own words, not the responses their message quotes or replies to", () => {
  const quote = serializeAssistantCitation({
    version: 1,
    environmentId: EnvironmentId.make("env"),
    threadId: ThreadId.make("thread"),
    messageId: MessageId.make("response"),
    text: "The assistant said this.",
    comment: "Why?",
    start: 0,
    end: 24,
    prefix: "",
    suffix: "",
  });
  expect(
    citableUserMessageText(
      `[It is done](t3-context://v1/response/response_1) ${quote} Check [app.ts](t3-context://v1/mention/app)`,
    ),
  ).toBe(" Why? Check app.ts");
});
