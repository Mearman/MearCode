import * as DateTime from "effect/DateTime";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import { queuedRunStatusLines } from "./queueStatus.ts";

const projection = {
  thread: {
    projectId: "project",
    archivedAt: null,
    deletedAt: null,
    runtimeMode: "full-access",
    modelSelection: { instanceId: "codex", model: "model" },
  },
  runs: [1, 2].map((ordinal) => ({
    id: `run:${ordinal}`,
    ordinal,
    status: "queued",
    queueHeld: true,
    requestedAt: DateTime.makeUnsafe(`2026-01-01T00:00:0${ordinal}Z`),
    ...(ordinal === 2 ? { queueHoldCause: "stopped" } : {}),
    userMessageId: `message:${ordinal}`,
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "model" },
  })),
  messages: [
    {
      id: "message:1",
      createdBy: "agent",
      creationSource: "provider",
      notification: { source: { kind: "monitor" }, summary: "Checks passed" },
    },
    { id: "message:2", createdBy: "user", creationSource: "web" },
  ],
  turnItems: [],
  providerSessions: [],
} as unknown as Parameters<typeof queuedRunStatusLines>[0];

const config = (queueWaitReasons: boolean) =>
  ({
    environment: { capabilities: { queueWaitReasons } },
    settings: { providerInstances: {}, projectSettingsOverrides: {} },
  }) as unknown as Parameters<typeof queuedRunStatusLines>[1];

describe("queued run status lines", () => {
  it("gives the position, the reason and the notices ahead", () => {
    const lines = queuedRunStatusLines(projection, config(true), mSource);
    expect([...lines.values()]).toEqual([
      "Position 1 · Held",
      "Position 2 · Held after Stop · Behind: Checks passed",
    ]);
  });

  it("claims nothing for a server that does not say why its queue waits", () => {
    expect(queuedRunStatusLines(projection, config(false), mSource).size).toBe(0);
    expect(queuedRunStatusLines(projection, null, mSource).size).toBe(0);
  });
});
